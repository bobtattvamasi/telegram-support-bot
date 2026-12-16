import { Context } from '../interfaces';
import OpenAI from 'openai';
import cache from '../cache';
import * as db from '../db'; // intentionally circular-safe at runtime since llm is imported lazily
import { buildRagSystemPrompt, isLiveCatalogQuestion, isOperatorQuestion, retrieveKnowledge } from '../rag';
import * as log from '../logger'

let llm: InstanceType<typeof OpenAI> | null = null;
function getLLM(): InstanceType<typeof OpenAI> {
    if (!llm) {
        llm = new OpenAI({ apiKey: cache.config.llm_api_key, baseURL: cache.config.llm_base_url });
    }
    return llm;
}

async function buildConversationMessages(
    userMessage: string,
    ticketId?: number,
): Promise<Array<{ role: 'system' | 'user' | 'assistant'; content: string }>> {
    const messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }> = [];
    if (ticketId && cache.config.llm_memory_depth > 0) {
        try {
            const history = await db.getConversationHistory(ticketId, cache.config.llm_memory_depth);
            for (const entry of history.reverse()) {
                const role = entry.sender === 'staff' || entry.sender === 'ai' ? 'assistant' : 'user';
                messages.push({ role, content: entry.text });
            }
        } catch (err) {
            log.error('Failed to load conversation history:', err);
        }
    }
    messages.push({ role: 'user', content: userMessage });
    return messages;
}

async function completeFromKnowledge(ctx: Context, ticketId?: number): Promise<string | null> {
    const question = ctx.message.text.toString();
    const liveCatalogQuestion = isLiveCatalogQuestion(question);
    const chunks = retrieveKnowledge(question);
    if (chunks.length === 0 && !liveCatalogQuestion) {
        log.info(isOperatorQuestion(question) ? 'RAG routed to staff for protected request' : 'RAG returned no relevant source; escalating to staff');
        return null;
    }
    const conversationMessages = await buildConversationMessages(question, ticketId);
    try {
        const systemPrompt = liveCatalogQuestion
            ? 'You are MegaGPT customer support. Use only the authoritative live catalog context supplied by the backend. State the current price/model availability exactly as provided, mention that availability can change, and never answer personal billing or account questions.'
            : buildRagSystemPrompt(chunks);
        const response = await getLLM().chat.completions.create({
            model: cache.config.llm_model || 'gpt-3.5-turbo',
            messages: [{ content: systemPrompt, role: 'system' }, ...conversationMessages],
        });
        const message = response.choices[0]?.message?.content?.trim();
        if (!message || /^null[.!]?$/i.test(message)) return null;
        if (ticketId) await db.addTicketMessage(ticketId, 'ai', 'support-ai', message);
        return message;
    } catch (error) {
        log.error('Error in RAG response:', error);
        return null;
    }
}

async function getResponseFromLLM(ctx: Context, ticketId?: number): Promise<string | null> {
    return completeFromKnowledge(ctx, ticketId);
}

async function getStaffAssistDraft(ctx: Context, ticketId?: number): Promise<string | null> {
    const chunks = retrieveKnowledge(ctx.message.text.toString());
    if (chunks.length === 0) return null;
    const systemPrompt = `You are an internal support drafting assistant. Use only the retrieved sources and conversation history. Never invent account data, prices, refunds, or private information. Return only a suggested reply body.\\n\\n${buildRagSystemPrompt(chunks)}`;
    const conversationMessages = await buildConversationMessages(ctx.message.text, ticketId);
    try {
        const response = await getLLM().chat.completions.create({
            model: cache.config.llm_model || 'gpt-3.5-turbo',
            messages: [{ content: systemPrompt, role: 'system' }, ...conversationMessages],
        });
        return response.choices[0]?.message?.content?.trim() || null;
    } catch (error) {
        log.error('Error in staff assist draft:', error);
        return null;
    }
}

async function translateText(text: string, sourceLang?: string): Promise<string | null> {
    if (!cache.config.translate_enabled) return null;
    const targetLang = cache.config.translate_target_language || 'en';
    try {
        const prompt = sourceLang
            ? `Translate the following text from ${sourceLang} to ${targetLang}. Return ONLY the translated text, nothing else:\\n\\n${text}`
            : `Detect the language of this text and translate it to ${targetLang}. Return ONLY the translated text, nothing else:\\n\\n${text}`;
        const response = await getLLM().chat.completions.create({
            model: cache.config.llm_model || 'gpt-3.5-turbo',
            messages: [
                { role: 'system', content: 'You are a professional translator. Always return only the translated text with no additional commentary.' },
                { role: 'user', content: prompt },
            ],
        });
        return response.choices[0]?.message?.content || null;
    } catch (error) {
        log.error('Error in translation:', error);
        return null;
    }
}

export { getResponseFromLLM, getStaffAssistDraft, translateText };

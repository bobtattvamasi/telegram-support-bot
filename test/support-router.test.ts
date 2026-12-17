import { classifySupportMessage, SupportIntent } from '../src/rag';

describe('support conversation router', () => {
  test.each([
    ['Как дела?', 'conversation'],
    ['Привет, спасибо!', 'conversation'],
  ])('%s is %s', (message, expected) => {
    expect(classifySupportMessage(message, false)).toBe(expected as SupportIntent);
  });

  test.each([
    'Какая погода сегодня?',
    'Напиши мне рецепт борща',
  ])('%s is out_of_scope', (message) => {
    expect(classifySupportMessage(message, false)).toBe('out_of_scope');
  });

  test('explicit operator request is routed to a human', () => {
    expect(classifySupportMessage('Позовите оператора, пожалуйста', false)).toBe('operator');
  });

  test('personal payment issue is routed to a human', () => {
    expect(classifySupportMessage('Почему у меня списались токены?', false)).toBe('operator');
  });

  test('known MegaGPT question stays in knowledge route', () => {
    expect(classifySupportMessage('Как работают AI-токены MegaGPT?', true)).toBe('knowledge');
  });

  test('live catalog question stays in the backend knowledge route', () => {
    expect(classifySupportMessage('Какие модели и цены доступны сейчас?', false)).toBe('knowledge');
  });

  test('unknown question asks for clarification without escalation', () => {
    expect(classifySupportMessage('У меня что-то не получается', false)).toBe('clarify');
  });
});

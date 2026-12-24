import { describe, expect, it } from 'vitest';
import { echoedMessage, frameFieldValue, postedMessage } from '../../../worker/widget-bridge/frameWidgets';

const body = 'سلام 🌱\nاز وب‌یار پیام می‌دهم "تست" و این بلندترین خط پیام است 🙏\n\nhttps://webyar.ai';
const identity = { name: 'Test', email: 'a@example.com', phone: '09120000000' };

// Requests and socket frames as live widgets sent them (2026-12-24).
describe('a message counts as sent only on the widget server’s word', () => {
  const chatwoot = 'https://app.gapify.ai/api/v1/widget/messages?website_token=x&locale=fa';
  it('Chatwoot and Gapify: the message POST, or the conversation a first form starts', () => {
    expect(postedMessage('gapify', chatwoot, JSON.stringify({ message: { content: body } }), body)).toBe(true);
    expect(postedMessage('chatwoot', 'https://chat.example.ir/api/v1/widget/conversations?website_token=x',
      JSON.stringify({ contact: { name: 'x' }, message: { content: body } }), body)).toBe(true);
    expect(postedMessage('chatwoot', chatwoot, JSON.stringify({ message: { content: 'other' } }), body)).toBe(false);
    expect(postedMessage('chatwoot', 'https://chat.example.ir/api/v1/widget/conversations/toggle_typing', JSON.stringify({ typing_status: 'on' }), body)).toBe(false);
    expect(postedMessage('chatwoot', chatwoot, null, body)).toBe(false);
  });
  it('Muchat: its own message POST only', () => {
    expect(postedMessage('muchat', 'https://api.mu.chat/v2/widget/abc/messages/new', JSON.stringify({ client_message_id: '1', content: body }), body)).toBe(true);
    expect(postedMessage('muchat', 'https://api.mu.chat/v2/widget/abc/read', JSON.stringify({ content: body }), body)).toBe(false);
  });
  it('Tawk.to and Smartsupp: the echo of the visitor’s message on the socket', () => {
    const tawk = `4${JSON.stringify({ c: 'visitorMessage', p: [{ ut: 'v', t: 'c', m: body.replace('🌱', ':seedling:').replace('🙏', ':pray:') }] })}`;
    expect(echoedMessage('tawk-to', tawk, body)).toBe(true);
    expect(echoedMessage('tawk-to', tawk.replace('"ut":"v"', '"ut":"a"'), body)).toBe(false);
    const smart = `42${JSON.stringify(['chat.message_received', { message: { subType: 'contact', content: { type: 'text', text: body } } }])}`;
    expect(echoedMessage('smartsupp', smart, body)).toBe(true);
    expect(echoedMessage('smartsupp', smart.replace('contact', 'bot'), body)).toBe(false);
    expect(echoedMessage('smartsupp', smart, 'another message')).toBe(false);
    expect(echoedMessage('gapify', smart, body)).toBe(false);
  });
});

describe('first forms', () => {
  it.each([
    ['gapify', 'شماره همراه', 'text', '+989120000000'],
    ['muchat', '', 'tel', '9120000000'],
    ['muchat', 'نام', 'text', 'Test'],
    ['chatwoot', 'ایمیل', 'email', 'a@example.com'],
    ['chatwoot', 'استان', 'text', '-'],
    ['chatwoot', 'کد سفارش', 'number', '0'],
  ] as const)('%s «%s» (%s)', (kind, hint, type, value) => expect(frameFieldValue(kind, hint, type, identity)).toBe(value));
  it('never guesses missing contact details', () => {
    expect(frameFieldValue('muchat', '', 'tel', { ...identity, phone: '' })).toBe('');
    expect(frameFieldValue('chatwoot', 'ایمیل', 'email', { ...identity, email: '' })).toBe('');
  });
});

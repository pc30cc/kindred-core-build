// @vitest-environment node
import { EventEmitter } from 'node:events';
import type { Page } from '@playwright/test';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { expectSend, watchWidgetSockets } from '../../../worker/widget-bridge/sendReceipt';

const body = 'سلام 👋\nپیشنهاد ما برای سایت شما: https://example.com/l/abc';
const json = JSON.stringify;
/** One message on each widget's own socket, as its public client file has it (2026-12-28). */
const wires: [string, { sent: string; taken: string; refused: string; typing: string }][] = [
  ['crisp', {
    sent: '42' + json(['message:send', { type: 'text', origin: 'chat', content: body, timestamp: 1, fingerprint: 176, ticket: 't' }]),
    taken: '42' + json(['message:sent', { session_id: 's', fingerprint: 176 }]),
    refused: '42' + json(['message:error:rejected', { session_id: 's', fingerprint: 176, reason: 'ticket' }]),
    typing: '42' + json(['message:compose:send', { type: 'start', excerpt: body, fingerprint: 176 }]),
  }],
  ['tawk-to', {
    sent: '4' + json({ c: 'service', cb: 9, p: ['visitor-chat', '/v1/message/visitor', { message: body.replace('👋', ':wave:') }] }),
    taken: '4' + json({ c: '__callback__', cb: 9, p: [null, {}] }),
    refused: '4' + json({ c: '__callback__', cb: 9, p: [{ code: 400 }] }),
    typing: '4' + json({ c: 'service', cb: 8, p: ['visitor-chat', '/v1/message/preview', { messagePreview: body }] }),
  }],
  ['smartsupp', {
    sent: '425' + json(['chat.message', { content: { type: 'text', text: body } }]),
    taken: '435[null,{}]', refused: '435[{"message":"no"}]',
    typing: '42' + json(['chat.typing', { typing: true, text: body }]),
  }],
  ['tidio', {
    sent: '4212' + json(['visitorNewMessage', { message: body, messageId: 'm' }]),
    taken: '4312[true,{}]', refused: '4312[false]',
    typing: '42' + json(['visitorIsTyping', { message: body }]),
  }],
  ['tidio', {
    sent: '423' + json(['TicketsV2VisitorSendMessages', { messages: [{ localId: 'l', content: body }] }]),
    taken: '433[true,{}]', refused: '433[null]',
    typing: '42' + json(['visitorIsTyping', { message: body }]),
  }],
  ['livechat', {
    sent: json({ action: 'send_event', request_id: 'r1', payload: { chat_id: 'c', event: { type: 'message', text: body } } }),
    taken: json({ type: 'response', action: 'send_event', request_id: 'r1', success: true, payload: { event_id: 'e' } }),
    refused: json({ type: 'response', action: 'send_event', request_id: 'r1', success: false, payload: { error: {} } }),
    typing: json({ action: 'send_sneak_peek', request_id: 'r0', payload: { chat_id: 'c', sneak_peek_text: body } }),
  }],
  ['livechat', {
    sent: json({ action: 'start_chat', request_id: 'r2', payload: { chat: { thread: { events: [{ type: 'message', text: body }] } } } }),
    taken: json({ type: 'response', action: 'start_chat', request_id: 'r2', success: true, payload: { event_ids: ['e'] } }),
    refused: json({ type: 'response', action: 'start_chat', request_id: 'r2', success: false, payload: { error: {} } }),
    typing: json({ action: 'send_sneak_peek', request_id: 'r0', payload: { chat_id: 'c', sneak_peek_text: body } }),
  }],
  ['jivochat', {
    sent: json({ name: 'client_message', message: body, private_id: 'p' }),
    taken: json({ name: 'message_state', private_id: 'p', status: 'sent' }),
    refused: json({ name: 'client_message_error', error: 'spam' }),
    typing: json({ name: 'client_typing', text: body }),
  }],
];

let page: EventEmitter;
let widget: EventEmitter;
/** The outcome so far: undefined while the bridge still waits. */
let outcome: boolean | undefined;
const connect = () => { const socket = new EventEmitter(); page.emit('websocket', socket); return socket; };
const send = (provider: string) => {
  const receipt = expectSend(page as unknown as Page, provider, body);
  void receipt.settled().then(sent => { outcome = sent; receipt.stop(); });
  return receipt;
};
const out = (payload: string, socket = widget) => socket.emit('framesent', { payload });
const back = (payload: string, socket = widget) => socket.emit('framereceived', { payload });
const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  page = new EventEmitter(); outcome = undefined;
  watchWidgetSockets(page as unknown as Page);
  widget = connect();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe.each(wires)('a message in %s', (provider, wire) => {
  it('is confirmed at once when the server has it', async () => {
    send(provider); out(wire.sent); back(wire.taken); await after(0);
    expect(outcome).toBe(true);
  });
  it('is confirmed once it left, a moment later, when the server says nothing', async () => {
    send(provider); out(wire.sent); await after(2999);
    expect(outcome).toBeUndefined();
    await after(1);
    expect(outcome).toBe(true);
  });
  it('is not confirmed when the server refuses it or drops the connection', async () => {
    send(provider); out(wire.sent); back(wire.refused); await after(0);
    expect(outcome).toBe(false);
    outcome = undefined;
    send(provider); out(wire.sent); widget.emit('close'); await after(0);
    expect(outcome).toBe(false);
  });
  it('is not confirmed by its typing preview', async () => {
    send(provider); out(wire.typing); back(wire.taken); await after(9999);
    expect(outcome).toBeUndefined();
    await after(1);
    expect(outcome).toBe(false);
  });
  it('is answered only on the connection it left on', async () => {
    const other = connect();
    send(provider); out(wire.sent); back(wire.refused, other); other.emit('close'); await after(3000);
    expect(outcome).toBe(true);
  });
});

describe('a message no socket shows', () => {
  it('counts by what the widget itself says: its SDK, or the request that carried it', async () => {
    send('crisp').tell('taken'); await after(0);
    expect(outcome).toBe(true);
    outcome = undefined;
    const posted = send('chatwoot'); posted.tell('left'); await after(3000);
    expect(outcome).toBe(true);
    outcome = undefined;
    const refused = send('chatwoot'); refused.tell('left'); refused.tell('refused'); await after(0);
    expect(outcome).toBe(false);
  });
  it('is not confirmed when nothing left in ten seconds, or the page closed', async () => {
    send('crisp'); out('42' + json(['message:send', { type: 'text', content: 'another message', fingerprint: 1 }])); await after(10_000);
    expect(outcome).toBe(false);
    outcome = undefined;
    send('crisp'); page.emit('close'); await after(0);
    expect(outcome).toBe(false);
    // The log says why, never what was written.
    const said = vi.mocked(console.warn).mock.calls.flat().join('\n');
    expect(said).toContain('it did not leave the browser');
    expect(said).not.toContain('https://example.com');
  });
  it('leaves nothing listening behind', async () => {
    send('crisp').tell('taken'); await after(0);
    expect(page.listenerCount('close')).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });
});

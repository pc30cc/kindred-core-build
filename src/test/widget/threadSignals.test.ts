/**
 * What the open thread tells beside its messages, through the shipped
 * runtime.js:
 *  - the AI's "thinking" row stands under a message that went, for 25 s at
 *    most, whatever an operator's typing bar does meanwhile;
 *  - the "jump to latest" pill counts the replies a visitor who scrolled up
 *    has not seen, of the thread on screen only.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, win, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';

beforeEach(() => resetWindow());
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const AI = { aiAgent: { visitorFacing: true, providerReady: true, introCapable: true, suppressGreeting: true } };
const row = (id: string, sender: 'contact' | 'agent' | 'ai', text: string, cid = 'c1') => ({
  id, sender_type: sender, role: sender === 'contact' ? 'visitor' : 'agent', text, time: new Date().toISOString(), conversation_id: cid,
});

async function openThread(opts: BootOptions = {}) {
  const h = boot({ realtime: true, conversations: [{ id: 'c1' }], history: { c1: [row('m1', 'contact', 'hi')] }, ...opts });
  await flush(20);
  h.runtime.__test.openConversation('c1');
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  await flush();
  return h;
}
const thinking = (h: Harness) => h.runtime.__test.chatState().aiThinking;
const thinkingRow = (h: Harness) => !!h.q('.ai-thinking-row');
const lastStatus = (h: Harness) => (h.runtime.__test.chatState().messages as Array<{ status?: string }>).slice(-1)[0].status;
const typingBar = (h: Harness) => !h.q('[data-typing-row]')!.hidden;
function send(h: Harness, text: string) {
  typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, text);
  click(h.q('[data-send-btn]'));
}

describe('the AI\'s thinking row and an operator\'s typing bar', () => {
  it('an operator who types and stops leaves the row its 25 s, not more', async () => {
    const h = await openThread({ config: AI });
    vi.useFakeTimers();
    send(h, 'question');
    expect(thinking(h)).toBe(true);
    vi.advanceTimersByTime(1000);
    h.emitTyping();
    vi.advanceTimersByTime(4000);
    expect(typingBar(h)).toBe(false);
    expect(thinking(h)).toBe(true);
    vi.advanceTimersByTime(20500);
    expect(thinking(h)).toBe(false);
    expect(thinkingRow(h)).toBe(false);
  });

  it('a message sent while the bar is up does not keep it up', async () => {
    const h = await openThread({ config: AI });
    vi.useFakeTimers();
    h.emitTyping();
    expect(typingBar(h)).toBe(true);
    send(h, 'question');
    vi.advanceTimersByTime(4000);
    expect(typingBar(h)).toBe(false);
    expect(thinking(h)).toBe(true);
  });

  it('an answer takes both away', async () => {
    const h = await openThread({ config: AI });
    vi.useFakeTimers();
    send(h, 'question');
    h.emitTyping();
    h.emitMessages([row('m2', 'ai', 'here it is')]);
    expect(typingBar(h)).toBe(false);
    expect(thinking(h)).toBe(false);
  });
});

describe('the AI\'s thinking row in a chat the AI no longer answers', () => {
  const ended = { id: 'x1', sender_type: 'system', role: 'system', text: 'closed', time: new Date().toISOString(), conversation_id: 'c1', metadata: { kind: 'conversation_closed', status: 'closed' } };

  for (const renderer of ['default', 't1', 't2'] as const) {
    it(`goes the moment the team has the chat, though nobody wrote yet (${renderer})`, async () => {
      const h = await openThread({ renderer, config: AI });
      send(h, 'question');
      expect(thinkingRow(h)).toBe(true);
      h.emitTeam({ kind: 'chat_team', conversation_id: 'other', team: true });
      expect(thinkingRow(h)).toBe(true);
      h.emitTeam({ kind: 'chat_team', conversation_id: 'c1', team: true });
      expect(thinking(h)).toBe(false);
      expect(thinkingRow(h)).toBe(false);
      // Nor does the visitor's next line bring it, until the AI has the chat again.
      send(h, 'are you there?');
      expect(thinkingRow(h)).toBe(false);
      h.emitTeam({ kind: 'chat_team', conversation_id: 'c1', team: false });
      send(h, 'hello?');
      expect(thinkingRow(h)).toBe(true);
    });

    it(`goes when the chat ends (${renderer})`, async () => {
      const h = await openThread({ renderer, config: AI });
      send(h, 'question');
      expect(thinkingRow(h)).toBe(true);
      h.emitMessages([ended]);
      expect(thinking(h)).toBe(false);
      expect(thinkingRow(h)).toBe(false);
    });
  }

  it('a thread opened again knows the team has it; a server that does not say changes nothing', async () => {
    const h = await openThread({ config: AI, withTeam: true });
    send(h, 'question');
    expect(thinking(h)).toBe(false);
    resetWindow();
    const old = await openThread({ config: AI });
    send(old, 'question');
    expect(thinking(old)).toBe(true);
  });
});

/** How the chat module answers each send, in order; the last answer repeats. */
function answers(...statuses: Array<number | 'ok'>) {
  const mod = win.__gs_mod_chat as { sendMessage: (o: Dict) => void };
  const asked: Dict[] = [];
  mod.sendMessage = (o) => {
    const a = statuses[Math.min(asked.length, statuses.length - 1)];
    asked.push(o);
    setTimeout(() => {
      if (a === 'ok') (o.onAccepted as (i: Dict) => void)({ conversationId: 'c1', messageId: 'srv-' + asked.length });
      else (o.onError as (e: unknown, i: Dict) => void)(Object.assign(new Error('x'), { status: a }), { status: a });
    }, 0);
  };
  return asked;
}

describe('the AI\'s thinking row under a message that did not go', () => {
  for (const renderer of ['default', 't1', 't2'] as const) {
    it(`goes when the send fails, and is back with the visitor's retry (${renderer})`, async () => {
      const h = await openThread({ renderer, config: AI });
      answers(400, 'ok');
      send(h, 'question');
      expect(thinkingRow(h)).toBe(true);
      await flush(20);
      expect(lastStatus(h)).toBe('failed');
      expect(thinking(h)).toBe(false);
      expect(thinkingRow(h)).toBe(false);

      click(h.q('[data-msg-retry]'));
      expect(thinkingRow(h)).toBe(true);
      await flush(20);
      expect(lastStatus(h)).toBe('sent');
      expect(thinking(h)).toBe(true);
    });
  }

  it('is not there while the message waits for the connection, and comes when it goes', async () => {
    const h = await openThread({ config: AI });
    const asked = answers('ok');
    h.runtime.__test.setConnectionState('connecting');
    send(h, 'question');
    await flush(20);
    expect(asked).toHaveLength(0);
    expect(lastStatus(h)).toBe('failed');
    expect(thinking(h)).toBe(false);
    h.runtime.__test.setConnectionState('online');
    await flush(20);
    expect(asked).toHaveLength(1);
    expect(thinking(h)).toBe(true);
  });

  it('stays when an earlier message fails under one that went', async () => {
    const h = await openThread({ config: AI });
    const asked = answers('ok');
    const held: Array<() => void> = [];
    const mod = win.__gs_mod_chat as { sendMessage: (o: Dict) => void };
    const ok = mod.sendMessage;
    mod.sendMessage = (o) => { held.push(() => (o.onError as (e: unknown, i: Dict) => void)(Object.assign(new Error('x'), { status: 400 }), { status: 400 })); };
    send(h, 'first');
    mod.sendMessage = ok;
    send(h, 'second');
    await flush(20);
    expect(asked).toHaveLength(1);
    held[0]();
    await flush();
    expect(thinking(h)).toBe(true);
  });

  it('a resend in a thread the team has taken over shows none', async () => {
    const h = await openThread({ config: AI, history: { c1: [row('m1', 'contact', 'hi'), row('m2', 'agent', 'Sara here')] } });
    answers(400, 'ok');
    send(h, 'thanks');
    await flush(20);
    click(h.q('[data-msg-retry]'));
    await flush(20);
    expect(lastStatus(h)).toBe('sent');
    expect(thinking(h)).toBe(false);
  });
});

describe('the "jump to latest" pill', () => {
  /** jsdom lays nothing out: the thread overflows, and the visitor is at `top`. */
  function layout(h: Harness, at: { top: number }) {
    const host = h.q('[data-chat-messages]') || h.body;
    Object.defineProperty(host, 'scrollHeight', { configurable: true, value: 2000 });
    Object.defineProperty(host, 'clientHeight', { configurable: true, value: 300 });
    Object.defineProperty(host, 'scrollTop', { configurable: true, get: () => at.top, set: () => {} });
  }
  const pill = (h: Harness) => ({
    hidden: h.q('[data-chat-jump]')!.hidden,
    isNew: h.q('[data-chat-jump]')!.classList.contains('has-new'),
    count: h.q('[data-chat-jump-label]')!.textContent,
  });

  for (const renderer of ['default', 't1', 't2'] as const) {
    it(`counts each reply that arrives while the visitor reads further up (${renderer})`, async () => {
      const h = await openThread({ renderer });
      const at = { top: 0 };
      layout(h, at);
      h.emitMessages([row('m2', 'agent', 'one'), row('m3', 'agent', 'two')]);
      await flush();
      expect(pill(h)).toEqual({ hidden: false, isNew: true, count: '۲' });
      // The same rows again count nothing, the visitor's own line neither.
      h.emitMessages([row('m3', 'agent', 'two'), row('m4', 'contact', 'mine')]);
      h.emitMessages([row('m5', 'agent', 'three')]);
      await flush();
      expect(pill(h).count).toBe('۳'); // (in the visitor's digits)
      // Nothing unread: the chat is open and in view.
      expect(h.unread[h.unread.length - 1] || 0).toBe(0);
    });
  }

  it('counts nothing for a visitor at the end of the thread, nor for another conversation', async () => {
    const h = await openThread();
    const at = { top: 1700 };
    layout(h, at);
    h.emitMessages([row('m2', 'agent', 'one')]);
    await flush();
    expect(pill(h)).toEqual({ hidden: true, isNew: false, count: '' });
    at.top = 0;
    h.emitMessages([row('x1', 'agent', 'elsewhere', 'c2')]);
    await flush();
    expect(pill(h).isNew).toBe(false);
  });
});

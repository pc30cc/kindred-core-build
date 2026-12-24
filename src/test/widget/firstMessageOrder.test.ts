/**
 * A visitor's first message opens the conversation, so it goes alone: what
 * is written before its answer waits for it, then goes one at a time, in the
 * order written, into the conversation it opened. With the SHIPPED runtime.js
 * and the real renderers (coreFeaturesHarness.ts); the chat module is the
 * test's own, so each send answers when the test says so.
 *
 *  - three quick first messages: one request; then the others, in order,
 *    with that conversation's id and no new thread;
 *  - a first message that fails lets the next one open the conversation,
 *    and its own resend goes into it;
 *  - one that never answers holds the others 30 seconds at most;
 *  - the visitor moved to another thread meanwhile: what waited still goes
 *    where it was written, and leaves the thread on screen alone;
 *  - in a conversation that exists, nothing waits.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, win, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';

beforeEach(() => {
  vi.useRealTimers();
  resetWindow();
  document.cookie = 'gs_active=; path=/; max-age=0';
  try { localStorage.clear(); } catch { /* jsdom */ }
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

interface Send {
  text: string;
  conversationId: string | null;
  forceNewConversation: boolean;
  clientMessageId: string;
  onConversation: (cid: string) => void;
  onAccepted: (info: Dict) => void;
  onError: (err: unknown) => void;
}

/** A booted widget whose chat module keeps every send until the test answers it. */
async function start(opts: BootOptions = {}) {
  const sends: Send[] = [];
  const h = boot({ realtime: true, ...opts });
  (win.__gs_mod_chat as Dict).sendMessage = (o: Send) => { sends.push(o); };
  await flush(40);
  h.runtime.setTab('chat');
  await flush(20);
  h.runtime.__test.setConnectionState('online');
  await flush(5);
  const answer = (i: number, conversationId: string) => {
    sends[i].onConversation(conversationId);
    sends[i].onAccepted({ conversationId, messageId: 'm-' + sends[i].text });
  };
  return { h, sends, answer };
}
const write = (h: Harness, ...texts: string[]) => texts.forEach((text) => h.runtime.__test.send(text));
const wire = (sends: Send[]) => sends.map((s) => [s.text, s.conversationId, s.forceNewConversation]);
const state = (h: Harness) => h.runtime.__test.chatState() as unknown as { conversationId: string | null; messages: Dict[] };

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  it('three quick first messages open one conversation, and arrive in the order written', async () => {
    const { h, sends, answer } = await start({ renderer });
    write(h, 'one', 'two', 'three');
    await flush(5);
    expect(wire(sends)).toEqual([['one', null, true]]);
    expect(state(h).messages.map((m) => [m.body, m.status])).toEqual([['one', 'sending'], ['two', 'sending'], ['three', 'sending']]);
    answer(0, 'c-new');
    await flush(5);
    expect(wire(sends).slice(1)).toEqual([['two', 'c-new', false]]);
    answer(1, 'c-new');
    await flush(5);
    expect(wire(sends).slice(2)).toEqual([['three', 'c-new', false]]);
    answer(2, 'c-new');
    await flush(5);
    expect(state(h).conversationId).toBe('c-new');
    expect(state(h).messages.map((m) => [m.body, m.status])).toEqual([['one', 'sent'], ['two', 'sent'], ['three', 'sent']]);
    expect(h.subscriptions.filter((s) => s.startsWith('+')).every((s) => s === '+c-new')).toBe(true);
    // Its conversation exists: nothing waits any more.
    write(h, 'four', 'five');
    await flush(5);
    expect(wire(sends).slice(3)).toEqual([['four', 'c-new', false], ['five', 'c-new', false]]);
  });
});

describe('a first message with no answer', () => {
  it('fails: the next one opens the conversation, and its own resend goes into it', async () => {
    const { h, sends, answer } = await start({ renderer: 't1' });
    write(h, 'one', 'two', 'three');
    await flush(5);
    sends[0].onError({ status: 400 });
    await flush(5);
    expect(wire(sends).slice(1)).toEqual([['two', null, true]]);
    answer(1, 'c-new');
    await flush(5);
    expect(wire(sends).slice(2)).toEqual([['three', 'c-new', false]]);
    answer(2, 'c-new');
    const failed = state(h).messages.find((m) => m.body === 'one')!;
    expect(failed.status).toBe('failed');
    h.q(`[data-msg-retry="${String(failed.localId)}"]`)!.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    await flush(5);
    expect(wire(sends).slice(3)).toEqual([['one', 'c-new', false]]);
  });

  it('never comes: the others wait 30 seconds, no more; a late answer still names the conversation', async () => {
    const { h, sends, answer } = await start({ renderer: 't1' });
    vi.useFakeTimers();
    write(h, 'one', 'two', 'three');
    vi.advanceTimersByTime(29_000);
    expect(wire(sends)).toEqual([['one', null, true]]);
    vi.advanceTimersByTime(2_000);
    expect(wire(sends).slice(1)).toEqual([['two', null, true]]);
    // Both answer now, the late one first: the third goes where they are.
    answer(0, 'c-new');
    answer(1, 'c-new');
    expect(wire(sends).slice(2)).toEqual([['three', 'c-new', false]]);
  });
});

describe('the visitor moved on before the answer', () => {
  it('what waited goes into the conversation it was written in; the thread on screen stays', async () => {
    const { h, sends, answer } = await start({
      renderer: 't1',
      conversations: [{ id: 'c-past', status: 'closed', endedAt: new Date(Date.now() - 3 * 3600_000).toISOString() }],
      history: { 'c-past': [{ id: 'p1', role: 'agent', sender_type: 'agent', text: 'old answer', time: new Date().toISOString() }] },
    });
    write(h, 'one', 'two');
    await flush(5);
    h.runtime.__test.openConversation('c-past');
    await flush(10);
    expect(state(h).conversationId).toBe('c-past');
    answer(0, 'c-new');
    await flush(5);
    expect(wire(sends)).toEqual([['one', null, true], ['two', 'c-new', false]]);
    answer(1, 'c-new');
    await flush(5);
    expect(state(h).conversationId).toBe('c-past');
    expect(h.subscriptions).not.toContain('+c-new');
  });

  it('a new thread\'s first message does not wait for the one before it', async () => {
    const { h, sends } = await start({ renderer: 't1' });
    write(h, 'one');
    await flush(5);
    h.runtime.__test.startNew();
    await flush(10);
    write(h, 'other thread');
    await flush(5);
    expect(wire(sends)).toEqual([['one', null, true], ['other thread', null, true]]);
  });
});

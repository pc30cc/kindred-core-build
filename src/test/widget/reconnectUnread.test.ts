/**
 * A reply that came while the connection was down is told like a live one
 * once it is back: the badge, the toast, the chime's and the public
 * 'message' event's one path, and the read marker when it is in view.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => resetWindow());
afterEach(() => vi.restoreAllMocks());

const row = (id: string, sender: 'contact' | 'agent' | 'ai' | 'system', text: string, extra: Record<string, unknown> = {}) => ({
  id, sender_type: sender, role: sender === 'contact' ? 'visitor' : sender === 'ai' ? 'agent' : sender, text, time: new Date().toISOString(), ...extra,
});

async function thread(opts: BootOptions & { closed?: boolean } = {}) {
  const history: NonNullable<BootOptions['history']> = { c1: [row('m1', 'contact', 'where is my parcel'), row('m2', 'agent', 'one moment')] };
  const h = boot({ realtime: true, publicEvents: true, conversations: [{ id: 'c1', status: 'open', hasVisitorMessage: true }], history, ...opts });
  await flush(20);
  h.runtime.setTab('chat');
  await flush(20);
  expect(h.runtime.__test.chatState().conversationId).toBe('c1');
  if (opts.closed !== false) { h.runtime.close(); await flush(5); }
  return { h, history };
}
const badge = (h: Harness) => h.unread[h.unread.length - 1] || 0;
const told = (h: Harness) => h.events.filter((e) => e.name === 'message').map((e) => (e.payload as { text: string }).text);
const toasts = (h: Harness) => h.shadow.textContent || '';
const reads = (h: Harness) => h.fetches.filter((u) => /\/conversations\/c1\/read/.test(u)).length;
const ids = (h: Harness) => (h.runtime.__test.chatState().messages as Array<{ __id: string }>).map((m) => m.__id);

for (const renderer of ['default', 't1', 't2'] as const) {
  it(`${renderer}: counted, shown and announced with the panel closed, once`, async () => {
    const { h, history } = await thread({ renderer });
    expect(badge(h)).toBe(0);
    history.c1 = [...history.c1, row('m3', 'agent', 'it ships today'), row('m4', 'agent', 'by noon')];
    h.emitReconnect();
    await flush(20);
    expect(ids(h)).toEqual(['m1', 'm2', 'm3', 'm4']);
    expect(badge(h)).toBe(2);
    expect(told(h)).toEqual(['by noon']);
    expect(toasts(h)).toContain('by noon');
    // The same rows once more, from the channel and from another reconnect.
    h.emitMessages([row('m4', 'agent', 'by noon', { conversation_id: 'c1' })]);
    h.emitReconnect();
    await flush(20);
    expect(badge(h)).toBe(2);
    expect(told(h)).toHaveLength(1);
    // And a live one goes on from there.
    h.emitMessages([row('m5', 'agent', 'done', { conversation_id: 'c1' })]);
    await flush(5);
    expect(badge(h)).toBe(3);
  });
}

describe('what is not a missed reply', () => {
  it('nothing new, the visitor\'s own message, a closed line: no count', async () => {
    const { h, history } = await thread();
    h.emitReconnect();
    await flush(20);
    history.c1 = [...history.c1, row('m3', 'contact', 'from my phone'), row('m4', 'system', 'closed', { metadata: { kind: 'conversation_closed' } })];
    h.emitReconnect();
    await flush(20);
    expect(badge(h)).toBe(0);
    expect(told(h)).toEqual([]);
  });

  it('a reply in view: read, not counted', async () => {
    const { h, history } = await thread({ closed: false });
    await new Promise((r) => setTimeout(r, 1100));
    const before = reads(h);
    history.c1 = [...history.c1, row('m3', 'agent', 'it ships today')];
    h.emitReconnect();
    await flush(20);
    expect(h.body.textContent).toContain('it ships today');
    expect(badge(h)).toBe(0);
    expect(told(h)).toEqual([]);
    // (One marker in 4 s at most.)
    await vi.waitFor(() => expect(reads(h)).toBe(before + 1), { timeout: 8000, interval: 100 });
  }, 20_000);

  it('a first history is the thread, not news', async () => {
    const { h } = await thread();
    expect(told(h)).toEqual([]);
    expect(badge(h)).toBe(0);
  });
});

it('a reply the thread list counted already is told, and counts once', async () => {
  const conversations: NonNullable<BootOptions['conversations']> = [{ id: 'c1', status: 'open', hasVisitorMessage: true }];
  const { h, history } = await thread({ closed: false, conversations });
  h.runtime.setTab('home');
  await flush(20);
  const reply = row('m3', 'agent', 'it ships today');
  history.c1 = [...history.c1, reply];
  Object.assign(conversations[0], { unreadCount: 1, unreadReplies: 1, updatedAt: reply.time });
  // Back on the page after a while: the list is read before the connection is up.
  const real = Date.now;
  vi.spyOn(Date, 'now').mockImplementation(() => real.call(Date) + 40_000);
  document.dispatchEvent(new Event('visibilitychange'));
  await flush(20);
  expect(badge(h)).toBe(1);
  h.emitReconnect();
  await flush(20);
  expect(badge(h)).toBe(1);
  expect(told(h)).toEqual(['it ships today']);
  // The next one counts on, and what was read is over.
  const later = (ms: number) => ({ conversation_id: 'c1', time: new Date(Date.parse(reply.time) + ms).toISOString() });
  h.emitMessages([row('m4', 'agent', 'by noon', later(1000))]);
  await flush(5);
  expect(badge(h)).toBe(2);
  h.runtime.setTab('chat');
  await flush(20);
  expect(badge(h)).toBe(0);
}, 20_000);

it('a reload that failed first: told when its retry brings the reply', async () => {
  const rows = [row('m1', 'contact', 'where is my parcel'), row('m2', 'agent', 'one moment')];
  let down = false;
  const { h } = await thread({
    chat: 'real',
    api: (url) => {
      if (!url.includes('/api/widget/history')) return undefined;
      return down ? { status: 503, body: {} } : { body: { messages: rows } };
    },
  });
  rows.push(row('m3', 'agent', 'it ships today'));
  down = true;
  h.emitReconnect();
  await flush(20);
  expect(badge(h)).toBe(0);
  down = false;
  await vi.waitFor(() => expect(badge(h)).toBe(1), { timeout: 8000, interval: 100 });
  expect(told(h)).toEqual(['it ships today']);
}, 20_000);

it('nobody had written yet: a conversation the team started meanwhile comes from the list', async () => {
  const conversations: NonNullable<BootOptions['conversations']> = [];
  const h = boot({ realtime: true, open: false, conversations, history: { 'c-out': [row('o1', 'agent', 'Can I help?')] } });
  await flush(30);
  conversations.push({ id: 'c-out', status: 'open', hasVisitorMessage: false, unreadCount: 1, unreadReplies: 1 });
  h.emitReconnect();
  await flush(30);
  expect(badge(h)).toBe(1);
  expect(h.runtime.__test.chatState().conversationId).toBe('c-out');
});

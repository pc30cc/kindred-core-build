/**
 * How the server's copies of messages meet the thread on screen: the SHIPPED
 * runtime.js in jsdom.
 *
 *   - the copy of a message this tab sent takes that message's own bubble, told
 *     by the key the send carried (`metadata.client_message_id`), whatever
 *     comes first, the copy or the answer to the send, and however many
 *     messages say the same words. Only a row without a key is told by its
 *     words;
 *   - rows are drawn in the server's order whatever order they come in: what a
 *     reconnect brings is older than a reply that came live meanwhile.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, type BootOptions, type Dict } from './coreFeaturesHarness';

type Harness = ReturnType<typeof boot>;
interface Bubble { __id?: string; body: string; sender: string; status: string | null; failReason?: string | null; localId?: string }
interface ChatSend {
  clientMessageId: string;
  onAccepted: (info: Dict) => void;
  onError: (err: unknown) => void;
  onConversation: (cid: string) => void;
}

const T0 = Date.parse('2026-01-01T10:00:00.000Z');
const at = (s: number) => new Date(T0 + s * 1000).toISOString();
const agent = (id: string, s: number): Dict => ({ id, conversation_id: 'c1', role: 'agent', sender_type: 'agent', text: `text of ${id}`, time: at(s) });
/** The server's copy of a visitor's message; `key` is what its send carried. */
const own = (id: string, text: string, s: number, key?: string): Dict => ({
  id, conversation_id: 'c1', role: 'visitor', sender_type: 'contact', text, time: at(s),
  metadata: key ? { source: 'widget', client_message_id: key } : { source: 'widget' },
});

const bubbles = (h: Harness) => h.runtime.__test.chatState().messages as unknown as Bubble[];
const ids = (h: Harness) => bubbles(h).map((m) => m.__id);
const sends = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => p.body as unknown as ChatSend);

async function thread(opts: BootOptions = {}) {
  const h = boot({
    realtime: true,
    hint: { tab: 'chat', conversationId: 'c1' },
    conversations: [{ id: 'c1' }],
    history: { c1: [agent('m1', 0)] },
    ...opts,
  });
  await flush(40);
  h.releaseHistory();
  h.runtime.__test.setConnectionState('online');
  await flush(5);
  expect(ids(h)).toEqual(['m1']);
  return h;
}

beforeEach(() => { resetWindow(); });
afterEach(() => { vi.restoreAllMocks(); });

describe('the server\'s copy of a message this tab sent', () => {
  it('the same words twice, each copy before its own answer: two bubbles, each with its own id', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    h.runtime.__test.send('ok');
    const [a, b] = sends(h);
    h.emitMessages([own('s1', 'ok', 10, a.clientMessageId)]);
    expect(bubbles(h).slice(1).map((m) => [m.localId, m.__id])).toEqual([[a.clientMessageId, 's1'], [b.clientMessageId, undefined]]);
    a.onAccepted({ conversationId: 'c1', messageId: 's1' });
    h.emitMessages([own('s2', 'ok', 11, b.clientMessageId)]);
    b.onAccepted({ conversationId: 'c1', messageId: 's2' });
    await flush(5);
    expect(ids(h)).toEqual(['m1', 's1', 's2']);
  });

  it('the second one reached the server first: each its own id, in the order the server stored them', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    h.runtime.__test.send('ok');
    const [a, b] = sends(h);
    h.emitMessages([own('s2', 'ok', 10, b.clientMessageId)]);
    b.onAccepted({ conversationId: 'c1', messageId: 's2' });
    h.emitMessages([own('s1', 'ok', 11, a.clientMessageId)]);
    a.onAccepted({ conversationId: 'c1', messageId: 's1' });
    await flush(5);
    expect(ids(h)).toEqual(['m1', 's2', 's1']);
  });

  it('one that failed with the same words stays failed: it was never stored', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    h.runtime.__test.send('ok');
    const [a, b] = sends(h);
    b.onError({ status: 429, retryAfter: 30 });
    h.emitMessages([own('s1', 'ok', 10, a.clientMessageId)]);
    expect(bubbles(h).slice(1).map((m) => [m.__id, m.status])).toEqual([['s1', 'sent'], [undefined, 'failed']]);
  });

  it('one whose answer was lost is told by its key: it is there, not failed', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    const [a] = sends(h);
    a.onError({ status: 503 });
    h.emitMessages([own('s1', 'ok', 10, a.clientMessageId)]);
    expect(bubbles(h).slice(1).map((m) => [m.__id, m.status])).toEqual([['s1', 'sent']]);
  });

  it('the same words from another tab are a message of their own', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    h.emitMessages([own('other', 'ok', 10, 'local_1_othertab')]);
    expect(bubbles(h).slice(1).map((m) => [m.__id, m.status])).toEqual([[undefined, 'sending'], ['other', 'sent']]);
  });

  it('a row without a key is told by its words: the oldest one on its way, never a failed one before it', async () => {
    const h = await thread();
    h.runtime.__test.send('ok');
    h.runtime.__test.send('ok');
    h.runtime.__test.send('ok');
    sends(h)[0].onError({ status: 429, retryAfter: 30 });
    h.emitMessages([own('s2', 'ok', 10)]);
    h.emitMessages([own('s3', 'ok', 11)]);
    expect(bubbles(h).slice(1).map((m) => [m.__id, m.status])).toEqual([[undefined, 'failed'], ['s2', 'sent'], ['s3', 'sent']]);
  });

  it('a conversation continued elsewhere has the same words from before: the one still on its way stays', async () => {
    const history: Record<string, Dict[]> = { c1: [agent('m1', 0)], c2: [] };
    const h = await thread({ history });
    h.runtime.__test.send('first');
    h.runtime.__test.send('hello');
    const [a, b] = sends(h);
    history.c2.push(
      { ...own('old', 'hello', 1, 'local_1_before'), conversation_id: 'c2' },
      { ...own('s1', 'first', 10, a.clientMessageId), conversation_id: 'c2' },
    );
    a.onConversation('c2');
    a.onAccepted({ conversationId: 'c2', messageId: 's1', continued: true });
    await flush(5);
    expect(bubbles(h).map((m) => [m.__id, m.body])).toEqual([['old', 'hello'], ['s1', 'first'], [undefined, 'hello']]);
    b.onAccepted({ conversationId: 'c2', messageId: 's2' });
    await flush(5);
    expect(ids(h)).toEqual(['old', 's1', 's2']);
  });
});

describe('the thread\'s order', () => {
  it('a reply that came live before the history of a reconnect stays below what was missed', async () => {
    const history = { c1: [agent('m1', 0)] };
    const h = await thread({ history, holdHistory: true });
    history.c1.push(agent('m2', 10), agent('m3', 20), agent('m4', 30));
    h.emitReconnect();
    h.emitMessages([agent('m4', 30)]);
    await flush(5);
    h.releaseHistory();
    await flush(5);
    expect(ids(h)).toEqual(['m1', 'm2', 'm3', 'm4']);
    const drawn = h.body.textContent || '';
    expect(drawn.indexOf('text of m3')).toBeGreaterThan(-1);
    expect(drawn.indexOf('text of m3')).toBeLessThan(drawn.indexOf('text of m4'));
  });

  it('the history was read before that reply was stored: the same', async () => {
    const history = { c1: [agent('m1', 0)] };
    const h = await thread({ history, holdHistory: true });
    history.c1.push(agent('m2', 10), agent('m3', 20));
    h.emitReconnect();
    h.emitMessages([agent('m4', 30)]);
    await flush(5);
    h.releaseHistory();
    await flush(5);
    expect(ids(h)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('the visitor\'s own message takes the server\'s time, not the device\'s: what was missed goes on its right side', async () => {
    const history = { c1: [agent('m1', 0)] };
    const h = await thread({ history, holdHistory: true });
    h.runtime.__test.send('mine');
    const [a] = sends(h);
    a.onAccepted({ conversationId: 'c1', messageId: 's1' });
    h.emitReconnect();
    h.emitMessages([agent('m4', 30)]);
    history.c1.push(agent('m2', 10), own('s1', 'mine', 15, a.clientMessageId), agent('m3', 20), agent('m4', 30));
    h.releaseHistory();
    await flush(5);
    expect(ids(h)).toEqual(['m1', 'm2', 's1', 'm3', 'm4']);
  });

  it('messages written while away take the server\'s order once they are stored, whatever stood there before', async () => {
    const h = await thread();
    h.runtime.__test.send('three');
    h.runtime.__test.send('five');
    const [a, b] = sends(h);
    // Back online: the team's two, written meanwhile, reach this page first.
    h.emitMessages([agent('o6', 10), agent('o4', 11)]);
    expect(bubbles(h).map((m) => m.body)).toEqual(['text of m1', 'three', 'five', 'text of o6', 'text of o4']);
    a.onAccepted({ conversationId: 'c1', messageId: 's3' });
    h.emitMessages([own('s3', 'three', 12, a.clientMessageId)]);
    // The one still on its way keeps its place.
    expect(bubbles(h).map((m) => m.body)).toEqual(['text of m1', 'five', 'text of o6', 'text of o4', 'three']);
    h.emitMessages([own('s5', 'five', 13, b.clientMessageId)]);
    b.onAccepted({ conversationId: 'c1', messageId: 's5' });
    await flush(5);
    expect(ids(h)).toEqual(['m1', 'o6', 'o4', 's3', 's5']);
    const drawn = h.body.textContent || '';
    expect(drawn.indexOf('text of o4')).toBeLessThan(drawn.indexOf('three'));
  });

  it('a new reply goes below the visitor\'s own message, whatever the device\'s clock says', async () => {
    const h = await thread();
    h.runtime.__test.send('mine');
    h.emitMessages([agent('m2', 10)]);
    expect(ids(h)).toEqual(['m1', undefined, 'm2']);
  });

  it('a row that does not say its time goes last', async () => {
    const h = await thread();
    const untimed = agent('m3', 0);
    delete untimed.time;
    h.emitMessages([agent('m2', 10), untimed]);
    h.emitMessages([agent('m4', 20)]);
    expect(ids(h)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });

  it('two rows of one moment keep the order they came in', async () => {
    const h = await thread();
    h.emitMessages([agent('m2', 10), agent('m3', 10)]);
    h.emitMessages([agent('m4', 10)]);
    expect(ids(h)).toEqual(['m1', 'm2', 'm3', 'm4']);
  });
});

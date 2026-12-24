/**
 * Which conversation the polling loop stays on: the SHIPPED runtime.js with
 * its real chat module (runtime-chat.js), over a /poll the test answers when
 * it likes.
 *
 *   - an answer asked for before the conversation changed (the visitor's
 *     message opened a new one, another was opened, a fresh one was started)
 *     says nothing about the one on screen: the loop stays on that one and the
 *     older rows are left out;
 *   - an answer that names the conversation on screen counts, whatever was
 *     asked;
 *   - without a usable id the server's own pick is still taken;
 *   - a conversation the server refuses is let go, on screen too: the
 *     visitor's live one takes its place. A 403 about anything else (the
 *     session, the page) leaves it where it is.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, type ApiAnswer, type Dict } from './coreFeaturesHarness';

const OLD = 'c-old';
const NEW = 'c-new';
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const row = (id: string, text: string): Dict => ({ id, role: 'agent', sender_type: 'agent', text, time: '2026-01-01T00:00:00Z' });

interface Poll { asked: string | null; answer: (body: Dict, status?: number) => void }

/** A visitor on `c-old`, polling; every /poll waits for the test's answer. */
function start(opts: { hint?: string | null; history?: Record<string, Dict[]>; sent?: () => ApiAnswer | Promise<ApiAnswer> } = {}) {
  const polls: Poll[] = [];
  const hint = opts.hint === undefined ? OLD : opts.hint;
  const h = boot({
    chat: 'real',
    hint: hint ? { tab: 'chat', conversationId: hint } : undefined,
    conversations: hint ? [{ id: OLD }, { id: NEW }] : [],
    api: (url) => {
      if (url.includes('/api/widget/poll')) {
        const asked = new URL(url).searchParams.get('conversation_id');
        return new Promise<ApiAnswer>((done) => polls.push({ asked, answer: (body, status) => done({ body, status }) }));
      }
      if (url.includes('/api/widget/history')) return { body: { messages: opts.history?.[new URL(url).searchParams.get('conversation_id') || ''] || [] } };
      if (url.endsWith('/api/widget/message')) return opts.sent ? opts.sent() : { body: { conversation_id: NEW, message_id: 'm-sent' } };
      return undefined;
    },
  });
  return { h, polls, text: () => h.body.textContent || '' };
}

beforeEach(() => { vi.useFakeTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('a /poll answer that comes after the conversation changed', () => {
  it('the visitor\'s message opened a new one: the loop stays on it, and its replies arrive', async () => {
    const s = start();
    await wait(5_000);
    expect(s.polls.map((p) => p.asked)).toEqual([OLD]);
    // Connected once the first answer is in; the next poll is on its way when the visitor writes.
    s.polls[0].answer({ conversation_id: OLD, status: 'closed', messages: [] });
    await wait(4_500);
    expect(s.polls.map((p) => p.asked)).toEqual([OLD, OLD]);
    s.h.runtime.__test.send('one more thing');
    await wait(500);
    expect(s.h.runtime.__test.chatState().conversationId).toBe(NEW);

    s.polls[1].answer({ conversation_id: OLD, status: 'closed', messages: [row('m-late', 'from the one before')] });
    await wait(4_500);
    expect(s.polls[2].asked).toBe(NEW);
    expect(s.text()).not.toContain('from the one before');

    s.polls[2].answer({ conversation_id: NEW, status: 'open', messages: [row('m-reply', 'the answer')] });
    await wait(500);
    expect(s.text()).toContain('the answer');
  });

  it('another conversation was opened meanwhile: the same', async () => {
    const s = start();
    await wait(5_000);
    s.h.runtime.__test.openConversation(NEW);
    await wait(500);
    s.polls[0].answer({ conversation_id: OLD, status: 'open', messages: [row('m-late', 'from the one before')] });
    await wait(4_500);
    expect(s.polls[1].asked).toBe(NEW);
    expect(s.text()).not.toContain('from the one before');
  });

  it('a fresh one was started meanwhile: the one left behind does not come back', async () => {
    const s = start();
    await wait(5_000);
    s.h.runtime.__test.startNew();
    await wait(500);
    s.polls[0].answer({ conversation_id: OLD, status: 'open', messages: [row('m-late', 'from the one before')] });
    await wait(4_500);
    expect(s.h.runtime.__test.chatState().conversationId).toBeNull();
    expect(s.polls[1].asked).toBeNull();
    expect(s.text()).not.toContain('from the one before');
  });
});

describe('an answer about the conversation on screen', () => {
  it('asked without an id, it names the one the visitor\'s message opened meanwhile: its rows are drawn', async () => {
    const s = start({ hint: null });
    s.h.runtime.setTab('chat');
    await wait(5_000);
    expect(s.polls[0].asked).toBeNull();
    s.polls[0].answer({ conversation_id: null, status: 'unknown', messages: [] });
    await wait(4_500);
    s.h.runtime.__test.send('hello');
    await wait(500);
    expect(s.h.runtime.__test.chatState().conversationId).toBe(NEW);
    s.polls[1].answer({ conversation_id: NEW, status: 'open', messages: [row('m-reply', 'the answer')] });
    await wait(500);
    expect(s.text()).toContain('the answer');
  });

  it('the server names another one for an id it does not know: the loop takes that one', async () => {
    const s = start();
    await wait(5_000);
    s.polls[0].answer({ conversation_id: NEW, status: 'open', messages: [] });
    await wait(4_500);
    expect(s.polls[1].asked).toBe(NEW);
  });
});

describe('a conversation /poll refuses', () => {
  const REFUSED = { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' };
  const history = { [OLD]: [row('m-old', 'an older answer')], [NEW]: [row('m-new', 'the live one\'s answer')] };

  it('leaves the screen, is asked for no more, and the live one takes its place', async () => {
    const s = start({ history });
    await wait(5_000);
    expect(s.text()).toContain('an older answer');
    s.polls[0].answer(REFUSED, 403);
    await wait(4_500);
    expect(s.h.runtime.__test.chatState().conversationId).toBeNull();
    expect(s.text()).not.toContain('an older answer');
    expect(s.polls[1].asked).toBeNull();

    s.polls[1].answer({ conversation_id: NEW, status: 'open', messages: [] });
    await wait(4_500);
    expect(s.h.runtime.__test.chatState().conversationId).toBe(NEW);
    expect(s.text()).toContain('the live one\'s answer');
    expect(s.polls[2].asked).toBe(NEW);
  });

  it('what the visitor wrote and had not gone stays, and goes into the conversation that follows', async () => {
    let up = false;
    const s = start({ history, sent: () => (up ? { body: { conversation_id: NEW, message_id: 'm-sent' } } : Promise.reject(new Error('dropped'))) });
    await wait(5_000);
    s.polls[0].answer({ conversation_id: OLD, status: 'open', messages: [] });
    await wait(4_500);
    s.h.runtime.__test.send('one more thing');
    await wait(500);
    s.polls[1].answer(REFUSED, 403);
    await wait(500);
    expect(s.text()).not.toContain('an older answer');
    expect(s.text()).toContain('one more thing');

    up = true;
    await wait(4_500);
    s.polls[2].answer({ conversation_id: null, status: 'unknown', messages: [] });
    await wait(15_000);
    expect(s.h.runtime.__test.chatState().conversationId).toBe(NEW);
    expect(s.text().split('one more thing')).toHaveLength(2);
    const last = s.h.posts.filter((p) => p.url.endsWith('/api/widget/message')).pop()!;
    expect(last.body).toMatchObject({ message: 'one more thing' });
    expect(last.body.conversation_id).not.toBe(OLD);
  });

  it.each([
    ['the session', { error: 'Workspace does not match session', code: 'WORKSPACE_MISMATCH' }],
    ['nothing it names', { error: 'Forbidden' }],
  ])('a 403 about %s leaves it on screen and asks for it again', async (_what, body) => {
    const s = start({ history });
    await wait(5_000);
    s.polls[0].answer(body, 403);
    await wait(500);
    // (A refusal without a code has the session recovered, and is asked once more.)
    if (s.polls[1]) s.polls[1].answer(body, 403);
    await wait(4_500);
    expect(s.h.runtime.__test.chatState().conversationId).toBe(OLD);
    expect(s.text()).toContain('an older answer');
    expect(s.polls[s.polls.length - 1].asked).toBe(OLD);
  });
});

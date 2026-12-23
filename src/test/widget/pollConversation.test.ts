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
 *   - without a usable id the server's own pick is still taken.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, type ApiAnswer, type Dict } from './coreFeaturesHarness';

const OLD = 'c-old';
const NEW = 'c-new';
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const row = (id: string, text: string): Dict => ({ id, role: 'agent', sender_type: 'agent', text, time: '2026-01-01T00:00:00Z' });

interface Poll { asked: string | null; answer: (body: Dict) => void }

/** A visitor on `c-old`, polling; every /poll waits for the test's answer. */
function start(opts: { hint?: string | null } = {}) {
  const polls: Poll[] = [];
  const hint = opts.hint === undefined ? OLD : opts.hint;
  const h = boot({
    chat: 'real',
    hint: hint ? { tab: 'chat', conversationId: hint } : undefined,
    conversations: hint ? [{ id: OLD }, { id: NEW }] : [],
    api: (url) => {
      if (url.includes('/api/widget/poll')) {
        const asked = new URL(url).searchParams.get('conversation_id');
        return new Promise<ApiAnswer>((done) => polls.push({ asked, answer: (body) => done({ body }) }));
      }
      if (url.includes('/api/widget/history')) return { body: { messages: [] } };
      if (url.endsWith('/api/widget/message')) return { body: { conversation_id: NEW, message_id: 'm-sent' } };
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

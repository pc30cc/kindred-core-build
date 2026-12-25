/**
 * A conversation whose history does not come (a dropped request, a 5xx) is
 * never drawn as an empty one: the chat says so with a Retry, asks again by
 * itself, keeps the composer usable, and is marked read only once its lines
 * are in. Driven through the shipped runtime.js and runtime-chat.js.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Harness } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); before = 0; });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const RENDERERS = ['default', 't1', 't2'] as const;
const row = (id: string, sender: 'contact' | 'agent', text: string, at: string) => ({
  id, sender_type: sender, role: sender === 'contact' ? 'visitor' : 'agent', text, time: at,
});
const HISTORY = [
  row('m1', 'contact', 'where is my parcel', '2026-12-20T10:00:00Z'),
  row('m2', 'agent', 'it ships today', '2026-12-20T10:01:00Z'),
];
const ERROR_FA = 'بارگذاری این گفتگو انجام نشد';

/**
 * The panel is open on home, its conversation behind it (the boot's own
 * request for its history failed too), and the visitor opens the chat.
 * `fail`: how many history requests answer 503 from then on.
 */
async function openThread(fail: number, opts: BootOptions = {}, rows = HISTORY) {
  let left = Infinity;
  const api = (url: string, init?: RequestInit): ApiAnswer | undefined => {
    if (url.includes('/api/widget/history')) {
      if (left > 0) { left -= 1; return { status: 503, body: { error: 'x' } }; }
      return { body: { messages: rows } };
    }
    if (url.endsWith('/api/widget/message') && init?.method === 'POST') return { body: { ok: true, conversation_id: 'c1', message_id: 'm-new' } };
    return undefined;
  };
  vi.useFakeTimers();
  const h = boot({ realtime: true, chat: 'real', conversations: [{ id: 'c1', hasVisitorMessage: true, unreadReplies: 1, unreadCount: 1 }], api, ...opts });
  await tick(50);
  left = fail;
  before += asked(h);
  h.runtime.setTab('chat');
  await tick(0);
  return h;
}
let before = 0;
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms).then(() => vi.advanceTimersByTimeAsync(1));
/** The history requests since the chat was opened (`openThread`). */
const asked = (h: Harness) => h.fetches.filter((u) => u.includes('/api/widget/history')).length - before;
const reads = (h: Harness) => h.fetches.filter((u) => /\/conversations\/c1\/read/.test(u)).length;
const retryBtn = (h: Harness) => h.q<HTMLButtonElement>('[data-body] [data-thread-retry]');
const bodies = (h: Harness) => (h.runtime.__test.chatState().messages as Array<{ body: string }>).map((m) => m.body);

for (const renderer of RENDERERS) {
  describe(`a history that did not come (${renderer})`, () => {
    it('is said, with a Retry, never drawn as an empty conversation; the thread stays unread', async () => {
      const h = await openThread(1, { renderer });
      expect(asked(h)).toBe(1);
      expect(h.body.textContent).toContain(ERROR_FA);
      expect(retryBtn(h)).toBeTruthy();
      expect(h.lastCall('emptyHtml')).toBeUndefined();
      // The composer is there: the conversation can still be written in.
      expect(h.q('[data-msg-input]')!.isConnected).toBe(true);
      await tick(1000);
      expect(reads(h)).toBe(0);
    });

    it('is asked for again by itself, and the thread is read once its lines are in', async () => {
      const h = await openThread(1, { renderer });
      await tick(2000);
      expect(asked(h)).toBe(2);
      expect(bodies(h)).toEqual(['where is my parcel', 'it ships today']);
      expect(h.body.textContent).toContain('it ships today');
      expect(h.body.textContent).not.toContain(ERROR_FA);
      expect(retryBtn(h)).toBeNull();
      expect(reads(h)).toBe(1);
    });

    it('Retry asks at once', async () => {
      const h = await openThread(1, { renderer });
      click(retryBtn(h));
      await tick(0);
      expect(asked(h)).toBe(2);
      expect(h.body.textContent).toContain('it ships today');
      expect(reads(h)).toBe(1);
      // And the wait it replaced asks nothing more.
      await tick(60_000);
      expect(asked(h)).toBe(2);
    });
  });
}

describe('a history that keeps failing', () => {
  it('is asked for three more times, then again when the visitor comes back to the chat', async () => {
    const h = await openThread(4);
    await tick(2000); await tick(5000); await tick(15_000);
    expect(asked(h)).toBe(4);
    await tick(300_000);
    expect(asked(h)).toBe(4);
    expect(retryBtn(h)).toBeTruthy();
    expect(retryBtn(h)!.disabled).toBe(false);

    h.runtime.setTab('home');
    await tick(0);
    h.runtime.setTab('chat');
    await tick(0);
    expect(asked(h)).toBe(5);
    expect(h.body.textContent).toContain('it ships today');
    expect(reads(h)).toBe(1);
  });

  it('and when they come back to the page with the chat open', async () => {
    const h = await openThread(4);
    await tick(60_000);
    expect(asked(h)).toBe(4);
    expect(retryBtn(h)).toBeTruthy();
    // (The widgets earlier tests left on this page hear it too.)
    document.dispatchEvent(new Event('visibilitychange'));
    await tick(0);
    expect(asked(h)).toBeGreaterThan(4);
    expect(h.body.textContent).toContain('it ships today');
    expect(retryBtn(h)).toBeNull();
  });

  it('is not asked for once the visitor opened another conversation', async () => {
    const h = await openThread(1);
    h.runtime.__test.startNew();
    await tick(60_000);
    expect(asked(h)).toBe(1);
    expect(h.body.textContent).not.toContain(ERROR_FA);
  });
});

describe('meanwhile', () => {
  it('what the visitor writes is sent, and keeps its place after the lines that come later', async () => {
    const h = await openThread(1);
    h.runtime.__test.setConnectionState('online');
    typeInto(h.q<HTMLTextAreaElement>('[data-msg-input]')!, 'hello?');
    click(h.q('[data-send-btn]'));
    await tick(100);
    expect(h.posts.filter((p) => p.url.endsWith('/api/widget/message'))).toHaveLength(1);
    expect(h.body.textContent).toContain('hello?');
    expect(h.body.textContent).toContain(ERROR_FA);
    await tick(2000);
    expect(bodies(h)).toEqual(['where is my parcel', 'it ships today', 'hello?']);
  });

  it('a live reply keeps its place too, and comes once', async () => {
    const live = row('m3', 'agent', 'and arrives tomorrow', '2026-12-20T10:02:00Z');
    const h = await openThread(1, {}, [...HISTORY, live]);
    h.emitMessages([{ ...live, conversation_id: 'c1' }]);
    await tick(0);
    expect(bodies(h)).toEqual(['and arrives tomorrow']);
    await tick(2000);
    h.emitMessages([{ ...live, conversation_id: 'c1' }]);
    await tick(0);
    expect(bodies(h)).toEqual(['where is my parcel', 'it ships today', 'and arrives tomorrow']);
  });

  it('no form takes the place of a conversation that exists (the team is away)', async () => {
    const h = await openThread(1, { config: { availability: { state: 'offline', offline_mode: 'capture_message', next_open_at: null } } });
    expect(h.q('[data-fb="message"]')).toBeNull();
    expect(h.body.textContent).toContain(ERROR_FA);
  });

  it('a reload after a reconnect that fails keeps the lines on screen and asks again', async () => {
    let down = false;
    const h = await openThread(0, {
      api: (url) => {
        if (!url.includes('/api/widget/history')) return undefined;
        return down ? { status: 503, body: {} } : { body: { messages: HISTORY } };
      },
    });
    expect(h.body.textContent).toContain('it ships today');
    down = true;
    h.emitReconnect();
    await tick(0);
    expect(asked(h)).toBe(1);
    expect(h.body.textContent).toContain('it ships today');
    expect(h.body.textContent).not.toContain(ERROR_FA);
    down = false;
    await tick(2000);
    expect(asked(h)).toBe(2);
  });
});

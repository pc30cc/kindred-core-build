/**
 * One call, several pages of the site open. LiveKit knows the visitor by one
 * identity per call, so one page holds it. A page that opens while another
 * holds the call leaves it there and offers to continue it here; taken over,
 * the page that held it lets go without a cancel and offers it back. The
 * pages speak over a BroadcastChannel named by the call; where the browser
 * has none (or the pages are of two origins), LiveKit's own word that the
 * identity joined again does the same.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type ApiAnswer, type CallServerState, type Engine, type Mounted, type MountOptions,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
/** LiveKit's DisconnectReason for an identity that joined again. */
const DUPLICATE_IDENTITY = 2;

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

/** The browser's BroadcastChannel between the pages of one test. */
function browser() {
  const open = new Set<{ name: string; onmessage: ((e: { data: unknown }) => void) | null }>();
  class BroadcastChannel {
    onmessage: ((e: { data: unknown }) => void) | null = null;
    constructor(public name: string) { open.add(this); }
    postMessage(data: unknown) {
      for (const c of open) {
        if (c === this || c.name !== this.name) continue;
        void Promise.resolve().then(() => { if (open.has(c)) c.onmessage?.({ data }); });
      }
    }
    close() { open.delete(this); }
  }
  return { open, setup: (win: Mounted['win']) => { Object.assign(win, { BroadcastChannel }); } };
}

/** A page of the site: with `resumes`, its bootstrap finds the visitor's call. */
function tab(s: CallServerState, opts: { setup?: MountOptions['setup']; resumes?: boolean; start?: () => Promise<ApiAnswer>; mountExtra?: Record<string, unknown>; bootstrap?: Record<string, unknown> } = {}) {
  const api = fakeApi(callRoutes(s, (req) => (req.path.endsWith('/calls/request')
    ? opts.start?.() ?? { body: { status: opts.resumes === false ? 'queued' : 'resumed', call_id: 'c1', session: 'S1', call_state: s.state, call_type: 'audio', queue_position: 1 } } : undefined)));
  const m = mountCallWidget({
    locale: 'en', now: NOW, liveKit: true, fetch: api.fetch, setup: opts.setup, mountExtra: opts.mountExtra,
    bootstrap: {
      ...(opts.resumes === false ? {} : { active_call: { call_id: 'c1', state: s.state, session: 'S1', call_type: 'audio', created_at: new Date(NOW - 60_000).toISOString(), queue_position: 1 } }),
      ...opts.bootstrap,
    },
  });
  m.loadLinks();
  const posts = (tail: string) => api.requests.filter((r) => r.method === 'POST' && r.path.endsWith(tail)).length;
  return { m, api, c: m.ctrl as unknown as Engine & { heldCall: unknown }, posts };
}
const wait = async (ms = 1_000) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const offer = (m: Mounted) => m.q('[data-screen="home"] [data-action="take-call"]');

describe('a second page of the site during a call', () => {
  it('leaves the call where it is, and offers to continue it here', async () => {
    const b = browser();
    const s: CallServerState = { state: 'active' };
    const first = tab(s, b);
    await wait();
    first.m.lk!.room().join('operator:1');
    expect(first.c.state).toBe('in_call');

    const second = tab(s, b);
    await wait();
    expect(second.c.state).toBe('online_available');
    expect(second.c.open).toBe(false);
    expect(second.posts('/join-token')).toBe(0);
    expect(second.m.lk!.rooms).toHaveLength(0);
    expect(first.c.state).toBe('in_call');
    expect(first.m.lk!.rooms).toHaveLength(1);

    second.m.open();
    expect(offer(second.m)!.textContent).toContain(second.c.t('restore_call'));
    expect(offer(second.m)!.textContent).toContain(second.c.t('call_elsewhere'));

    // Continued here: this page joins, the other lets go of it and offers it back.
    offer(second.m)!.click();
    await wait();
    expect(second.c.state).toBe('in_call');
    expect(second.m.lk!.rooms).toHaveLength(1);
    expect(first.c.state).toBe('online_available');
    expect(first.c.callId).toBeNull();
    expect(first.m.lk!.room().disconnected).toBe(true);
    expect(first.posts('/cancel')).toBe(0);
    expect(offer(first.m)).not.toBeNull();
    const polled = first.api.requests.length;
    await wait(12_000);
    expect(first.api.requests.length).toBe(polled);
  });

  it('in the line too: the page that waits keeps its place, and joins alone', async () => {
    const b = browser();
    const s: CallServerState = { state: 'queued', position: 1 };
    const first = tab(s, b);
    await wait();
    const second = tab(s, b);
    await wait();
    expect(first.c.state).toBe('queue_waiting');
    expect(second.c.state).toBe('online_available');
    s.state = 'active';
    await wait(5_000);
    expect(first.c.state).toBe('in_call');
    expect(first.m.lk!.rooms).toHaveLength(1);
    expect(second.m.lk!.rooms).toHaveLength(0);
  });

  it('offline meanwhile (the operator is in that very call): the offer still shows', async () => {
    const b = browser();
    const s: CallServerState = { state: 'active' };
    tab(s, b);
    await wait();
    const second = tab(s, { ...b, bootstrap: { presence: { any_available: false }, config: { offline_behavior: 'hide' } } });
    await wait();
    second.m.open();
    expect(offer(second.m)).not.toBeNull();
  });

  it('the call over in its page: the offer goes', async () => {
    const b = browser();
    const s: CallServerState = { state: 'active' };
    const first = tab(s, b);
    await wait();
    const second = tab(s, b);
    await wait();
    second.m.open();
    expect(offer(second.m)).not.toBeNull();
    first.c.cancelCall();
    await wait();
    expect(offer(second.m)).toBeNull();
    expect(second.m.screenId()).toBe('home');
    // Nothing of the call is left open behind it.
    expect(b.open.size).toBe(0);
  });

  it('a voice call pressed here instead continues that call here', async () => {
    const b = browser();
    const s: CallServerState = { state: 'queued', position: 1 };
    const first = tab(s, b);
    await wait();
    const second = tab(s, b);
    await wait();
    second.c.startCall('voice');
    await wait();
    expect(second.c.state).toBe('queue_waiting');
    expect(first.c.state).toBe('online_available');
    expect(first.posts('/cancel')).toBe(0);
  });
});

describe('a start called off on a page that offers another page\'s call', () => {
  /** The start request's answer, held back until the visitor has called it off. */
  async function calledOff(answer: string) {
    const b = browser();
    const s: CallServerState = { state: 'queued', position: 1 };
    tab(s, b);
    await wait();
    let reply!: (a: ApiAnswer) => void;
    const second = tab(s, { ...b, start: () => new Promise((r) => { reply = r; }) });
    await wait();
    expect(second.c.heldCall).not.toBeNull();
    second.c.startCall('voice');
    second.c.cancelCall();
    reply({ body: { status: 'x', call_id: answer, session: 'S2' } });
    await settle();
    return second.api.requests.filter((r) => r.path.endsWith('/cancel')).map((r) => r.path);
  }

  it('that very call goes on over there', async () => {
    expect(await calledOff('c1')).toEqual([]);
  });

  it('a new call (that one was over) is cancelled: it rings nobody', async () => {
    expect(await calledOff('c2')).toEqual(['/api/call-widget/calls/c2/cancel']);
  });
});

describe('a page alone with its call', () => {
  it('a refresh or a click to the site\'s next page goes on with it at once', () => {
    const b = browser();
    const key = 'ccw_active_call_session:t';
    const { c } = tab({ state: 'active' }, {
      mountExtra: { activeSessionKey: key },
      setup: (win) => { b.setup(win); (win as unknown as Window).sessionStorage.setItem(key, 'S1'); },
    });
    expect(c.callId).toBe('c1');
    expect(c.open).toBe(true);
  });

  it('a new page, no other holding the call, continues it a moment later', async () => {
    const b = browser();
    const s: CallServerState = { state: 'active' };
    const { m, c } = tab(s, b);
    await wait(300);
    expect(c.state).toBe('in_call');
    expect(c.open).toBe(true);
    expect(m.lk!.rooms).toHaveLength(1);
  });

  it('a page without a call opens no channel', async () => {
    const b = browser();
    const { c } = tab({ state: 'queued' }, { ...b, resumes: false });
    await wait();
    expect(b.open.size).toBe(0);
    c.startCall('voice');
    await wait();
    expect(b.open.size).toBe(1);
  });
});

describe('without a channel between the pages', () => {
  it.each([[DUPLICATE_IDENTITY], ['DUPLICATE_IDENTITY']])('the identity joined again (%j): this page lets go of the call, sends no cancel and offers it back', async (reason) => {
    const { m, c, posts } = tab({ state: 'active' });
    await wait();
    m.lk!.room().join('operator:1');
    m.lk!.room().emit('disconnected', reason);
    await wait();
    expect(c.state).toBe('online_available');
    expect(c.callId).toBeNull();
    expect(c.error).toBeNull();
    expect(posts('/cancel')).toBe(0);
    expect(m.context().audio.isActive()).toBe(false);
    expect(offer(m)).not.toBeNull();
    offer(m)!.click();
    await wait();
    expect(c.state).toBe('in_call');
    expect(m.lk!.rooms).toHaveLength(2);
  });
});

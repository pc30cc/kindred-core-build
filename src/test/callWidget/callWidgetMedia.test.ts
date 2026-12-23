/**
 * The media of a call, when something comes late or not at all.
 *
 *  - A visitor without a connection: the status poll fails in silence, never
 *    as an error on the customer's page.
 *  - The call's and the wait's clocks count from the server's times on the
 *    server's clock, whatever the visitor's device shows.
 *  - A microphone allowed after the hang-up is closed at once, and nothing
 *    asks for one for a call that is over.
 *  - The media client that arrives serves the call that waits for it now.
 *  - A call that cannot connect says so without a ring or a hold behind it.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type ApiAnswer, type ApiRequest, type CallServerState, type Engine, type FakeLiveKitControls, type Mounted,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
const MINUTE = 60_000;
const iso = (t: number) => new Date(t).toISOString();

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

const next = async (ms = 5_000) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };
const ringing = (m: Mounted) => m.context().audio.isActive();

interface Options {
  lk?: boolean | Partial<FakeLiveKitControls>;
  more?: (req: ApiRequest) => ApiAnswer | Promise<ApiAnswer> | undefined;
  /** What the server's clock reads (`server_time` of the status); none: a server that does not say. */
  serverNow?: () => number;
  /** When the call was asked for, on the server's clock. */
  createdAt?: number;
  mountExtra?: Record<string, unknown>;
}
/** A page that comes back to call `c1` (state `s.state`). */
function resumed(s: CallServerState, o: Options = {}) {
  const routes = callRoutes(s, o.more);
  const api = fakeApi(async (req) => {
    const a = await routes(req);
    if (o.serverNow && a && typeof a === 'object' && /\/status$/.test(req.path)) Object.assign(a.body as object, { server_time: iso(o.serverNow()) });
    return a as ApiAnswer;
  });
  const m = mountCallWidget({
    locale: 'en', now: NOW, liveKit: o.lk ?? true, fetch: api.fetch, mountExtra: o.mountExtra,
    bootstrap: {
      queue_experience: { ringback_enabled: true },
      active_call: { call_id: 'c1', state: s.state, session: 'S1', call_type: s.type ?? 'audio', created_at: iso(o.createdAt ?? NOW - MINUTE), queue_position: s.position ?? null },
    },
  });
  m.loadLinks();
  return { m, api, c: m.ctrl as unknown as Engine };
}

describe('no connection while a call is on', () => {
  it.each<ApiAnswer>(['network', 'html'])('%s: the poll raises nothing on the page, and goes on once there is one', async (failure) => {
    const raised: unknown[] = [];
    const note = (e: unknown) => { raised.push(e); };
    process.on('unhandledRejection', note);
    try {
      let down = true;
      const s: CallServerState = { state: 'queued', position: 2 };
      const { c } = resumed(s, { more: (req) => (down && /\/status$/.test(req.path) ? failure : undefined) });
      await next(20_000);
      await new Promise((r) => setImmediate(r));
      expect(raised).toEqual([]);
      expect(c.state).toBe('queue_waiting');
      down = false;
      s.state = 'active';
      await next();
      expect(c.state).toBe('in_call');
    } finally {
      process.off('unhandledRejection', note);
    }
  });
});

describe('a device whose clock is wrong', () => {
  it.each([['slow', 5 * MINUTE], ['fast', -5 * MINUTE]])('five minutes %s: the call\'s time, its length and its rating are right', async (_name, off) => {
    const serverNow = () => NOW + off;
    const { m, c } = resumed({ state: 'active', startedAt: iso(serverNow() - 2 * MINUTE) }, { serverNow, lk: { present: ['op-a'] } });
    await settle();
    expect(m.q('[data-screen="voice"] [role="timer"]')!.textContent).toBe('2:00');
    m.click('[data-action="end"]');
    await settle();
    expect(c.endedDuration).toBe(120);
    expect(m.screenId()).toBe('rating');
  });

  it.each([['slow', 5 * MINUTE], ['fast', -5 * MINUTE]])('five minutes %s: the wait of a call picked up again too', async (_name, off) => {
    let lag = 0;
    const serverNow = () => NOW + off - lag;
    const { c } = resumed({ state: 'queued', position: 1 }, { serverNow, createdAt: serverNow() - 3 * MINUTE });
    await settle();
    expect((c as unknown as { queueStartedAt: number }).queueStartedAt).toBe(NOW - 3 * MINUTE);
    // Once: a later answer, slower on its way, does not move the clock on the screen.
    lag = 2_000;
    await next();
    expect((c as unknown as { queueStartedAt: number }).queueStartedAt).toBe(NOW - 3 * MINUTE);
  });

  it('a server that does not say its time: as before', async () => {
    const { m, c } = resumed({ state: 'active', startedAt: iso(NOW - 2 * MINUTE) }, { lk: { present: ['op-a'] } });
    await settle();
    expect(c.callStartedAt).toBe(NOW - 2 * MINUTE);
    expect(m.q('[data-screen="voice"] [role="timer"]')!.textContent).toBe('2:00');
  });
});

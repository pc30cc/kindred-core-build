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

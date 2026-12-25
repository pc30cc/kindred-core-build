/**
 * The visitor's session (`x-cc-session`) on a page that stays open: the one a
 * page load gets is short, so a request the server answers `401
 * invalid_session` outside a call asks the bootstrap for a new one and goes
 * out once more; the minute-by-minute look at an offline team keeps the
 * session its answer carries. A call's own session is never replaced (the
 * server signs it for as long as the call can last:
 * src/test/calls/callStateGuards.test.ts).
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callBootstrap, closeCallWidgets, fakeApi, mountCallWidget, settle, type ApiAnswer, type ApiRequest, type Engine, type MountOptions } from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
const EXPIRED: ApiAnswer = { status: 401, body: { error: 'invalid_session' } };

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

/** A server that accepts only the session `live.session`, and whose bootstrap hands it out. */
function engine(live: { session: string; bootstrap?: ApiAnswer }, route: (req: ApiRequest) => ApiAnswer | undefined, opts: MountOptions = {}) {
  const api = fakeApi((req) => {
    if (req.path === '/api/call-widget/bootstrap') return live.bootstrap ?? { body: callBootstrap({ session: live.session }) };
    if (req.headers['x-cc-session'] !== live.session) return EXPIRED;
    return route(req);
  });
  const m = mountCallWidget({ locale: 'en', now: NOW, liveKit: true, ...opts, fetch: api.fetch, bootstrap: { session: 'old', ...opts.bootstrap } });
  return { m, api, c: m.ctrl as unknown as Engine };
}
const to = (api: ReturnType<typeof fakeApi>, tail: string) => api.requests.filter((r) => r.path.endsWith(tail));

describe('a page open longer than its session', () => {
  it('a call starts: a new session once, and the same request with it', async () => {
    const { api, c } = engine({ session: 'new' }, (req) => {
      if (req.path.endsWith('/calls/request')) return { body: { status: 'queued', call_id: 'c1', session: 'S1', queue_position: 1 } };
      return { body: { call: { state: 'pending' }, position: 1 } };
    });
    c.startCall('voice');
    await settle();
    expect(c.state).toBe('queue_waiting');
    expect(c.callId).toBe('c1');
    expect(to(api, '/calls/request').map((r) => r.headers['x-cc-session'])).toEqual(['old', 'new']);
    expect(to(api, '/calls/request')[1].body).toEqual(to(api, '/calls/request')[0].body);
    expect(to(api, '/bootstrap')).toHaveLength(1);
  });

  it('a callback request too', async () => {
    const { api, c } = engine({ session: 'new' }, () => ({ body: { ok: true, callback_id: 'cb-1' } }));
    c.openCallback();
    Object.assign(c.formData, { phone: '09120000000' });
    c.submitCallback();
    await settle();
    expect(c.callbackId).toBe('cb-1');
    expect(to(api, '/callbacks/request').map((r) => r.headers['x-cc-session'])).toEqual(['old', 'new']);
  });

  it('refused again, or no new session to be had: the widget\'s own sentence, no loop', async () => {
    const again = engine({ session: 'never' , bootstrap: { body: callBootstrap({ session: 'also-old' }) } }, () => undefined);
    again.c.startCall('voice');
    await settle();
    expect(again.c.state).toBe('error');
    expect(again.c.error).toBe(again.c.t('err_failed_start'));
    expect(to(again.api, '/calls/request')).toHaveLength(2);
    expect(to(again.api, '/bootstrap')).toHaveLength(1);

    const off = engine({ session: 'new', bootstrap: { body: { status: 'disabled', reason: 'workspace_disabled' } } }, () => undefined);
    off.c.startCall('voice');
    await settle();
    expect(off.c.state).toBe('error');
    expect(to(off.api, '/calls/request')).toHaveLength(1);
  });

  it('a call in progress keeps its own session: nothing is asked for it', async () => {
    const { api, c } = engine({ session: 'elsewhere' }, () => undefined, {
      bootstrap: { active_call: { call_id: 'c1', state: 'queued', session: 'S1', call_type: 'audio', created_at: new Date(NOW).toISOString(), queue_position: 1 } },
    });
    await settle();
    await vi.advanceTimersByTimeAsync(5_000);
    await settle();
    expect(c.session).toBe('S1');
    expect(to(api, '/bootstrap')).toHaveLength(0);
  });
});

describe('an offline page that waits for an operator', () => {
  it('keeps the session each look brings', async () => {
    const { c } = engine({ session: 'new', bootstrap: { body: callBootstrap({ session: 'new', presence: { any_available: false } }) } }, () => undefined, {
      bootstrap: { presence: { any_available: false } },
    });
    expect(c.state).toBe('offline');
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(c.state).toBe('offline');
    expect(c.session).toBe('new');
  });
});

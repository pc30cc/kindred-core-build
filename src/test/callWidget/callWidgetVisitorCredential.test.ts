/**
 * Who the visitor is on every request of the call widget's engine: in a
 * browser that keeps no cookie of ours the bootstrap answers a visitor
 * credential, and each request that may need to know the visitor carries it
 * (server/services/widget/visitorIdentity.ts). With the cookie there is
 * nothing to send. The loader's side: src/test/widget/callWidgetLoader.test.ts.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callBootstrap, closeCallWidgets, fakeApi, mountCallWidget, settle, type Engine } from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

function engine(bootstrap: Record<string, unknown>) {
  const api = fakeApi((req) => {
    if (req.path.endsWith('/bootstrap')) return { body: callBootstrap({ ...bootstrap, presence: { any_available: false } }) };
    if (req.path.endsWith('/calls/request')) return { body: { status: 'queued', call_id: 'c1', session: 'S1', queue_position: 1 } };
    if (req.path.endsWith('/callbacks/request')) return { body: { ok: true, callback_id: 'cb-1' } };
    return { body: { call: { state: 'pending' }, position: 1 } };
  });
  const m = mountCallWidget({ locale: 'en', now: NOW, liveKit: true, fetch: api.fetch, bootstrap });
  return { api, c: m.ctrl as unknown as Engine, sent: () => api.requests.map((r) => r.headers['x-widget-visitor']) };
}

describe('the engine\'s requests name the visitor', () => {
  it('a call and a callback carry the credential the bootstrap answered', async () => {
    const call = engine({ visitor_credential: 'A', visitor_cookie: false });
    call.c.startCall('voice');
    await settle();
    expect(call.api.log()).toContain('POST /api/call-widget/calls/request');
    expect(new Set(call.sent())).toEqual(new Set(['A']));

    const callback = engine({ visitor_credential: 'A', visitor_cookie: false });
    callback.c.openCallback();
    Object.assign(callback.c.formData, { phone: '09120000000' });
    callback.c.submitCallback();
    await settle();
    expect(callback.api.log()).toContain('POST /api/call-widget/callbacks/request');
    expect(new Set(callback.sent())).toEqual(new Set(['A']));
  });

  it('the look for an available operator is the same visitor\'s', async () => {
    const { api, sent } = engine({ visitor_credential: 'A', visitor_cookie: false, presence: { any_available: false } });
    await vi.advanceTimersByTimeAsync(60_000);
    await settle();
    expect(api.log()).toEqual(['GET /api/call-widget/bootstrap']);
    expect(sent()).toEqual(['A']);
  });

  it('with the cookie, or an API that answers none, no such header', async () => {
    for (const bootstrap of [{ visitor_credential: '', visitor_cookie: true }, {}]) {
      const { api, c, sent } = engine(bootstrap);
      c.startCall('voice');
      await settle();
      expect(api.requests.length).toBeGreaterThan(0);
      expect(sent().every((v) => v === undefined)).toBe(true);
    }
  });
});

/**
 * The realtime router over HTTP:
 *   - what it counts as a realtime failure: its own, never a request that is
 *     not valid or not signed in (the alerts and the failover read the count);
 *   - /connect hands out the transport in use now;
 *   - the Super Admin's save keeps what it was not given, never overwrites a
 *     row it could not read, and refuses Centrifugo without its keys.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-realtime-routes';

const WS = '11111111-1111-4111-8111-111111111111';
const state = vi.hoisted(() => ({
  runtime: {} as Record<string, unknown>,
  readError: null as string | null,
  metrics: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let key = '';
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'is', 'in', 'order', 'limit', 'insert']) q[m] = () => q;
      q.eq = (c: string, v: unknown) => { if (c === 'key') key = String(v); return q; };
      q.maybeSingle = async () => (key === 'default_realtime_provider' && state.readError
        ? { data: null, error: { message: state.readError } }
        : { data: table === 'app_runtime_config' && key in state.runtime ? { value: state.runtime[key] } : null, error: null });
      q.upsert = async (row: { key: string; value: unknown }) => { state.runtime[row.key] = row.value; return { error: null }; };
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
vi.mock('../../../server/services/observability/metrics.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/observability/metrics.js')>()),
  emitMetric: (_c: unknown, m: Record<string, unknown>) => { state.metrics.push(m); },
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requirePlatformAdmin: async () => ({ userId: 'admin', id: 'admin' }),
}));

const { realtimeRouter } = await import('../../../server/routes/realtime.js');
const { createSessionToken } = await import('../../../server/services/widget/security.js');
const { invalidateRealtimeCache } = await import('../../../server/services/realtime/store.js');
const { invalidateControlPlaneCache } = await import('../../../server/services/realtime/controlPlane.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = { corsOrigins: [], supabaseServiceRoleKey: 'k' };
  next();
});
app.use(express.json());
app.use('/api/realtime', realtimeRouter);
const server: Server = app.listen(0);
afterAll(() => { server.close(); });

const realFetch = globalThis.fetch;
async function call(method: string, path: string, body: unknown, headers: Record<string, string> = {}) {
  const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime${path}`, {
    method, headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

const CENTRIFUGO = {
  ws_url: 'wss://rt.test/ws', api_url: 'http://rt.test/api', api_key: 'the-key', token_hmac_secret: 'the-secret',
  nodes: [{ id: 'n1', name: 'n1', enabled: true, api_url: 'http://n1.test/api', ws_url: 'wss://n1.test/ws' }],
};
const stored = () => (state.runtime.default_realtime_provider as { config: { vendor: string; centrifugo?: Record<string, unknown> } }).config;

beforeEach(async () => {
  state.runtime = {
    default_realtime_provider: { provider_name: 'centrifugo', config: { enabled: true, fallback_policy: 'lenient', centrifugo: CENTRIFUGO } },
  };
  state.readError = null;
  state.metrics = [];
  invalidateRealtimeCache();
  invalidateControlPlaneCache();
  await vi.dynamicImportSettled();
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: {} }) })));
});
afterEach(() => vi.unstubAllGlobals());

describe('what counts as a realtime failure', () => {
  it('not a request that is not valid or not signed', async () => {
    for (const path of ['/subscribe', '/operator-subscribe', '/operator-inbox-subscribe', '/operator-visitors-subscribe']) {
      expect((await call('POST', path, {})).status, path).toBe(400);
    }
    expect((await call('POST', '/subscribe', { workspace_id: WS, conversation_id: WS })).status).toBe(401);
    expect(state.metrics.map((m) => m.metric)).not.toContain('realtime.subscribe_failed');
  });
});

describe('/connect', () => {
  const connect = () => call('POST', '/connect', { workspace_id: WS }, { 'X-Widget-Token': createSessionToken(WS, '') });

  it('hands out Centrifugo, and polling while the platform is locked to polling', async () => {
    expect((await connect()).body).toMatchObject({ vendor: 'centrifugo' });
    state.runtime.realtime_control_plane = { realtime_provider_lock: 'polling_builtin' };
    invalidateControlPlaneCache();
    state.metrics = [];
    const locked = await connect();
    expect(locked.status).toBe(200);
    expect(locked.body).toMatchObject({ vendor: 'polling_builtin' });
    expect(locked.body.token).toBeUndefined();
    // Chosen, so no connection "fell back".
    expect(state.metrics.map((m) => m.metric)).not.toContain('realtime.fallback_engaged');
  });
});

describe('the Super Admin\'s save', () => {
  it('to polling and back keeps the keys and the nodes', async () => {
    expect((await call('PUT', '/admin/config', { vendor: 'polling_builtin' })).status).toBe(200);
    expect(stored().vendor).toBe('polling_builtin');
    expect(stored().centrifugo).toMatchObject({ api_key: 'the-key', token_hmac_secret: 'the-secret', nodes: [{ id: 'n1' }] });
    expect((await call('PUT', '/admin/config', { vendor: 'centrifugo', centrifugo: { api_key: '' } })).status).toBe(200);
    expect(stored()).toMatchObject({ vendor: 'centrifugo', centrifugo: { api_key: 'the-key', ws_url: CENTRIFUGO.ws_url } });
  });

  it('never answers with a key', async () => {
    const res = await call('PUT', '/admin/config', { vendor: 'polling_builtin' });
    expect(JSON.stringify(res.body)).not.toMatch(/the-key|the-secret/);
  });

  it('is refused for Centrifugo without its keys', async () => {
    state.runtime = {};
    invalidateRealtimeCache();
    const res = await call('PUT', '/admin/config', { vendor: 'centrifugo', centrifugo: { ws_url: CENTRIFUGO.ws_url, api_url: CENTRIFUGO.api_url } });
    expect(res.status).toBe(400);
    expect(state.runtime).toEqual({});
  });

  it('writes nothing over a row it could not read', async () => {
    state.readError = 'timeout';
    const before = JSON.stringify(state.runtime);
    expect((await call('PUT', '/admin/config', { vendor: 'polling_builtin' })).status).toBe(503);
    expect(JSON.stringify(state.runtime)).toBe(before);
  });
});

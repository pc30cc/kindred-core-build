/**
 * A realtime setting is saved by merging a change into the stored ones. When
 * those cannot be read nothing is written, and the screen is told so: the
 * defaults the connect path falls back to would replace the credentials, the
 * node registry, the provider lock and every threshold.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const db = vi.hoisted(() => ({
  failReads: false,
  rows: new Map<string, unknown>(),
  writes: [] as { table: string; row: Record<string, unknown> }[],
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      let key = '';
      const query = {
        select: () => query,
        order: () => query,
        limit: () => query,
        eq: (_c: string, value: string) => { key = value; return query; },
        maybeSingle: async () => (db.failReads
          ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
          : { data: db.rows.has(key) ? { value: db.rows.get(key) } : null, error: null }),
        insert: async () => ({ data: null, error: null }),
        upsert: async (row: { key: string; value: unknown }) => {
          db.writes.push({ table, row });
          db.rows.set(row.key, row.value);
          return { data: null, error: null };
        },
      };
      return query;
    },
  }),
}));

const { realtimeRouter } = await import('../../../server/routes/realtime.js');
const { realtimeControlRouter } = await import('../../../server/routes/realtimeControl.js');
const { invalidateRealtimeCache, loadRealtimeConfig } = await import('../../../server/services/realtime/index.js');
const { invalidateControlPlaneCache, loadControlPlane } = await import('../../../server/services/realtime/controlPlane.js');

type Handler = (req: unknown, res: unknown, next: () => void) => unknown;
type Layer = { route?: { path: string; methods: Record<string, boolean>; stack: { handle: Handler }[] } };

async function call(router: unknown, method: string, path: string, body: unknown = {}, params: Record<string, string> = {}) {
  const route = (router as { stack: Layer[] }).stack.find((l) => l.route?.path === path && l.route.methods[method])?.route;
  if (!route) throw new Error(`no route ${method} ${path}`);
  const out = { status: 200, body: undefined as Record<string, unknown> | undefined };
  const res = {
    locals: {},
    status(code: number) { out.status = code; return res; },
    json(payload: Record<string, unknown>) { out.body = payload; return res; },
  };
  const req = { body, params, query: {}, headers: {}, socket: {}, app: { locals: {} }, serverConfig: {}, adminUser: { id: 'admin-1' } };
  await route.stack[route.stack.length - 1].handle(req, res, () => {});
  return out;
}

const NODE = { id: 'n1', name: 'n1', ws_url: 'wss://n1.example.com', api_url: 'http://n1:8000/api', enabled: true, accepting_new_connections: true, draining: false, weight: 1 };
const saved = { ws_url: 'wss://rt.example.com', api_url: 'http://centrifugo:8000/api', api_key: 'the-key', token_hmac_secret: 'the-secret', deployment_mode: 'single_memory', nodes: [NODE] };

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  db.failReads = false;
  db.writes = [];
  db.rows = new Map<string, unknown>([
    ['default_realtime_provider', { provider_name: 'centrifugo', config: { vendor: 'centrifugo', enabled: true, fallback_policy: 'strict', centrifugo: saved } }],
    ['realtime_control_plane', { realtime_provider_lock: 'centrifugo', realtime_failover_enabled: true }],
  ]);
  invalidateRealtimeCache();
  invalidateControlPlaneCache();
});
afterEach(() => { vi.restoreAllMocks(); });

const attempts: [string, () => Promise<{ status: number }>][] = [
  ['the provider save', () => call(realtimeRouter, 'put', '/admin/config', { vendor: 'centrifugo', centrifugo: { typing_enabled: true } })],
  ['a new node', () => call(realtimeRouter, 'post', '/admin/nodes', { ws_url: 'wss://n2.example.com', api_url: 'http://n2:8000/api' })],
  ['a node edit', () => call(realtimeRouter, 'put', '/admin/nodes/:id', { weight: 2 }, { id: 'n1' })],
  ['draining a node', () => call(realtimeRouter, 'post', '/admin/nodes/:id/drain', { draining: true }, { id: 'n1' })],
  ['removing a node', () => call(realtimeRouter, 'delete', '/admin/nodes/:id', {}, { id: 'n1' })],
  ['the control settings save', () => call(realtimeControlRouter, 'put', '/', { realtime_failover_cooldown_seconds: 60 })],
];

describe('when the stored realtime settings cannot be read', () => {
  it.each(attempts)('%s writes nothing and answers 503', async (_name, attempt) => {
    db.failReads = true;
    expect((await attempt()).status).toBe(503);
    expect(db.writes).toEqual([]);
  });

  it('the screens are told, instead of shown the defaults', async () => {
    db.failReads = true;
    expect((await call(realtimeRouter, 'get', '/admin/config')).status).toBe(503);
    expect((await call(realtimeControlRouter, 'get', '/')).status).toBe(503);
    expect((await call(realtimeControlRouter, 'get', '/effective')).status).toBe(503);
    expect((await call(realtimeControlRouter, 'get', '/failover')).status).toBe(503);
  });

  it('a test that never reached the provider has no status of its own', async () => {
    db.failReads = true;
    const res = await call(realtimeRouter, 'post', '/admin/test');
    expect(res.status).toBe(503);
    expect(res.body?.status).toBeUndefined();
    expect((await call(realtimeRouter, 'post', '/admin/preflight')).status).toBe(503);
  });

  it('the connect path still gets its defaults', async () => {
    db.failReads = true;
    const config = {} as Parameters<typeof loadRealtimeConfig>[0];
    expect((await loadRealtimeConfig(config)).vendor).toBe('polling_builtin');
    expect((await loadControlPlane(config)).realtime_provider_lock).toBeNull();
  });
});

describe('when they can be read', () => {
  it('a save merges into what is stored, credentials and nodes included', async () => {
    const res = await call(realtimeRouter, 'put', '/admin/config', { vendor: 'centrifugo', centrifugo: { typing_enabled: true } });
    expect(res.status).toBe(200);
    expect((db.writes[0].row.value as { config: { centrifugo: unknown } }).config.centrifugo)
      .toMatchObject({ api_key: 'the-key', token_hmac_secret: 'the-secret', typing_enabled: true, nodes: [{ id: 'n1' }] });
  });

  it('a node edit starts from the stored registry, not from one remembered after a failed read', async () => {
    db.failReads = true;
    await loadRealtimeConfig({} as Parameters<typeof loadRealtimeConfig>[0], true);
    db.failReads = false;
    const res = await call(realtimeRouter, 'post', '/admin/nodes', { id: 'n2', ws_url: 'wss://n2.example.com', api_url: 'http://n2:8000/api' });
    expect((res.body?.nodes as { id: string }[]).map((n) => n.id)).toEqual(['n1', 'n2']);
  });

  it('answers the platform\'s live policy without a workspace', async () => {
    const res = await call(realtimeControlRouter, 'get', '/effective');
    expect(res.status).toBe(200);
    expect(res.body?.policy).toMatchObject({ effective_provider: 'centrifugo', provider_locked: true });
    expect((res.body?.policy as { policy_version: string }).policy_version).not.toBe('safe-default');
  });
});

/**
 * The dashboard's routes for a workspace's connected stores.
 *
 * The list is answered whatever the plan says (a store is disconnected there
 * too) and says of each store what its row alone does not: switched off,
 * what is wrong, an older plugin, how far its catalogue is. "Check
 * connection" is a live call to the merchant's server, so it is
 * tenant-scoped, coalesced and rate-limited, and it answers what it found. A
 * live-queried provider has no catalogue to sync or count.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { PLUGIN_REGISTRY } from '../../../server/plugins/registry.js';
import { createFakeDb, type FakeDb, type Row } from './support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const OTHER_WS = '11111111-1111-1111-1111-111111111111';
const BASE = `/api/workspaces/${WS}/commerce/connections`;

let db: FakeDb;
const handshakes: Array<{ connectionId: string; workspaceId?: string }> = [];
let handshakeDelayMs = 0;
let found: { health: string; error: string | null } | null = null;
const enqueued: string[] = [];
let enqueue: () => { id: string } | null = () => ({ id: 'job-1' });
const permissionUpdates: Array<Record<string, boolean>> = [];
const asked: Array<{ manage?: boolean } | undefined> = [];
/** What the plan's checks answer; a key left out is in the plan. */
let refused: Record<string, string> = {};

const answer = async (_url: string, _key: string, _ws: string, feature: string) =>
  (feature in refused ? { allowed: false, reason: refused[feature] } : { allowed: true });

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async (_req: unknown, _res: unknown, _ws: string, opts?: { manage?: boolean }) => {
    asked.push(opts);
    return { userId: 'user-1', isAdmin: true };
  },
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({ checkModuleAccess: answer, checkEntitlementFromDB: answer }));
// The platform's edition comes from a cached settings read (platformRegion.ts),
// not from a per-request query; the tests count the commerce queries only.
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => 'iran' }));
vi.mock('../../../server/services/commerce/lifecycle.js', () => ({
  disconnectConnection: async () => {},
  updateConnectionPermissions: async (_c: unknown, _ws: string, _id: string, _u: string, patch: Record<string, boolean>) => { permissionUpdates.push(patch); },
}));
vi.mock('../../../server/services/commerce/sync.js', () => ({
  enqueueSyncJob: async (_c: unknown, _ws: string, id: string) => { enqueued.push(id); return enqueue(); },
}));
vi.mock('../../../server/services/commerce/pairing.js', () => ({
  runCapabilityHandshake: async (_c: unknown, connectionId: string, opts: { workspaceId?: string } = {}) => {
    handshakes.push({ connectionId, workspaceId: opts.workspaceId });
    await new Promise((r) => setTimeout(r, handshakeDelayMs));
    return found;
  },
}));

const { commerceConnectionsRouter } = await import('../../../server/routes/commerce/connections.js');

function app() {
  const a = express();
  a.use(express.json());
  a.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = {}; next(); });
  a.use('/api/workspaces', commerceConnectionsRouter);
  return a;
}

function conn(id: string, provider: string, extra: Row = {}): Row {
  return {
    id, workspace_id: WS, installation_id: `inst-${id}`, provider_type: provider, store_id: `https://${id}.example.com`, approved_origin: `https://${id}.example.com`,
    health: 'offline', revoked_at: null, created_at: '2026-09-01T00:00:00Z', permissions: {}, capabilities: [], connector_version: null, last_sync_at: null, ...extra,
  };
}

const switchOff = (id: string) => {
  db.tables.workspace_plugin_installations.find((row) => row.id === `inst-${id}`)!.status = 'disabled';
};

beforeEach(() => {
  handshakes.length = 0;
  enqueued.length = 0;
  permissionUpdates.length = 0;
  asked.length = 0;
  handshakeDelayMs = 0;
  found = { health: 'connected', error: null };
  enqueue = () => ({ id: 'job-1' });
  refused = {};
  const connections = [
    conn('whmcs-a', 'whmcs'), conn('whmcs-b', 'whmcs'), conn('whmcs-c', 'whmcs'), conn('whmcs-d', 'whmcs', { platform_version: '8.13.1' }),
    conn('woo-a', 'woocommerce'), conn('woo-b', 'woocommerce'), conn('woo-gone', 'woocommerce', { revoked_at: '2026-09-02T00:00:00Z' }),
    conn('open-a', 'opencart', { last_health_check_at: null }),
    conn('foreign', 'whmcs', { workspace_id: OTHER_WS }),
  ];
  db = createFakeDb({
    commerce_connections: connections,
    workspace_plugin_installations: connections.map((c) => ({ id: c.installation_id, status: 'installed' })),
  });
});

describe('POST …/test (Check connection)', () => {
  it('reports what the check observed, with the time it was observed', async () => {
    const res = await request(app()).post(`${BASE}/whmcs-a/test`);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, health: 'connected' });
    expect(Date.parse(res.body.checkedAt)).toBeGreaterThan(Date.now() - 5000);
    expect(handshakes).toEqual([{ connectionId: 'whmcs-a', workspaceId: WS }]);
  });

  it('a store that did not answer as it should is a failure with its reason, in a status Cloudflare passes on', async () => {
    found = { health: 'authentication_error', error: 'commerce_permission_denied' };
    const res = await request(app()).post(`${BASE}/whmcs-a/test`);
    expect(res.status).toBe(424);
    expect(res.body).toMatchObject({ error: 'commerce_permission_denied', health: 'authentication_error' });
    expect(res.body).not.toHaveProperty('ok');
    expect(Date.parse(res.body.checkedAt)).toBeGreaterThan(Date.now() - 5000);
  });

  it('another workspace’s connection id is not one of ours, and its server is never contacted', async () => {
    const res = await request(app()).post(`${BASE}/foreign/test`);
    expect([res.status, res.body]).toEqual([409, { error: 'not_connected' }]);
    expect(handshakes).toEqual([]);
  });

  it('neither a disconnected store nor one switched off is contacted', async () => {
    const gone = await request(app()).post(`${BASE}/woo-gone/test`);
    expect([gone.status, gone.body]).toEqual([409, { error: 'not_connected' }]);
    switchOff('woo-b');
    const off = await request(app()).post(`${BASE}/woo-b/test`);
    expect([off.status, off.body]).toEqual([409, { error: 'plugin_paused' }]);
    expect(handshakes).toEqual([]);
  });

  it('a store disconnected while it was asked is said to be so', async () => {
    found = null;
    const res = await request(app()).post(`${BASE}/whmcs-a/test`);
    expect([res.status, res.body]).toEqual([409, { error: 'not_connected' }]);
  });

  it('five clicks while a check is running share that one check', async () => {
    handshakeDelayMs = 50;
    const a = app();
    const results = await Promise.all(Array.from({ length: 5 }, () => request(a).post(`${BASE}/whmcs-b/test`)));
    expect(results.every((r) => r.status === 200)).toBe(true);
    expect(handshakes).toHaveLength(1);
  });

  it('more than six checks a minute are refused before reaching the merchant', async () => {
    const a = app();
    const answers: Array<{ status: number; body: unknown }> = [];
    for (let i = 0; i < 8; i++) answers.push(await request(a).post(`${BASE}/whmcs-c/test`));
    expect(answers.slice(0, 6).map((r) => r.status)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(answers.slice(6).map((r) => [r.status, r.body])).toEqual([[429, { error: 'check_rate_limited' }], [429, { error: 'check_rate_limited' }]]);
    expect(handshakes).toHaveLength(6);
  });

  it('a store that is never polled (OpenCart) is checked once a minute, whichever server is asked', async () => {
    db.tables.commerce_connections.find((c) => c.id === 'open-a')!.last_health_check_at = new Date(Date.now() - 20_000).toISOString();
    const res = await request(app()).post(`${BASE}/open-a/test`);
    expect(res.status).toBe(429);
    expect(res.body.error).toBe('check_rate_limited');
    expect(res.body.retryAfterSeconds).toBeGreaterThan(30);
    expect(handshakes).toEqual([]);
  });
});

describe('a new key means pairing again', () => {
  it('the route says so and leaves the store as it is', async () => {
    const res = await request(app()).post(`${BASE}/woo-a/rotate`);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'repair_required' });
    expect(db.ops).toEqual([]);
  });
});

describe('POST …/sync (Sync now)', () => {
  it('is refused for WHMCS and still works for WooCommerce', async () => {
    const whmcs = await request(app()).post(`${BASE}/whmcs-d/sync`);
    expect([whmcs.status, whmcs.body]).toEqual([400, { error: 'sync_not_applicable' }]);
    const woo = await request(app()).post(`${BASE}/woo-a/sync`);
    expect([woo.status, woo.body]).toEqual([200, { ok: true, jobId: 'job-1' }]);
    expect(enqueued).toEqual(['woo-a']);
    expect(asked.every((opts) => opts?.manage === true)).toBe(true);
  });

  it('says that a sync is running already, and does not take a failure for one', async () => {
    enqueue = () => null;
    const running = await request(app()).post(`${BASE}/woo-a/sync`);
    expect([running.status, running.body]).toEqual([409, { error: 'sync_already_running' }]);
    enqueue = () => { throw new Error('database away'); };
    const failed = await request(app()).post(`${BASE}/woo-a/sync`);
    expect([failed.status, failed.body]).toEqual([500, { error: 'internal_error' }]);
  });

  it('nothing is queued for a store that is switched off', async () => {
    switchOff('woo-a');
    const res = await request(app()).post(`${BASE}/woo-a/sync`);
    expect([res.status, res.body]).toEqual([409, { error: 'plugin_paused' }]);
    expect(enqueued).toEqual([]);
  });
});

describe('GET …/connections', () => {
  const list = async () => {
    const res = await request(app()).get(BASE);
    expect(res.status).toBe(200);
    return res.body as { entitled: boolean; features: Record<string, boolean>; connections: Row[] };
  };
  const only = (...connections: Row[]) => {
    db.tables.commerce_connections = connections;
    db.tables.workspace_plugin_installations = connections.map((c) => ({ id: c.installation_id, status: 'installed' }));
  };
  const version = (id: string) => PLUGIN_REGISTRY.find((plugin) => plugin.id === id)!.version;

  it('lists the workspace’s connected stores, and nothing of the installation behind them', async () => {
    const { connections } = await list();
    expect(connections.map((c) => c.id).sort()).toEqual(['open-a', 'whmcs-a', 'whmcs-b', 'whmcs-c', 'whmcs-d', 'woo-a', 'woo-b']);
    for (const connection of connections) {
      expect(connection).not.toHaveProperty('installation');
      expect(connection).not.toHaveProperty('installation_id');
      expect(connection).not.toHaveProperty('workspace_id');
    }
  });

  it('a plan without the stores module still sees them, to disconnect them', async () => {
    refused = { commerce: 'plan', commerce_customer_history: 'plan' };
    const body = await list();
    expect(body).toMatchObject({ entitled: false, features: { orders: true, customer_history: false } });
    expect(body.connections).not.toHaveLength(0);
  });

  it('a plan that could not be read is not a refusal', async () => {
    refused = { commerce: 'rpc_error', commerce_orders: 'exception' };
    expect(await list()).toMatchObject({ entitled: true, features: { orders: true, customer_history: true } });
  });

  it('says which store is switched off, what is wrong, and whether its plugin is an older one', async () => {
    only(
      conn('up', 'woocommerce', { health: 'connected', connector_version: version('woocommerce'), last_error_code: 'commerce_timeout', last_error_at: '2026-09-02T00:00:00Z' }),
      conn('old', 'whmcs', { health: 'authentication_error', connector_version: '1.0.0', last_error_code: 'commerce_permission_denied' }),
      conn('new', 'opencart', { health: 'reconnecting' }),
    );
    switchOff('old');
    const byId = Object.fromEntries((await list()).connections.map((c) => [c.id, c]));
    // A store that works again has no error, whatever its row still carries.
    expect(byId.up).toMatchObject({ paused: false, problem: null, latest_version: version('woocommerce'), outdated: false, last_error_code: null, last_error_at: null });
    expect(byId.old).toMatchObject({ paused: true, problem: 'store_authentication_error', latest_version: version('whmcs'), outdated: true, last_error_code: 'commerce_permission_denied' });
    expect(byId.new).toMatchObject({ paused: false, problem: null, latest_version: version('opencart'), outdated: false });
  });

  // Nobody else asks it: it is not polled, and no question gets as far as a store whose capabilities are not known.
  it('a store that has not answered to its key yet is asked again, at most once a minute', async () => {
    const minutesAgo = (m: number) => new Date(Date.now() - m * 60_000).toISOString();
    only(
      conn('cut-off', 'opencart', { health: 'reconnecting', rotated_at: minutesAgo(2) }),
      conn('first-time', 'whmcs', { health: 'reconnecting', created_at: minutesAgo(2) }),
      conn('was-down', 'whmcs', { health: 'offline', rotated_at: minutesAgo(60), last_error_at: minutesAgo(59) }),
      conn('refused', 'opencart', { health: 'authentication_error', rotated_at: minutesAgo(60), last_error_at: minutesAgo(2) }),
      conn('under-way', 'opencart', { health: 'reconnecting', rotated_at: minutesAgo(0.5) }),
      conn('just-asked', 'opencart', { health: 'offline', rotated_at: minutesAgo(60), last_error_at: minutesAgo(0.5) }),
      conn('off', 'opencart', { health: 'offline', rotated_at: minutesAgo(60), last_error_at: minutesAgo(59) }),
      conn('works', 'opencart', { health: 'connected', rotated_at: minutesAgo(60), last_success_at: minutesAgo(59) }),
      // The next question finds out whether it is back.
      conn('has-worked', 'opencart', { health: 'offline', rotated_at: minutesAgo(60), last_success_at: minutesAgo(59), last_error_at: minutesAgo(30) }),
    );
    switchOff('off');
    await list();
    expect(handshakes.map((h) => h.connectionId).sort()).toEqual(['cut-off', 'first-time', 'refused', 'was-down']);
    expect(handshakes.every((h) => h.workspaceId === WS)).toBe(true);
  });

  it('counts products and names the last sync only where there is an index', async () => {
    only(conn('shop', 'woocommerce', { last_sync_at: '2026-09-05T00:00:00Z' }), conn('live', 'opencart'), conn('billing', 'whmcs'));
    db.tables.commerce_products = [
      { id: 'p1', workspace_id: WS, connection_id: 'shop' }, { id: 'p2', workspace_id: WS, connection_id: 'shop' },
      { id: 'p3', workspace_id: OTHER_WS, connection_id: 'elsewhere' },
    ];
    const byId = Object.fromEntries((await list()).connections.map((c) => [c.id, c]));
    expect(byId.shop).toMatchObject({ product_count: 2, sync: null });
    expect(byId.live).toMatchObject({ product_count: null, sync: null });
    expect(byId.billing).toMatchObject({ product_count: null, sync: null });
  });

  it.each([
    ['queued', { status: 'queued' }, { status: 'queued', error: null, at: '2026-09-04T00:00:00Z' }],
    ['running', { status: 'running', leased_by: 'worker-1' }, { status: 'running', error: null, at: '2026-09-04T00:00:00Z' }],
    // Nobody holds it: it failed and waits for its next try.
    ['waiting to be tried again', { status: 'running', leased_by: null, last_error_code: 'commerce_timeout', last_error_at: '2026-09-04T01:00:00Z' }, { status: 'queued', error: 'commerce_timeout', at: '2026-09-04T01:00:00Z' }],
    ['finished', { status: 'succeeded' }, { status: 'completed', error: null, at: '2026-09-05T00:00:00Z' }],
    ['given up', { status: 'dead_letter', last_error_code: 'commerce_permission_denied', last_error_at: '2026-09-04T02:00:00Z' }, { status: 'failed', error: 'commerce_permission_denied', at: '2026-09-04T02:00:00Z' }],
  ])('a sync that is %s', async (_name, job, sync) => {
    only(conn('shop', 'woocommerce', { last_sync_at: '2026-09-05T00:00:00Z' }));
    const row = { workspace_id: WS, connection_id: 'shop', leased_by: null, last_error_code: null, last_error_at: null, updated_at: '2026-09-04T00:00:00Z' };
    db.tables.commerce_sync_jobs = [
      { id: 'j1', ...row, status: 'dead_letter', last_error_code: 'commerce_invalid_response', created_at: '2026-09-03T00:00:00Z' },
      { id: 'j2', ...row, ...job, created_at: '2026-09-04T00:00:00Z' },
    ];
    expect((await list()).connections[0].sync).toEqual(sync);
  });
});

describe('what the owner may set', () => {
  it('the WHMCS permission keys are accepted, unknown keys are not', async () => {
    const ok = await request(app()).patch(`${BASE}/whmcs-d/permissions`).send({ services: true, invoices: true, tickets: false });
    expect(ok.status).toBe(200);
    expect(permissionUpdates).toEqual([{ services: true, invoices: true, tickets: false }]);
    const bad = await request(app()).patch(`${BASE}/whmcs-d/permissions`).send({ services: true, reboot: true });
    expect(bad.status).toBe(400);
  });

  it('a store’s key cannot be replaced from here: nothing on its side would take the new one', async () => {
    expect((await request(app()).post(`${BASE}/woo-a/rotate`)).status).toBe(409);
    expect(db.ops.filter((op) => op.verb !== 'select')).toEqual([]);
  });
});

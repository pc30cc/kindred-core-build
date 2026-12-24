/**
 * Plugin-triggered connection actions — signature authentication.
 *
 * These routes exist so a store can act on its OWN connection without a
 * logged-in member's session, which a server-to-server call from WordPress
 * cannot present. The invariants under test:
 *
 *   1. An unsigned or badly signed request is refused — possession of the
 *      installation secret is the whole credential, so a forgeable one would
 *      let anyone queue syncs against any store.
 *   2. The connection is resolved FROM the installation, never from anything
 *      the caller supplies, so a store cannot name another store's connection.
 *   3. A revoked connection is refused even with a valid signature.
 *   4. A signature that could not be checked is not a refused one: a shop
 *      gives an event up for good at a 401 and says that its key is refused.
 *
 * Same fake-client + real-router harness as commerceTenantIsolation.test.ts.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import crypto from 'node:crypto';
import { COMMERCE_PROTOCOL_VERSION } from '../../../shared/commerce/types.js';

type Row = Record<string, unknown>;
const db: Record<string, Row[]> = {};

function fakeClient() {
  return {
    from(table: string) {
      const rows: Row[] = db[table] || (db[table] = []);
      const filters: Array<(r: Row) => boolean> = [];
      let projection: string[] | null = null;
      // An embed (`installation:table(columns)`) is asked for by its first name.
      const project = (r: Row) => (projection ? Object.fromEntries(projection.map((c) => [c.split(':')[0], r[c.split(':')[0]]])) : r);
      // A chainable stand-in for the Supabase query builder: every method returns it.
      const builder: Record<string, unknown> = {
        select(cols?: string) {
          if (cols && cols !== '*') projection = cols.split(',').map((c) => c.trim());
          return builder;
        },
        eq(col: string, val: unknown) { filters.push((r: Row) => r[col] === val); return builder; },
        in: () => builder,
        update: () => builder,
        delete: () => builder,
        insert: async () => ({ data: null, error: nonceError }),
        order: () => builder,
        limit: () => builder,
        maybeSingle: async () => {
          const m = rows.filter((r) => filters.every((f) => f(r)));
          return { data: m[0] ? project(m[0]) : null, error: null };
        },
        single: async () => {
          const m = rows.filter((r) => filters.every((f) => f(r)));
          return { data: m[0] ? project(m[0]) : null, error: null };
        },
        then<T>(resolve: (value: { data: Row[]; error: null; count: number }) => T) {
          const m = rows.filter((r) => filters.every((f) => f(r))).map(project);
          return resolve({ data: m, error: null, count: m.length });
        },
      };
      return builder;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

const SECRET_A = 'secret-for-store-a';
let keyRead: (installationId: string) => string | null;
let nonceError: { code: string; message: string } | null = null;
const handshakes: string[] = [];
let found: { health: string; error: string | null } | null | Error = null;
const syncs: Array<{ workspaceId: string; connectionId: string }> = [];
let queued: () => { id: string } | null = () => ({ id: 'job-1' });
const disconnected: string[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  readInstallationSecret: async (_c: unknown, installationId: string) => keyRead(installationId),
}));
vi.mock('../../../server/services/commerce/pairing.js', () => ({
  runCapabilityHandshake: async (_c: unknown, connectionId: string) => {
    handshakes.push(connectionId);
    if (found instanceof Error) throw found;
    return found;
  },
}));
vi.mock('../../../server/services/commerce/sync.js', () => ({
  enqueueSyncJob: async (_c: unknown, workspaceId: string, connectionId: string) => {
    syncs.push({ workspaceId, connectionId });
    return queued();
  },
}));
vi.mock('../../../server/services/commerce/lifecycle.js', () => ({
  disconnectConnection: async (_c: unknown, _workspaceId: string, connectionId: string) => { disconnected.push(connectionId); },
}));
// The real verifier writes nonces through the service client; the fake above
// returns "no row", which is exactly "nonce unseen".
vi.mock('../../../server/services/commerce/signing.js', async (orig) => {
  const real = await (orig() as Promise<Record<string, unknown>>);
  return { ...real };
});

/** Loaded afresh for every test, and their request budgets with them. */
let actions: express.Router;
let events: express.Router;

const app = express();
app.use((req, _res, next) => {
  (req as express.Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] };
  next();
});
app.use('/api/commerce/connection', (req, res, next) => actions(req, res, next));
app.use('/api/commerce/events', (req, res, next) => events(req, res, next));
const server = http.createServer(app).listen(0);
const port = () => (server.address() as import('node:net').AddressInfo).port;

function sign(secret: string, canonicalPath: string, body = '') {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const sts = [COMMERCE_PROTOCOL_VERSION, 'POST', canonicalPath, 'inst-a', ts, nonce, crypto.createHash('sha256').update(body).digest('hex')].join('\n');
  return {
    'X-WebYar-Installation': 'inst-a',
    'X-WebYar-Timestamp': ts,
    'X-WebYar-Nonce': nonce,
    'X-WebYar-Signature': crypto.createHmac('sha256', secret).update(sts).digest('hex'),
    'X-WebYar-Protocol': COMMERCE_PROTOCOL_VERSION,
    'Content-Type': 'application/json',
  };
}

/** The International (RESPOK) packages' dialect: X-Platform-* and platform-commerce/1. */
function signNeutral(secret: string, canonicalPath: string, protocol = 'platform-commerce/1', installation = 'inst-a') {
  const ts = String(Math.floor(Date.now() / 1000));
  const nonce = crypto.randomBytes(16).toString('hex');
  const sts = [protocol, 'POST', canonicalPath, installation, ts, nonce, crypto.createHash('sha256').update('').digest('hex')].join('\n');
  return {
    'X-Platform-Installation': installation,
    'X-Platform-Timestamp': ts,
    'X-Platform-Nonce': nonce,
    'X-Platform-Signature': crypto.createHmac('sha256', secret).update(sts).digest('hex'),
    'X-Platform-Protocol': protocol,
    'Content-Type': 'application/json',
  };
}

async function post(path: string, headers: Record<string, string>, body?: string) {
  const res = await fetch(`http://127.0.0.1:${port()}${path}`, { method: 'POST', headers, body });
  return { status: res.status, body: await res.json().catch(() => null) };
}

beforeEach(async () => {
  vi.resetModules();
  ({ commercePluginActionsRouter: actions } = await import('../../../server/routes/commerce/pluginActions.js'));
  ({ commerceEventsRouter: events } = await import('../../../server/routes/commerce/events.js'));
  keyRead = (installationId) => (installationId === 'inst-a' ? SECRET_A : null);
  nonceError = null;
  for (const k of Object.keys(db)) delete db[k];
  handshakes.length = 0;
  syncs.length = 0;
  disconnected.length = 0;
  found = { health: 'connected', error: null };
  queued = () => ({ id: 'job-1' });
  db.commerce_connections = [
    { id: 'conn-a', workspace_id: 'ws-a', installation_id: 'inst-a', revoked_at: null },
    { id: 'conn-b', workspace_id: 'ws-b', installation_id: 'inst-b', revoked_at: null },
  ];
});

describe('plugin-triggered connection actions', () => {
  it('runs the handshake for a correctly signed request', async () => {
    const r = await post('/api/commerce/connection/test', sign(SECRET_A, '/api/commerce/connection/test'));
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ok: true });
    expect(handshakes).toEqual(['conn-a']);
  });

  it.each([['offline', 'commerce_timeout'], ['stale_origin', 'store_stale_origin']])(
    'a check that finds the store %s is not a success, and says so',
    async (health, error) => {
      db.commerce_connections[0].provider_type = 'whmcs';
      found = { health, error };
      const r = await post('/api/commerce/connection/test', sign(SECRET_A, '/api/commerce/connection/test'));
      // Not 401, 403 or 404: the plugins read those as a refused credential
      // or an old server. Not 502: Cloudflare replaces its body.
      expect(r).toEqual({ status: 424, body: { error } });
    },
  );

  it.each([null, new Error('database away')])('a check that could not be made is no success either (%s)', async (outcome) => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    found = outcome;
    const r = await post('/api/commerce/connection/test', sign(SECRET_A, '/api/commerce/connection/test'));
    expect(r).toEqual({ status: 500, body: { error: 'handshake_failed' } });
  });

  it('queues a sync scoped to the caller’s own connection', async () => {
    const r = await post('/api/commerce/connection/sync', sign(SECRET_A, '/api/commerce/connection/sync'));
    expect(r.status).toBe(200);
    expect(syncs).toEqual([{ workspaceId: 'ws-a', connectionId: 'conn-a' }]);
  });

  it('refuses a request with no signature headers', async () => {
    const r = await post('/api/commerce/connection/sync', { 'Content-Type': 'application/json' });
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('missing_signature_headers');
    expect(syncs).toHaveLength(0);
  });

  it('refuses a signature made with the wrong secret', async () => {
    const r = await post('/api/commerce/connection/sync', sign('not-the-secret', '/api/commerce/connection/sync'));
    expect(r.status).toBe(401);
    expect(syncs).toHaveLength(0);
  });

  it('refuses a signature bound to a different route', async () => {
    // Signed for /test but sent to /sync — a valid signature must not be
    // replayable onto a different, more expensive action.
    const r = await post('/api/commerce/connection/sync', sign(SECRET_A, '/api/commerce/connection/test'));
    expect(r.status).toBe(401);
    expect(syncs).toHaveLength(0);
  });

  it('refuses an unknown installation', async () => {
    const h = sign(SECRET_A, '/api/commerce/connection/sync');
    h['X-WebYar-Installation'] = 'inst-unknown';
    const r = await post('/api/commerce/connection/sync', h);
    expect(r.status).toBe(401);
    expect(r.body.error).toBe('unknown_installation');
  });

  it('rejects a protocol version it does not speak', async () => {
    const h = sign(SECRET_A, '/api/commerce/connection/sync');
    (h as Record<string, string>)['X-WebYar-Protocol'] = 'webyar-commerce/999';
    const r = await post('/api/commerce/connection/sync', h);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('protocol_mismatch');
  });

  it('refuses a revoked connection even when the signature is valid', async () => {
    db.commerce_connections[0].revoked_at = new Date().toISOString();
    const r = await post('/api/commerce/connection/sync', sign(SECRET_A, '/api/commerce/connection/sync'));
    expect(r.status).toBe(403);
    expect(r.body.error).toBe('commerce_not_connected');
    expect(syncs).toHaveLength(0);
  });

  it('never lets a store reach another store’s connection', async () => {
    // inst-a holds the only secret we can sign with; whatever it asks for,
    // the connection is looked up from the installation, so conn-b is
    // unreachable by construction.
    await post('/api/commerce/connection/sync', sign(SECRET_A, '/api/commerce/connection/sync'));
    expect(syncs.every((s) => s.connectionId === 'conn-a' && s.workspaceId === 'ws-a')).toBe(true);
  });
});

describe('a signature that could not be checked', () => {
  const requests = {
    'an event': () => post('/api/commerce/events', sign(SECRET_A, '/api/commerce/events', '{}'), '{}'),
    'an action': () => post('/api/commerce/connection/sync', sign(SECRET_A, '/api/commerce/connection/sync')),
  };
  beforeEach(() => { vi.spyOn(console, 'error').mockImplementation(() => {}); });

  it.each(Object.entries(requests))('%s: the key cannot be read, and the shop tries again', async (_what, send) => {
    keyRead = () => { throw new Error('plugin secret read failed: database away'); };
    expect(await send()).toEqual({ status: 503, body: { error: 'internal_error' } });
  });

  it.each(Object.entries(requests))('%s: that it is the first of its kind cannot be written, and nothing is done', async (_what, send) => {
    nonceError = { code: '57P01', message: 'database away' };
    expect(await send()).toEqual({ status: 503, body: { error: 'internal_error' } });
    expect(syncs).toEqual([]);
  });

  it.each(Object.entries(requests))('%s: a repeated one is refused', async (_what, send) => {
    nonceError = { code: '23505', message: 'duplicate key' };
    expect(await send()).toEqual({ status: 401, body: { error: 'replay' } });
  });
});

describe('what the store’s own admin page is told', () => {
  const act = (action: string) => post(`/api/commerce/connection/${action}`, sign(SECRET_A, `/api/commerce/connection/${action}`));

  // WHMCS and OpenCart say "connected" for a 200 and "failed" for the rest.
  it.each(['whmcs', 'opencart'])('%s hears that its check failed, and why', async (provider) => {
    db.commerce_connections[0].provider_type = provider;
    expect(await act('test')).toEqual({ status: 200, body: { ok: true } });
    found = { health: 'offline', error: 'commerce_live_unavailable' };
    expect(await act('test')).toEqual({ status: 424, body: { error: 'commerce_live_unavailable' } });
  });

  // WordPress only announces that a test was requested; another status would
  // read as "your request was refused".
  it('WooCommerce has its request accepted either way', async () => {
    db.commerce_connections[0].provider_type = 'woocommerce';
    found = { health: 'offline', error: 'commerce_live_unavailable' };
    expect(await act('test')).toEqual({ status: 200, body: { ok: true } });
  });

  it('a sync that is on its way already is what the store asked for; one that could not be queued is not', async () => {
    queued = () => null;
    expect(await act('sync')).toEqual({ status: 200, body: { ok: true, jobId: null } });
    queued = () => { throw new Error('database away'); };
    expect(await act('sync')).toEqual({ status: 500, body: { error: 'internal_error' } });
  });

  it('a store switched off in Plugins is neither checked nor synced, and can still leave', async () => {
    db.commerce_connections[0].installation = { status: 'disabled' };
    expect(await act('test')).toEqual({ status: 409, body: { error: 'plugin_paused' } });
    expect(await act('sync')).toEqual({ status: 409, body: { error: 'plugin_paused' } });
    expect(handshakes).toEqual([]);
    expect(syncs).toEqual([]);
    expect(await act('disconnect')).toEqual({ status: 200, body: { ok: true } });
    expect(disconnected).toEqual(['conn-a']);
  });
});

describe('plugin-triggered connection actions — both plugin dialects', () => {
  it('accepts the International packages’ X-Platform-* headers and platform-commerce/1', async () => {
    const r = await post('/api/commerce/connection/sync', signNeutral(SECRET_A, '/api/commerce/connection/sync'));
    expect(r.status).toBe(200);
    expect(syncs).toEqual([{ workspaceId: 'ws-a', connectionId: 'conn-a' }]);
  });

  it('refuses neutral headers that carry the other dialect’s protocol', async () => {
    const r = await post('/api/commerce/connection/sync', signNeutral(SECRET_A, '/api/commerce/connection/sync', COMMERCE_PROTOCOL_VERSION, 'inst-x'));
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('protocol_mismatch');
    expect(syncs).toHaveLength(0);
  });

  it('never mixes the two header sets', async () => {
    const legacy = sign(SECRET_A, '/api/commerce/connection/sync');
    const neutral = signNeutral(SECRET_A, '/api/commerce/connection/sync', 'platform-commerce/1', 'inst-y');
    // Legacy protocol header with the neutral signature: read as legacy, so
    // the legacy signature headers are missing.
    const mixed = { 'X-WebYar-Protocol': legacy['X-WebYar-Protocol'], ...Object.fromEntries(Object.entries(neutral).filter(([k]) => k !== 'X-Platform-Protocol')) };
    const r = await post('/api/commerce/connection/sync', mixed);
    expect(r.status).toBe(400);
    expect(r.body.error).toBe('missing_signature_headers');
    expect(syncs).toHaveLength(0);
  });

});

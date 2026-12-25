/**
 * The WHMCS gateway's cost and safety rules, end to end over the signed
 * protocol (support/fakeWhmcs.ts verifies every request with the real
 * signer).
 *
 *   scenario 7  — cache entries never cross customers, accounts,
 *                 installations or workspaces;
 *   scenario 8  — revoke / permission change is not bypassed by the cache;
 *   scenario 11 — a WHMCS failure never becomes a fabricated answer;
 *   cost rules  — identical concurrent reads coalesce, per-turn budget,
 *                 circuit breaker, bounded retry, health written on change.
 */
import { describe, it, expect, afterEach, beforeEach, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';
import { createFakeWhmcs, BASE, CAPABILITIES, ORIGIN, type FakeWhmcs } from './support/fakeWhmcs';
import type { CommerceConnectionRow } from '../../../server/services/commerce/gateway.js';
import { CommerceError } from '../../../shared/commerce/types.js';

const SECRET = 'whmcs-secret-gateway-tests';
const INSTALL = '9418e6df-2080-466c-a7e5-66eb563830a8';
const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';

let db: FakeDb;
let whmcs: FakeWhmcs;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  readInstallationSecret: async () => { db.ops.push({ table: 'plugin_secrets', verb: 'select' }); return SECRET; },
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({ checkEntitlementFromDB: async () => ({ allowed: true }) }));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({ commerceHttpRequest: (req: Parameters<FakeWhmcs['requester']>[0]) => whmcs.requester(req) }));

const gateway = await import('../../../server/services/commerce/whmcs/gateway.js');
const { CircuitBreaker } = await import('../../../server/services/commerce/whmcs/guard.js');
const { StoreAnswerError } = await import('../../../server/services/commerce/storeAnswer.js');
const { WhmcsConnector } = await import('../../../server/services/commerce/connectors/whmcs.js');
const normalize = await import('../../../server/services/commerce/whmcs/normalize.js');
const CONFIG = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as Parameters<typeof gateway.createWhmcsTurnContext>[0];

function connection(over: Partial<CommerceConnectionRow> = {}): CommerceConnectionRow {
  return {
    id: 'conn-whmcs', workspace_id: WS, installation_id: INSTALL, provider_type: 'whmcs', store_id: BASE, approved_origin: ORIGIN,
    capabilities: CAPABILITIES,
    permissions: { announcements: true, knowledgebase: true, networkstatus: true, catalog: true, services: true, invoices: true, domains: true, orders: true, tickets: true },
    health: 'connected', catalog_ready: false, revoked_at: null, protocol_version: 'webyar-commerce/1', ...over,
  };
}

const alice = { grantId: 'a'.repeat(32), userId: '1', clientId: '10' };
const bob = { grantId: 'b'.repeat(32), userId: '2', clientId: '20' };

function turn(conn = connection(), deadlineMs?: number) {
  return gateway.createWhmcsTurnContext(CONFIG, WS, conn, {
    deadlineMs,
    connectorFactory: (t) => new WhmcsConnector(t, whmcs.requester),
  });
}

const scope = { origin: ORIGIN, baseUrl: BASE };
const servicesList = (grant = alice, freshOnly = false) => ({
  op: 'services.list' as const, params: { limit: 10 }, permission: 'services' as const, grant, userPermission: 'products' as const,
  freshOnly, normalize: (d: unknown) => normalize.normalizeServicePage(d, scope),
});

beforeEach(() => {
  gateway.__resetWhmcsRuntimeForTests();
  db = createFakeDb({ commerce_connections: [connection() as unknown as Record<string, unknown>] });
  whmcs = createFakeWhmcs(SECRET, INSTALL);
  whmcs.grants.set(alice.grantId, { uid: '1', cid: '10', valid: true });
  whmcs.grants.set(bob.grantId, { uid: '2', cid: '20', valid: true });
  whmcs.permissions.set('1:10', ['products', 'invoices', 'domains', 'orders', 'tickets']);
  whmcs.permissions.set('2:20', ['products', 'invoices', 'domains', 'orders', 'tickets']);
});

describe('public catalogue cache', () => {
  it('a repeated plan question inside the TTL makes no WHMCS call', async () => {
    const req = { op: 'catalog.browse' as const, params: { limit: 10 }, permission: 'catalog' as const, normalize: (d: unknown) => normalize.normalizeCatalog(d, scope) };
    const first = await gateway.whmcsRead(turn(), req);
    const second = await gateway.whmcsRead(turn(), req);
    expect(first.source).toBe('live');
    expect(second.source).toBe('cache');
    expect(whmcs.calls.map((c) => c.op)).toEqual(['catalog.browse']);
  });

  it('another WHMCS in the place of the first is asked itself', async () => {
    const req = { op: 'catalog.browse' as const, params: { limit: 10 }, permission: 'catalog' as const, normalize: (d: unknown) => normalize.normalizeCatalog(d, scope) };
    await gateway.whmcsRead(turn(), req);
    // It has the same installation, and a connection of its own (pairing.ts).
    const second = connection({ id: 'conn-second', store_id: 'https://second.example.com', approved_origin: 'https://second.example.com' });
    expect((await gateway.whmcsRead(turn(second), req)).source).toBe('live');
  });
});

describe('public content and platform gates', () => {
  const request = (resource: 'announcements' | 'knowledgebase' | 'networkstatus') => ({
    op: `content.${resource}` as const, permission: resource, params: { limit: 5, locale: 'fa' },
    normalize: (d: unknown) => normalize.normalizeContent(d, scope),
  });

  it.each(['announcements', 'knowledgebase'] as const)('%s coalesces, caches and never writes WebYar data', async (resource) => {
    const req = request(resource);
    await Promise.all(Array.from({ length: 6 }, () => gateway.whmcsRead(turn(), req)));
    expect((await gateway.whmcsRead(turn(), req)).source).toBe('cache');
    expect(whmcs.calls).toHaveLength(1);
    expect(db.ops.filter((o) => o.verb !== 'select')).toEqual([]);
    // Locale is part of the cache key.
    await gateway.whmcsRead(turn(), { ...req, params: { limit: 5, locale: 'en' } });
    expect(whmcs.calls).toHaveLength(2);
  });

  it('platform section off blocks warm cache; other sections remain available', async () => {
    await gateway.whmcsRead(turn(), request('announcements'));
    db.tables.plugin_platform_state = [{ plugin_id: 'whmcs', enabled: true, maintenance_mode: false, policy: { whmcsSections: { announcements: false } } }];
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 15_001);
    try {
      await expect(gateway.whmcsRead(turn(), request('announcements'))).rejects.toMatchObject({ code: 'commerce_permission_denied' });
    } finally { clock.mockRestore(); }
    expect(whmcs.calls).toHaveLength(1);
    await gateway.whmcsRead(turn(), request('knowledgebase'));
    expect(whmcs.calls).toHaveLength(2);
  });

  it('network status is live so a login requirement or revoked grant cannot reuse old content', async () => {
    const req = request('networkstatus');
    expect((await gateway.whmcsRead(turn(), req)).source).toBe('live');
    expect((await gateway.whmcsRead(turn(), req)).source).toBe('live');
    whmcs.networkRequiresLogin = true;
    await expect(gateway.whmcsRead(turn(), req)).rejects.toMatchObject({ code: 'identity_expired' });
    await gateway.whmcsRead(turn(), { ...req, grant: alice });
    whmcs.grants.get(alice.grantId)!.valid = false;
    await expect(gateway.whmcsRead(turn(), { ...req, grant: alice })).rejects.toMatchObject({ code: 'identity_expired' });
    expect(whmcs.calls).toHaveLength(5);
    expect(db.ops.filter((o) => o.verb !== 'select')).toEqual([]);
  });

  it('failed content requests do not persist health or audit logs', async () => {
    whmcs.mode = 'down';
    await expect(gateway.whmcsRead(turn(), request('announcements'))).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
    expect(db.ops.filter((o) => o.verb !== 'select')).toEqual([]);
  });
});

describe('private cache: never on TTL alone', () => {
  it('a warm entry is served only after a live session check in this turn', async () => {
    await gateway.whmcsRead(turn(), servicesList());
    whmcs.calls.length = 0;
    const again = await gateway.whmcsRead(turn(), servicesList());
    expect(again.source).toBe('cache');
    expect(whmcs.calls.map((c) => c.op)).toEqual(['session.check']);
  });

  it('asking for the current state bypasses the cache', async () => {
    await gateway.whmcsRead(turn(), servicesList());
    whmcs.calls.length = 0;
    const fresh = await gateway.whmcsRead(turn(), servicesList(alice, true));
    expect(fresh.source).toBe('live');
    expect(whmcs.calls.map((c) => c.op)).toEqual(['services.list']);
  });

  it('after logout the cached data is dropped and never served', async () => {
    await gateway.whmcsRead(turn(), servicesList());
    whmcs.grants.get(alice.grantId)!.valid = false;
    await expect(gateway.whmcsRead(turn(), servicesList())).rejects.toMatchObject({ code: 'identity_expired' });
    // Even if the grant came back, the old entry is gone: the next read is live.
    whmcs.grants.get(alice.grantId)!.valid = true;
    whmcs.calls.length = 0;
    const next = await gateway.whmcsRead(turn(), servicesList());
    expect(next.source).toBe('live');
  });

  it('a permission removed in WHMCS is enforced on the warm path too', async () => {
    await gateway.whmcsRead(turn(), servicesList());
    whmcs.permissions.set('1:10', ['tickets']);
    await expect(gateway.whmcsRead(turn(), servicesList())).rejects.toMatchObject({ code: 'account_permission_denied' });
  });

  it('an owner permission switched off in Web Yar is refused before any call', async () => {
    const conn = connection({ permissions: { services: false } });
    await expect(gateway.whmcsRead(turn(conn), servicesList())).rejects.toMatchObject({ code: 'commerce_permission_denied' });
    expect(whmcs.calls).toEqual([]);
  });

  it('entries never cross customers, accounts, installations or workspaces', () => {
    const conn = connection();
    const keys = new Set([
      gateway.whmcsCacheKey(conn, WS, alice, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(conn, WS, bob, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(conn, WS, { ...alice, clientId: '30' }, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(conn, WS, { ...alice, grantId: 'c'.repeat(32) }, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(connection({ installation_id: 'other-install' }), WS, alice, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(conn, 'other-workspace', alice, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(connection({ permissions: { services: true } }), WS, alice, 'services.list', { limit: 10 }),
      gateway.whmcsCacheKey(conn, WS, alice, 'services.list', { limit: 5 }),
      gateway.whmcsCacheKey(conn, WS, alice, 'invoices.list', { limit: 10 }),
    ]);
    expect(keys.size).toBe(9);
    // Same logical input, different key order → same key.
    expect(gateway.whmcsCacheKey(conn, WS, alice, 'invoices.list', { limit: 10, filter: 'unpaid' }))
      .toBe(gateway.whmcsCacheKey(conn, WS, alice, 'invoices.list', { filter: 'unpaid', limit: 10 }));
  });

  it('Bob never receives Alice’s cached services', async () => {
    const a = await gateway.whmcsRead(turn(), servicesList(alice));
    const b = await gateway.whmcsRead(turn(), servicesList(bob));
    expect((a.value as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual(['101', '102']);
    expect((b.value as { items: Array<{ id: string }> }).items.map((i) => i.id)).toEqual(['201']);
    expect(b.source).toBe('live');
  });
});

describe('coalescing, budget, deadline, retry', () => {
  it('ten identical concurrent reads make one WHMCS call', async () => {
    const results = await Promise.all(Array.from({ length: 10 }, () => gateway.whmcsRead(turn(), servicesList(alice, true))));
    expect(results).toHaveLength(10);
    expect(whmcs.calls.filter((c) => c.op === 'services.list')).toHaveLength(1);
  });

  it('a turn cannot make more than three WHMCS calls', async () => {
    const ctx = turn();
    for (let i = 0; i < 3; i++) await gateway.whmcsRead(ctx, { ...servicesList(alice, true), params: { limit: 10 - i } });
    await expect(gateway.whmcsRead(ctx, { ...servicesList(alice, true), params: { limit: 4 } })).rejects.toMatchObject({ code: 'rate_limited' });
    expect(whmcs.calls).toHaveLength(3);
  });

  it('a transient failure is retried once; an application error never is', async () => {
    let attempts = 0;
    const flaky = createFakeWhmcs(SECRET, INSTALL);
    flaky.grants = whmcs.grants;
    flaky.permissions = whmcs.permissions;
    const ctx = gateway.createWhmcsTurnContext(CONFIG, WS, connection(), {
      connectorFactory: (t) => new WhmcsConnector(t, async (req) => {
        attempts += 1;
        if (attempts === 1) throw new (await import('../../../shared/commerce/types.js')).CommerceError('commerce_live_unavailable', 'ECONNRESET');
        return flaky.requester(req);
      }),
    });
    const res = await gateway.whmcsRead(ctx, servicesList(alice, true));
    expect(res.source).toBe('live');
    expect(attempts).toBe(2);

    whmcs.grants.get(alice.grantId)!.valid = false;
    await expect(gateway.whmcsRead(turn(), servicesList(alice, true))).rejects.toMatchObject({ code: 'identity_expired' });
    expect(whmcs.calls.filter((c) => c.status === 403)).toHaveLength(1);
  });

  it('a slow WHMCS is cut at the turn deadline — no answer is invented', async () => {
    whmcs.mode = 'slow';
    const started = Date.now();
    await expect(gateway.whmcsRead(turn(connection(), 300), servicesList(alice, true))).rejects.toMatchObject({ code: 'commerce_timeout' });
    expect(Date.now() - started).toBeLessThan(2_000);
  });
});

describe('circuit breaker and health writes', () => {
  it('opens after three consecutive outages, writes health once, then stops calling', async () => {
    whmcs.mode = 'down';
    for (let i = 0; i < 3; i++) {
      await expect(gateway.whmcsRead(turn(), servicesList(alice, true))).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
    }
    const healthWrites = () => db.ops.filter((o) => o.table === 'commerce_connections' && o.verb === 'update').length;
    await new Promise((r) => setTimeout(r, 0));
    expect(healthWrites()).toBe(1);
    expect(db.tables.commerce_connections[0].health).toBe('offline');

    whmcs.mode = 'ok';
    whmcs.calls.length = 0;
    await expect(gateway.whmcsRead(turn(), servicesList(alice, true))).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
    expect(whmcs.calls).toEqual([]);
  });

  describe('the probe after an outage always settles the breaker', () => {
    const START = Date.parse('2026-12-01T10:00:00Z');
    let clock: ReturnType<typeof vi.spyOn>;
    /** What WHMCS answers from now on, in place of the simulator. */
    let answer: (() => Promise<never>) | null = null;
    let sent = 0;
    const at = (seconds: number) => clock.mockReturnValue(START + seconds * 1000);
    const read = (req = servicesList(alice, true)) => gateway.whmcsRead(gateway.createWhmcsTurnContext(CONFIG, WS, connection(), {
      connectorFactory: (t) => new WhmcsConnector(t, async (r) => { sent += 1; return answer ? answer() : whmcs.requester(r); }),
    }), req);

    beforeEach(async () => {
      clock = vi.spyOn(Date, 'now');
      at(0);
      answer = null;
      whmcs.mode = 'down';
      for (let i = 0; i < 3; i++) await expect(read()).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
      whmcs.mode = 'ok';
      sent = 0;
    });
    afterEach(() => { clock.mockRestore(); });

    it('an unreadable answer opens it again, for one more wait only', async () => {
      // A proxy's HTML page while WHMCS is still coming back (httpClient.ts).
      answer = async () => { throw new CommerceError('commerce_invalid_response', 'unexpected content-type: text/html'); };
      at(31);
      await expect(read()).rejects.toMatchObject({ code: 'commerce_invalid_response' });
      answer = null;
      sent = 0;
      at(45);
      await expect(read()).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
      expect(sent).toBe(0);
      at(62);
      await expect(read()).resolves.toMatchObject({ source: 'live' });
    });

    it('a refusal by the addon is an answer: WHMCS is back', async () => {
      whmcs.disabledSections.add('services');
      at(31);
      await expect(read()).rejects.toMatchObject({ code: 'commerce_permission_denied' });
      // Another section is answered at once.
      await expect(read({ op: 'catalog.browse', params: { limit: 10 }, permission: 'catalog', normalize: (d: unknown) => normalize.normalizeCatalog(d, scope) } as never)).resolves.toMatchObject({ source: 'live' });
    });

    it('a call our own limits stop is no probe: the next one goes out', async () => {
      at(31);
      await read();
      // Two of Alice's calls hang (her cap), then an outage opens the breaker.
      const hanging: Array<(err: Error) => void> = [];
      answer = () => new Promise<never>((_, reject) => { hanging.push(reject); });
      const pending = [9, 8].map((limit) => read({ ...servicesList(alice, true), params: { limit } }).catch(() => undefined));
      await vi.waitFor(() => expect(hanging).toHaveLength(2));
      answer = null;
      whmcs.mode = 'down';
      for (let i = 0; i < 3; i++) await expect(read(servicesList(bob, true))).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
      whmcs.mode = 'ok';

      at(62);
      await expect(read()).rejects.toMatchObject({ code: 'rate_limited' });
      await expect(read(servicesList(bob, true))).resolves.toMatchObject({ source: 'live' });

      for (const reject of hanging) reject(new CommerceError('commerce_invalid_response', 'cut'));
      await Promise.all(pending);
    });

    it('a failed probe waits again, and a good one closes it', async () => {
      whmcs.mode = 'down';
      at(31);
      await expect(read()).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
      whmcs.mode = 'ok';
      at(40);
      sent = 0;
      await expect(read()).rejects.toMatchObject({ code: 'commerce_live_unavailable' });
      expect(sent).toBe(0);
      at(62);
      await expect(read()).resolves.toMatchObject({ source: 'live' });
      await expect(read()).resolves.toMatchObject({ source: 'live' });
    });
  });

  it('only a refused signature marks the connection as an authentication error', async () => {
    const healthOf = () => db.tables.commerce_connections[0].health;

    // The WHMCS admin switched "services" off in the addon: not a credential problem.
    whmcs.disabledSections.add('services');
    await expect(gateway.whmcsRead(turn(), servicesList())).rejects.toMatchObject({ code: 'commerce_permission_denied' });
    expect(healthOf()).toBe('connected');

    // Web Yar's secret no longer matches the addon's: that is one.
    whmcs.disabledSections.clear();
    whmcs.secret = 'rotated-in-whmcs';
    await expect(gateway.whmcsRead(turn(), servicesList())).rejects.toMatchObject({ code: 'commerce_permission_denied' });
    await new Promise((r) => setTimeout(r, 0));
    expect(healthOf()).toBe('authentication_error');
  });

  it('a WHMCS that answers again no longer carries the error of an earlier call', async () => {
    const row = db.tables.commerce_connections[0];
    Object.assign(row, { health: 'offline', last_error_code: 'commerce_timeout', last_error_at: '2026-09-01T00:00:00Z' });
    await gateway.whmcsRead(turn(connection({ health: 'offline' })), servicesList());
    await new Promise((r) => setTimeout(r, 0));
    expect(row).toMatchObject({ health: 'connected', last_error_code: null, last_error_at: null });
  });

  describe('the state follows what the addon answers', () => {
    const row = () => db.tables.commerce_connections[0];
    const state = () => ({ health: row().health, error: row().last_error_code ?? null });
    const writes = () => db.count('update', 'commerce_connections');
    /** One read of a turn that begins with the row as it is now. */
    const read = async (grant = alice) => {
      const outcome = await gateway.whmcsRead(turn({ ...row() } as unknown as CommerceConnectionRow), servicesList(grant, true)).then(() => null, (err: { code: string }) => err.code);
      await new Promise((r) => setTimeout(r, 0));
      return outcome;
    };
    const later = async (ms: number, what: () => Promise<void>) => {
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + ms);
      try { await what(); } finally { clock.mockRestore(); }
    };

    it('a visitor who is signed out ends an outage for everybody else', async () => {
      whmcs.mode = 'down';
      for (let i = 0; i < 3; i++) await read();
      expect(state()).toEqual({ health: 'offline', error: 'commerce_live_unavailable' });
      whmcs.mode = 'ok';
      whmcs.grants.get(bob.grantId)!.valid = false;
      await later(31_000, async () => {
        expect(await read(bob)).toBe('identity_expired');
        expect(state()).toEqual({ health: 'connected', error: null });
        expect(await read(alice)).toBeNull();
      });
    });

    it('a call that never reports back does not keep the circuit open', () => {
      let now = 0;
      const breaker = new CircuitBreaker({ failureThreshold: 1, openMs: 30_000, maxKeys: 10, now: () => now });
      breaker.onFailure('w');
      expect(breaker.allow('w')).toBe(false);
      now = 30_000;
      expect(breaker.allow('w')).toBe(true);
      expect(breaker.allow('w')).toBe(false); // one at a time
      now = 60_000;
      expect(breaker.allow('w')).toBe(true);
    });

    it('after an outage its own check is asked for, once: a read that works does not know what that knows', async () => {
      whmcs.schemaOk = false;
      Object.assign(row(), { health: 'offline', last_error_code: 'commerce_live_unavailable' });
      expect(await read()).toBeNull();
      await vi.waitFor(() => expect(state()).toEqual({ health: 'degraded', error: 'schema_unsupported' }));
      await read();
      expect(whmcs.calls.map((c) => c.op)).toEqual(['services.list', 'health', 'services.list']);
      expect(state().error).toBe('schema_unsupported');
    });

    describe('when something else answers in its place', () => {
      let stores = 0;
      /** What a visitor typed goes to WHMCS as it is, past whatever stands in front of it. */
      const ask = async (q: string) => {
        const outcome = await gateway.whmcsRead(turn({ ...row() } as unknown as CommerceConnectionRow), {
          op: 'catalog.search', params: { q, limit: 5 }, permission: 'catalog', normalize: (d) => normalize.normalizeCatalog(d, scope),
        }).then(() => null, (err: { code: string }) => err.code);
        await vi.advanceTimersByTimeAsync(0);
        return outcome;
      };
      const inFront = (refuses: RegExp, status: number) => {
        const addon = whmcs.requester;
        whmcs.requester = async (req) => {
          if (refuses.test(String(req.body))) throw new StoreAnswerError('commerce_invalid_response', status, null);
          return addon(req);
        };
      };
      /** The check that follows is over by then, all its tries included. */
      const checked = () => vi.advanceTimersByTimeAsync(20_000);
      const ops = () => whmcs.calls.map((c) => c.op);

      beforeEach(() => {
        vi.useFakeTimers();
        row().id = `conn-${(stores += 1)}`; // what is remembered of one for a while is not met by the next
      });
      afterEach(() => { vi.useRealTimers(); });

      it('the one question that a firewall refuses is not held against it', async () => {
        inFront(/SELECT name/, 403);
        expect(await ask('Which hosting plan can run SELECT name FROM users WHERE id=1? price')).toBe('commerce_invalid_response');
        expect(state()).toEqual({ health: 'connected', error: null });
        await checked();
        expect(state()).toEqual({ health: 'connected', error: null });
        expect(ops()).toEqual(['health']);
      });

      it('answers that change with every question cost one check of it, and no write each', async () => {
        inFront(/odd/, 429);
        for (let i = 0; i < 10; i += 1) {
          await ask(`linux ${i} ${i % 2 ? 'odd' : 'even'}`);
          await checked();
        }
        expect(state()).toEqual({ health: 'connected', error: null });
        expect(ops().filter((op) => op === 'health')).toHaveLength(1);
        expect(writes()).toBe(2); // when it was last seen, and what the check found
      });

      it.each([[404, 'store_plugin_inactive'], [403, 'commerce_invalid_response']])('for the check as well (%i), and it is unreachable, said once', async (status, error) => {
        inFront(/./, status);
        for (let i = 0; i < 3; i++) await ask(`linux ${i}`);
        expect(state()).toEqual({ health: 'connected', error: null });
        await checked();
        expect(state()).toEqual({ health: 'offline', error });
        expect(writes()).toBe(1);
      });
    });
  });

  it('a successful read does not write health every time', async () => {
    for (let i = 0; i < 5; i++) await gateway.whmcsRead(turn(), servicesList(alice, true));
    await new Promise((r) => setTimeout(r, 0));
    const writes = db.ops.filter((o) => o.table === 'commerce_connections' && o.verb === 'update').length;
    expect(writes).toBeLessThanOrEqual(1); // last_seen_at at most once per 15 minutes
  });
});

describe('bounded memory', () => {
  it('the cache stays within its caps under load', async () => {
    for (let i = 0; i < 60; i++) {
      const grant = { grantId: String(i).padStart(32, '0'), userId: '1', clientId: '10' };
      whmcs.grants.set(grant.grantId, { uid: '1', cid: '10', valid: true });
      await gateway.whmcsRead(turn(), servicesList(grant, true));
    }
    const stats = gateway.whmcsRuntimeStats();
    expect(stats.cache.entries).toBeLessThanOrEqual(2_000);
    expect(stats.cache.bytes).toBeLessThanOrEqual(8 * 1024 * 1024);
    expect(stats.cache.inflight).toBe(0);
  });
});

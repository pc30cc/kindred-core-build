/**
 * What is kept of a store, and when it goes: a disconnect, another store
 * taking the place of the first, the same store coming back, and the switch.
 * The real pairing, lifecycle and clean-up code; only the database, plugin
 * state and secrets are faked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createFakeDb, type FakeDb, type Row } from './support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const OTHER_WS = '11111111-1111-4111-8111-111111111111';
const SHOP = 'https://shop.example.com';
const LATER = '2999-01-01T00:00:00.000Z';

let db: FakeDb;
/** What happened outside the store's own tables, in order. */
let events: string[] = [];
let availability: { ok: true } | { ok: false; reason: string } = { ok: true };
let keyCanGo = true;
let statusCanGo = true;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../shared/net/hostGuard.js', () => ({ checkOutboundUrl: async () => ({ ok: true }) }));
vi.mock('../../../server/services/commerce/audit.js', () => ({ writeCommerceAudit: async () => {} }));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: () => {}, onInvalidate: () => {} }));
vi.mock('../../../server/services/plugins/availability.js', () => ({ resolvePluginAvailability: async () => availability }));
vi.mock('../../../server/services/plugins/state.js', () => ({
  installPlugin: async (_c: unknown, workspaceId: string, pluginId: string, _u: string, key: string) => {
    const id = `inst-${pluginId}-${key}`;
    const rows = (db.tables.workspace_plugin_installations ??= []);
    if (!rows.some((i) => i.id === id)) {
      rows.push({ id, workspace_id: workspaceId });
      // An installation that was deleted took its connection along (ON DELETE CASCADE).
      db.tables.commerce_connections = db.tables.commerce_connections.filter((c) => c.installation_id !== id);
    }
    return { id };
  },
  setInstallationStatus: async (_c: unknown, id: string, status: string) => {
    if (!statusCanGo) throw new Error('plugin status write failed: database away');
    events.push(`${id} ${status}`);
  },
}));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async (_c: unknown, id: string) => { events.push(`${id} key made`); },
  revokeInstallationSecrets: async (_c: unknown, id: string) => {
    if (!keyCanGo) throw new Error('credential revoke failed: database away');
    events.push(`${id} key destroyed`);
  },
  readInstallationSecret: async () => null,
}));

const pairing = await import('../../../server/services/commerce/pairing.js');
const { disconnectConnection, followStoreSwitch } = await import('../../../server/services/commerce/lifecycle.js');
const CONFIG = {} as Parameters<typeof disconnectConnection>[0];

const VERIFIER = 'v'.repeat(64);
const CHALLENGE = createHash('sha256').update(VERIFIER).digest('base64url');
let n = 0;

async function register(origin: string, over: Partial<Parameters<typeof pairing.registerPairingRequest>[1]> = {}): Promise<string> {
  const state = `state-${++n}-0123456789abcdef`;
  await pairing.registerPairingRequest(CONFIG, { state, codeChallenge: CHALLENGE, redirectUri: `${origin}/callback`, storeOrigin: origin, ...over });
  return state;
}

async function connect(origin: string, permissions: Record<string, boolean> = {}, over: Parameters<typeof register>[1] = {}) {
  const state = await register(origin, over);
  const { redirectUrl, replaces } = await pairing.approvePairingRequest(CONFIG, { state, workspaceId: WS, userId: 'user-1', permissions });
  const code = new URL(redirectUrl).searchParams.get('code') as string;
  return { replaces, ...(await pairing.exchangePairingCode(CONFIG, { state, code, codeVerifier: VERIFIER })) };
}

/** Everything the platform keeps about one store, as after a few days of use. */
function seed(connectionId: string, workspaceId: string, installationId: string, origin: string): Record<string, Row[]> {
  const of = { workspace_id: workspaceId, connection_id: connectionId };
  return {
    commerce_connections: [{
      id: connectionId, workspace_id: workspaceId, installation_id: installationId, provider_type: 'woocommerce', store_id: origin, store_name: `Shop of ${workspaceId}`,
      approved_origin: origin, permissions: { products: true, prices: false }, capabilities: [], health: 'connected', catalog_ready: true, revoked_at: null,
    }],
    commerce_products: [{ id: `p-${connectionId}`, ...of }],
    commerce_deleted_entities: [{ id: `d-${connectionId}`, connection_id: connectionId }],
    commerce_sync_cursors: [{ id: `cur-${connectionId}`, connection_id: connectionId, page: 7 }],
    commerce_sync_jobs: [
      { id: `running-${connectionId}`, ...of, status: 'running' },
      { id: `done-${connectionId}`, ...of, status: 'succeeded' },
    ],
    commerce_customer_links: [{ id: `link-${connectionId}`, ...of, expires_at: LATER, private_cutoff_at: null }],
  };
}

const rowsOf = (table: string, connectionId: string) => (db.tables[table] ?? []).filter((r) => r.connection_id === connectionId);
const copyOf = (connectionId: string) => ({
  products: rowsOf('commerce_products', connectionId).length,
  marks: rowsOf('commerce_deleted_entities', connectionId).length,
  cursors: rowsOf('commerce_sync_cursors', connectionId).length,
  waiting: rowsOf('commerce_sync_jobs', connectionId).filter((j) => j.status !== 'succeeded').length,
});
const linked = (connectionId: string) => rowsOf('commerce_customer_links', connectionId).some((l) => l.expires_at === LATER);
const KEPT = { products: 1, marks: 1, cursors: 1, waiting: 1 };
const GONE = { products: 0, marks: 0, cursors: 0, waiting: 0 };

beforeEach(() => {
  events = [];
  availability = { ok: true };
  keyCanGo = true;
  statusCanGo = true;
  const mine = seed('conn-old', WS, 'inst-woocommerce-default', SHOP);
  const foreign = seed('conn-foreign', OTHER_WS, 'inst-foreign', 'https://other.example.com');
  db = createFakeDb({
    ...Object.fromEntries(Object.keys(mine).map((table) => [table, [...mine[table], ...foreign[table]]])),
    workspace_plugin_installations: [{ id: 'inst-woocommerce-default', workspace_id: WS }, { id: 'inst-foreign', workspace_id: OTHER_WS }],
  });
});

describe('disconnecting a store', () => {
  it('takes the copied catalogue, the waiting sync and the sign-ins with it, and nothing of another workspace', async () => {
    await disconnectConnection(CONFIG, WS, 'conn-old', 'user-1');
    expect(db.tables.commerce_connections[0]).toMatchObject({ health: 'disconnected', catalog_ready: false, revoked_at: expect.any(String) });
    expect(copyOf('conn-old')).toEqual(GONE);
    expect(linked('conn-old')).toBe(false);
    // The link's row stays, ended, with everything said until now behind its cutoff.
    expect(rowsOf('commerce_customer_links', 'conn-old')[0].private_cutoff_at).toEqual(expect.any(String));
    expect(events).toEqual(['inst-woocommerce-default key destroyed', 'inst-woocommerce-default uninstalled']);
    expect(copyOf('conn-foreign')).toEqual(KEPT);
    expect(linked('conn-foreign')).toBe(true);
  });

  it.each([
    ['the key could not be destroyed', () => { keyCanGo = false; }, 'credential revoke failed'],
    ['the store could not be taken off the list', () => { db.failing.add('update commerce_connections'); }, 'disconnect failed'],
  ])('%s: it is not said to have worked, and can be asked for again', async (_what, breakIt, message) => {
    breakIt();
    await expect(disconnectConnection(CONFIG, WS, 'conn-old', 'user-1')).rejects.toThrow(message);
    // Still a store the panel lists, with everything it had.
    expect(db.tables.commerce_connections[0]).toMatchObject({ health: 'connected', revoked_at: null });
    expect(copyOf('conn-old')).toEqual(KEPT);
    expect(linked('conn-old')).toBe(true);

    keyCanGo = true;
    db.failing.clear();
    await disconnectConnection(CONFIG, WS, 'conn-old', 'user-1');
    expect(events).toContain('inst-woocommerce-default key destroyed');
    expect(db.tables.commerce_connections[0].health).toBe('disconnected');
    expect(copyOf('conn-old')).toEqual(GONE);
  });

  it('nothing of it stays behind when its status could not be written', async () => {
    statusCanGo = false;
    await expect(disconnectConnection(CONFIG, WS, 'conn-old', 'user-1')).rejects.toThrow('status');
    // The panel lists no store any more to press the button on again.
    expect(db.tables.commerce_connections[0].health).toBe('disconnected');
    expect(copyOf('conn-old')).toEqual(GONE);
    expect(linked('conn-old')).toBe(false);
  });

  it('a copy that could not be deleted does not undo it', async () => {
    db.failing.add('delete commerce_products');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await disconnectConnection(CONFIG, WS, 'conn-old', 'user-1');
    expect(db.tables.commerce_connections[0].health).toBe('disconnected');
    expect(events).toContain('inst-woocommerce-default uninstalled');
    expect(linked('conn-old')).toBe(false);
  });

  it('another workspace’s connection is left alone', async () => {
    await disconnectConnection(CONFIG, WS, 'conn-foreign', 'user-1');
    expect(db.tables.commerce_connections[1].health).toBe('connected');
    expect(copyOf('conn-foreign')).toEqual(KEPT);
  });
});

describe('connecting a store where one is connected', () => {
  it('another store takes its place on a row of its own, so nothing of the first one is read as the second’s', async () => {
    const out = await connect('https://new.example.com', { products: true, coupons: true });
    expect(out.replaces).toEqual({ name: `Shop of ${WS}`, url: SHOP });
    const mine = db.tables.commerce_connections.filter((c) => c.workspace_id === WS);
    // Its products, marks, cursor, jobs and links go with its installation (ON DELETE CASCADE).
    expect(mine).toEqual([expect.objectContaining({ id: out.connectionId, store_id: 'https://new.example.com', permissions: { products: true }, catalog_ready: false })]);
    expect(out.connectionId).not.toBe('conn-old');
    expect(db.tables.commerce_connections.find((c) => c.id === 'conn-foreign')).toMatchObject({ health: 'connected' });
  });

  it('the same store keeps its row, its catalogue and what the owner allowed', async () => {
    const out = await connect(SHOP, { products: true, prices: true, orders: true });
    expect(out).toMatchObject({ connectionId: 'conn-old', replaces: null });
    expect(db.tables.commerce_connections[0]).toMatchObject({ permissions: { products: true, prices: false }, health: 'reconnecting', catalog_ready: false });
    // A job waiting for its next try would keep the first sync from being
    // queued, and that sync reads from the first page.
    expect(copyOf('conn-old')).toEqual({ ...KEPT, waiting: 0, cursors: 0 });
  });

  it('after a disconnect it keeps its row and what the owner allowed, and nothing the disconnect could not delete', async () => {
    db.failing.add('delete commerce_products');
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    await disconnectConnection(CONFIG, WS, 'conn-old', 'user-1');
    expect(copyOf('conn-old').products).toBe(1);
    db.failing.clear();
    const out = await connect(SHOP, { products: true, prices: true });
    expect(out.connectionId).toBe('conn-old');
    expect(db.tables.commerce_connections[0]).toMatchObject({ revoked_at: null, permissions: { products: true, prices: false } });
    expect(copyOf('conn-old')).toEqual(GONE);
  });
});

describe('what the page is told before anyone presses the button', () => {
  it('which store gives way, or that this one is known', async () => {
    const other = await register('https://new.example.com');
    expect(await pairing.describePairingTarget(CONFIG, other, WS)).toEqual({ blocked: null, reconnects: false, replaces: { name: `Shop of ${WS}`, url: SHOP } });
    const same = await register(SHOP);
    expect(await pairing.describePairingTarget(CONFIG, same, WS)).toEqual({ blocked: null, reconnects: true, replaces: null });
    // A disconnected store gives way to nobody: it is gone already.
    await disconnectConnection(CONFIG, WS, 'conn-old', 'user-1');
    expect(await pairing.describePairingTarget(CONFIG, other, WS)).toMatchObject({ replaces: null });
  });

  it('an OpenCart shop connects several stores: none gives way', async () => {
    const store = (id: string, url: string) => ({ provider: 'opencart', externalStoreId: id, storeBaseUrl: url });
    await connect('https://open.example.com', {}, store('0', 'https://open.example.com/'));
    const second = await register('https://open.example.com', store('1', 'https://open.example.com/two/'));
    expect(await pairing.describePairingTarget(CONFIG, second, WS)).toEqual({ blocked: null, reconnects: false, replaces: null });
  });

  it.each(['plan_locked', 'disabled_by_platform'])('%s: said beforehand, and approving is refused with nothing written', async (reason) => {
    availability = { ok: false, reason };
    const state = await register('https://new.example.com');
    expect(await pairing.describePairingTarget(CONFIG, state, WS)).toMatchObject({ blocked: reason });
    await expect(pairing.approvePairingRequest(CONFIG, { state, workspaceId: WS, userId: 'user-1', permissions: {} }))
      .rejects.toMatchObject({ name: 'PairingUnavailableError', code: reason });
    expect(db.tables.commerce_pairing_requests[0].authorized_at ?? null).toBeNull();
  });
});

describe('the switch in Plugins', () => {
  const store = { workspaceId: WS, connectionId: 'conn-old', usesCatalogIndex: true };

  it('off: the sync stops and nobody stays signed in; the catalogue waits', async () => {
    await followStoreSwitch(CONFIG, store, false);
    expect(copyOf('conn-old')).toEqual({ ...KEPT, waiting: 0 });
    expect(linked('conn-old')).toBe(false);
    expect(linked('conn-foreign')).toBe(true);
  });

  it('on: the catalogue is read again from its first page, by a job of its own', async () => {
    await followStoreSwitch(CONFIG, store, true);
    expect(rowsOf('commerce_sync_cursors', 'conn-old')).toEqual([]);
    const waiting = rowsOf('commerce_sync_jobs', 'conn-old').filter((j) => j.status !== 'succeeded');
    expect(waiting).toEqual([expect.objectContaining({ job_type: 'manual_resync' })]);
    expect(waiting[0].id).not.toBe('running-conn-old');
    expect(copyOf('conn-foreign')).toEqual(KEPT);
  });

  it('on, for a store that is read live: nothing to queue', async () => {
    await followStoreSwitch(CONFIG, { ...store, usesCatalogIndex: false }, true);
    expect(copyOf('conn-old').waiting).toBe(0);
  });
});

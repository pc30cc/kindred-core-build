/**
 * One store has one active connection across all workspaces, and pairing
 * proves nothing about who controls the store. A claim therefore counts only
 * once a signed handshake with the store succeeded (`last_success_at`):
 *   - a workspace that paired a shop it does not own is pushed aside by the
 *     shop's real owner, instead of blocking them for good (a 500 on the
 *     unique index);
 *   - a store another workspace has proven is refused clearly, and the
 *     pairing code is not spent;
 *   - the proof goes with the key: connected again, a store has to answer to
 *     the new one;
 *   - what a claim leaves is taken away whole, also when the database fails
 *     half way and the shop has to ask again;
 *   - re-pairing in the same workspace changes nothing about this.
 * Real pairing code; only the database, plugin state and secrets are faked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

const SHOP = 'https://victimshop.example.com';
const ATTACKER_WS = '11111111-1111-4111-8111-111111111111';
const OWNER_WS = '22222222-2222-4222-8222-222222222222';

let db: FakeDb;
/** The installations whose key is on file. */
const keys = new Set<string>();
const statuses = new Map<string, string>();
/** What the database refuses, once. */
let failsOnce: 'key' | 'status' | null = null;
const attempt = (what: 'key' | 'status') => {
  if (failsOnce !== what) return;
  failsOnce = null;
  throw new Error('database away');
};

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../shared/net/hostGuard.js', () => ({ checkOutboundUrl: async () => ({ ok: true }) }));
vi.mock('../../../server/services/commerce/audit.js', () => ({ writeCommerceAudit: async () => {} }));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: () => {}, onInvalidate: () => {} }));
vi.mock('../../../server/services/plugins/availability.js', () => ({ resolvePluginAvailability: async () => ({ ok: true }) }));
vi.mock('../../../server/services/plugins/state.js', () => ({
  installPlugin: async (_c: unknown, workspaceId: string) => {
    statuses.set(`inst-${workspaceId}`, 'installed');
    return { id: `inst-${workspaceId}` };
  },
  setInstallationStatus: async (_c: unknown, id: string, status: string) => {
    attempt('status');
    statuses.set(id, status);
  },
}));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async (_c: unknown, id: string) => { keys.add(id); },
  revokeInstallationSecrets: async (_c: unknown, id: string) => {
    attempt('key');
    keys.delete(id);
  },
  hasInstallationSecret: async (_c: unknown, id: string) => keys.has(id),
}));

const pairing = await import('../../../server/services/commerce/pairing.js');
const { disconnectConnection } = await import('../../../server/services/commerce/lifecycle.js');
const CONFIG = {} as Parameters<typeof pairing.registerPairingRequest>[0];

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = b64url(createHash('sha256').update(VERIFIER).digest());
let n = 0;

async function pair(workspaceId: string) {
  const state = `state-${++n}-0123456789abcdef`;
  await pairing.registerPairingRequest(CONFIG, {
    state, codeChallenge: CHALLENGE, redirectUri: `${SHOP}/wp-admin/admin.php?page=webyar-callback`, storeOrigin: SHOP,
  });
  const { redirectUrl } = await pairing.approvePairingRequest(CONFIG, { state, workspaceId, userId: `user-${workspaceId}`, permissions: {} });
  const code = new URL(redirectUrl).searchParams.get('code') as string;
  return { state, exchange: () => pairing.exchangePairingCode(CONFIG, { state, code, codeVerifier: VERIFIER }) };
}

const active = () => (db.tables.commerce_connections ?? []).filter((c) => !c.revoked_at);
/** What a store leaves in the workspace that has it. */
const use = (workspaceId: string, connectionId: string) => {
  const of = { workspace_id: workspaceId, connection_id: connectionId };
  db.tables.commerce_products = [{ id: 'product-1', ...of }];
  db.tables.commerce_customer_links = [{ id: 'link-1', ...of, expires_at: '2999-01-01T00:00:00Z' }];
};
const expectNothingLeft = () => {
  expect([...keys]).toEqual([`inst-${OWNER_WS}`]);
  expect(statuses.get(`inst-${ATTACKER_WS}`)).toBe('uninstalled');
  expect(db.tables.commerce_products).toEqual([]);
  expect(new Date(String(db.tables.commerce_customer_links[0].expires_at)).getTime()).toBeLessThanOrEqual(Date.now());
};

beforeEach(() => {
  db = createFakeDb({});
  keys.clear();
  statuses.clear();
  failsOnce = null;
});

describe('who holds a store', () => {
  it('a workspace that paired a shop it does not own is pushed aside by the shop\'s owner', async () => {
    await (await pair(ATTACKER_WS)).exchange();
    expect(active()).toHaveLength(1);
    // The attacker's connection never completes a handshake: the shop holds
    // no secret for it.

    const out = await (await pair(OWNER_WS)).exchange();
    expect(out.workspaceId).toBe(OWNER_WS);
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS, store_id: SHOP })]);
    const squat = db.tables.commerce_connections.find((c) => c.workspace_id === ATTACKER_WS)!;
    expect(squat).toMatchObject({ health: 'disconnected', revoked_at: expect.any(String) });
    expect([...keys]).toEqual([`inst-${OWNER_WS}`]);
    expect([...statuses]).toEqual([[`inst-${ATTACKER_WS}`, 'uninstalled'], [`inst-${OWNER_WS}`, 'installed']]);
  });

  it.each(['key', 'status'] as const)('a clean-up that the database cut off (at the %s) is finished when the shop asks again', async (what) => {
    const { connectionId } = await (await pair(ATTACKER_WS)).exchange();
    use(ATTACKER_WS, connectionId);

    const { exchange } = await pair(OWNER_WS);
    failsOnce = what;
    await expect(exchange()).rejects.toThrow('database away');
    expect((await exchange()).workspaceId).toBe(OWNER_WS);
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS })]);
    expectNothingLeft();
  });

  it('one that is over is not made again: the workspace may have added the plugin since', async () => {
    await (await pair(ATTACKER_WS)).exchange();
    await (await pair(OWNER_WS)).exchange();
    statuses.set(`inst-${ATTACKER_WS}`, 'installed');
    await (await pair(OWNER_WS)).exchange();
    expect(statuses.get(`inst-${ATTACKER_WS}`)).toBe('installed');
  });

  it('a store another workspace has proven is refused, and the code is not spent', async () => {
    await (await pair(OWNER_WS)).exchange();
    // The owner's handshake succeeded.
    db.tables.commerce_connections[0].last_success_at = new Date().toISOString();

    const { state, exchange } = await pair(ATTACKER_WS);
    await expect(exchange()).rejects.toMatchObject({ code: 'store_already_connected' });
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS })]);
    expect([...keys]).toEqual([`inst-${OWNER_WS}`]);
    const request = db.tables.commerce_pairing_requests.find((r) => r.state === state)!;
    expect(request.consumed_at ?? null).toBeNull();
  });

  // An agency that once looked after the shop: it approves the shop's address
  // again and exchanges the code itself, so the shop never gets that key.
  it.each([['after it was disconnected', true], ['while it is connected', false]])('a store connected again by hand, %s, does not stand in its owner\'s way', async (_when, disconnectFirst) => {
    const { connectionId } = await (await pair(ATTACKER_WS)).exchange();
    const claim = db.tables.commerce_connections[0];
    claim.last_success_at = new Date().toISOString();
    use(ATTACKER_WS, connectionId);

    if (disconnectFirst) await disconnectConnection(CONFIG, ATTACKER_WS, connectionId, null);
    await (await pair(ATTACKER_WS)).exchange();
    expect(claim).toMatchObject({ id: connectionId, revoked_at: null });

    expect((await (await pair(OWNER_WS)).exchange()).workspaceId).toBe(OWNER_WS);
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS })]);
    // Nothing of the shop stays behind in the workspace that gave way.
    expectNothingLeft();
  });

  it('re-pairing in the same workspace keeps its own connection', async () => {
    await (await pair(OWNER_WS)).exchange();
    db.tables.commerce_connections[0].last_success_at = new Date().toISOString();
    await (await pair(OWNER_WS)).exchange();
    expect(active()).toHaveLength(1);
    expect([...keys]).toEqual([`inst-${OWNER_WS}`]);
    expect(statuses.get(`inst-${OWNER_WS}`)).toBe('installed');
  });
});

/**
 * One store has one active connection across all workspaces, and pairing
 * proves nothing about who controls the store. A claim therefore counts only
 * once a signed handshake with the store succeeded (`last_success_at`):
 *   - a workspace that paired a shop it does not own is pushed aside by the
 *     shop's real owner, instead of blocking them for good (a 500 on the
 *     unique index);
 *   - a store another workspace has proven is refused clearly, and the
 *     pairing code is not spent;
 *   - re-pairing in the same workspace changes nothing about this;
 *   - a proof is of the pairing it was made for: the next pairing, of the same
 *     shop or of another one, starts without it.
 * Real pairing code; only the database, plugin state and secrets are faked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

const SHOP = 'https://victimshop.example.com';
const OTHER_WS = '11111111-1111-4111-8111-111111111111';
const OWNER_WS = '22222222-2222-4222-8222-222222222222';

let db: FakeDb;
const revokedSecrets: string[] = [];
const statuses: Array<[string, string]> = [];
/** The workspace of every installation made so far. */
const made: string[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../shared/net/hostGuard.js', () => ({ checkOutboundUrl: async () => ({ ok: true }) }));
vi.mock('../../../server/services/commerce/audit.js', () => ({ writeCommerceAudit: async () => {} }));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: () => {} }));
vi.mock('../../../server/services/plugins/state.js', () => ({
  // One installation per workspace, and its connection goes with it (ON DELETE CASCADE).
  installPlugin: async (_c: unknown, workspaceId: string) => {
    const rows = (db.tables.workspace_plugin_installations ??= []);
    let row = rows.find((i) => i.workspace_id === workspaceId);
    if (!row) {
      made.push(workspaceId);
      const nth = made.filter((ws) => ws === workspaceId).length;
      row = { id: nth === 1 ? `inst-${workspaceId}` : `inst-${workspaceId}-${nth}`, workspace_id: workspaceId };
      rows.push(row);
      db.tables.commerce_connections = (db.tables.commerce_connections ?? []).filter((c) => rows.some((i) => i.id === c.installation_id));
    }
    return row;
  },
  setInstallationStatus: async (_c: unknown, id: string, status: string) => { statuses.push([id, status]); },
}));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async () => {},
  revokeInstallationSecrets: async (_c: unknown, id: string) => { revokedSecrets.push(id); },
  readInstallationSecret: async () => null,
}));

const pairing = await import('../../../server/services/commerce/pairing.js');
const CONFIG = {} as Parameters<typeof pairing.registerPairingRequest>[0];

const b64url = (buf: Buffer) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const VERIFIER = 'v'.repeat(64);
const CHALLENGE = b64url(createHash('sha256').update(VERIFIER).digest());
let n = 0;

async function pair(workspaceId: string, shop = SHOP) {
  const state = `state-${++n}-0123456789abcdef`;
  await pairing.registerPairingRequest(CONFIG, {
    state, codeChallenge: CHALLENGE, redirectUri: `${shop}/wp-admin/admin.php?page=webyar-callback`, storeOrigin: shop,
  });
  const { redirectUrl } = await pairing.approvePairingRequest(CONFIG, { state, workspaceId, userId: `user-${workspaceId}`, permissions: {} });
  const code = new URL(redirectUrl).searchParams.get('code') as string;
  return { state, exchange: () => pairing.exchangePairingCode(CONFIG, { state, code, codeVerifier: VERIFIER }) };
}

const active = () => (db.tables.commerce_connections ?? []).filter((c) => !c.revoked_at);

beforeEach(() => {
  db = createFakeDb({});
  revokedSecrets.length = 0;
  statuses.length = 0;
  made.length = 0;
});

describe('who holds a store', () => {
  it('a workspace that paired a shop it does not own is pushed aside by the shop\'s owner', async () => {
    await (await pair(OTHER_WS)).exchange();
    expect(active()).toHaveLength(1);
    // Its connection never completes a handshake: the shop holds
    // no secret for it.

    const out = await (await pair(OWNER_WS)).exchange();
    expect(out.workspaceId).toBe(OWNER_WS);
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS, store_id: SHOP })]);
    const squat = db.tables.commerce_connections.find((c) => c.workspace_id === OTHER_WS)!;
    expect(squat.revoked_at).toBeTruthy();
    expect(revokedSecrets).toEqual([`inst-${OTHER_WS}`]);
    expect(statuses).toEqual([[`inst-${OTHER_WS}`, 'uninstalled']]);
  });

  it('a store another workspace has proven is refused, and the code is not spent', async () => {
    await (await pair(OWNER_WS)).exchange();
    // The owner's handshake succeeded.
    db.tables.commerce_connections[0].last_success_at = new Date().toISOString();

    const attempt = await pair(OTHER_WS);
    await expect(attempt.exchange()).rejects.toMatchObject({ code: 'store_already_connected' });
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS })]);
    expect(revokedSecrets).toEqual([]);
    const request = db.tables.commerce_pairing_requests.find((r) => r.state === attempt.state)!;
    expect(request.consumed_at ?? null).toBeNull();
  });

  it('a store paired again starts its catalogue from the first page', async () => {
    await (await pair(OWNER_WS)).exchange();
    const [connection] = active();
    // It was disconnected in the middle of a walk: page 7 was to come next.
    db.tables.commerce_sync_cursors = [
      { connection_id: connection.id, cursor_type: 'products', page: 7, modified_after: null },
      { connection_id: 'another-connection', cursor_type: 'products', page: 3, modified_after: null },
    ];

    await (await pair(OWNER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({ id: connection.id })]);
    expect(db.tables.commerce_sync_cursors).toEqual([expect.objectContaining({ connection_id: 'another-connection' })]);
  });

  it('re-pairing in the same workspace keeps its own connection', async () => {
    await (await pair(OWNER_WS)).exchange();
    const { id } = db.tables.commerce_connections[0];
    db.tables.commerce_connections[0].last_success_at = new Date().toISOString();
    await (await pair(OWNER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({ id, installation_id: `inst-${OWNER_WS}` })]);
    expect(revokedSecrets).toEqual([]);
  });

  it('what a workspace proved about one shop is no claim on the next one it names', async () => {
    await (await pair(OTHER_WS, 'https://own-shop.example.net')).exchange();
    db.tables.commerce_connections[0].last_success_at = new Date().toISOString();
    await (await pair(OTHER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OTHER_WS, store_id: SHOP, last_success_at: null })]);

    await (await pair(OWNER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS, store_id: SHOP })]);
  });

  it('a shop paired again after a disconnect is proven again, not by the former pairing', async () => {
    await (await pair(OTHER_WS)).exchange();
    Object.assign(db.tables.commerce_connections[0], {
      last_success_at: '2026-09-01T00:00:00Z', last_seen_at: '2026-09-01T00:00:00Z',
      last_error_code: 'commerce_timeout', last_error_at: '2026-09-01T00:00:00Z',
      revoked_at: '2026-09-02T00:00:00Z', health: 'disconnected',
    });
    await (await pair(OTHER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({
      health: 'reconnecting', last_success_at: null, last_seen_at: null, last_error_code: null, last_error_at: null,
    })]);

    await (await pair(OWNER_WS)).exchange();
    expect(active()).toEqual([expect.objectContaining({ workspace_id: OWNER_WS, store_id: SHOP })]);
  });

  it('another shop is another installation: the former one ends with its connection', async () => {
    await (await pair(OWNER_WS)).exchange();
    const out = await (await pair(OWNER_WS, 'https://new-shop.example.org')).exchange();
    expect(out.installationId).toBe(`inst-${OWNER_WS}-2`);
    expect(db.tables.commerce_connections).toEqual([
      expect.objectContaining({ id: out.connectionId, store_id: 'https://new-shop.example.org', installation_id: out.installationId }),
    ]);
  });
});

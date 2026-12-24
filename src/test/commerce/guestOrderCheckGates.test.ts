/**
 * The guest order check asks the store about an order only where the assistant
 * may: the plan has the commerce module and its order feature, and the owner
 * allows orders on that connection. Otherwise the store is not called and no
 * code is sent, whatever the contact and the order number are.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const CONN = 'a22e727a-c3e8-4ae9-b548-9cd8ec3f1b2a';
let db: FakeDb;
let planHas: Record<string, boolean>;
const asked: string[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, key: string) => ({ allowed: planHas[key] === true }),
}));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));
vi.mock('../../../server/services/commerce/connectors/registry.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  resolveConnector: () => ({ verifyOrderContactMatch: async () => { asked.push('store'); return { matched: true }; } }),
}));
vi.mock('../../../server/services/verification/service.js', () => ({
  requestVerificationChallenge: async () => { asked.push('code'); return { handle: 'h' }; },
  verifyVerificationChallenge: async () => ({ ok: false }),
}));

const { startGuestOrderVerification } = await import('../../../server/services/commerce/guestVerification.js');
const start = () => startGuestOrderVerification({} as ServerConfig, {
  workspaceId: WS, connectionId: CONN, externalOrderId: '1042', channel: 'email', destination: 'shopper@example.com', idempotencyKey: 'k',
});

beforeEach(() => {
  asked.length = 0;
  planHas = { commerce: true, commerce_orders: true };
  db = createFakeDb({ commerce_connections: [{
    id: CONN, workspace_id: WS, installation_id: 'inst-1', provider_type: 'woocommerce', store_id: 'https://shop.example', approved_origin: 'https://shop.example',
    capabilities: ['orders.read'], permissions: { orders: true }, health: 'connected', protocol_version: 'webyar-commerce/1', revoked_at: null,
  }] });
});

describe('the guest order check', () => {
  it('asks the store and sends a code when the plan and the owner allow orders', async () => {
    await expect(start()).resolves.toEqual({ handle: 'h' });
    expect(asked).toEqual(['store', 'code']);
  });

  it.each([
    ['the owner switched orders off', () => { (db.tables.commerce_connections[0].permissions as Record<string, boolean>).orders = false; }],
    ['the plan has no commerce', () => { planHas.commerce = false; }],
    ['the plan has no order feature', () => { planHas.commerce_orders = false; }],
  ])('asks nobody when %s', async (_name, change) => {
    change();
    await expect(start()).rejects.toMatchObject({ code: 'commerce_permission_denied' });
    expect(asked).toEqual([]);
  });
});

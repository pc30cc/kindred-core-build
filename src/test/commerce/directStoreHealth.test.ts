/**
 * The health a direct store (OpenCart) shows is the last thing seen: when the
 * store answers again, the error of an earlier call goes with it. Both writers
 * of that health: the manual check (the handshake) and the assistant's own
 * calls (withCommerceConnector). And what a check may write: nothing to a
 * connection that ended meanwhile, and no proof from an answer that is not
 * the plugin's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { CommerceError } from '../../../shared/commerce/types.js';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const STORE = 'https://shop.example/';
let db: FakeDb;
let answer: () => Record<string, unknown>;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: () => {}, onInvalidate: () => () => {} }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => 'secret' }));
vi.mock('../../../server/services/commerce/connectors/opencart.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  OpenCartConnector: class { async negotiateCapabilities() { return answer(); } },
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkEntitlementFromDB: async () => ({ allowed: true }), checkModuleAccess: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/commerce/opencartPolicy.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  assertOpenCartPolicy: async () => {},
}));

const { runCapabilityHandshake } = await import('../../../server/services/commerce/pairing.js');
const { withCommerceConnector } = await import('../../../server/services/commerce/gateway.js');
const CONFIG = {} as Parameters<typeof runCapabilityHandshake>[0];

const healthy = () => ({
  protocolVersion: 'webyar-commerce/1', connectorVersion: '99.0.0', platformVersion: '4.1.0.4', capabilities: ['products.read'], storeId: '0', storeUrl: STORE,
});
const row = () => db.tables.commerce_connections[0];

beforeEach(() => {
  answer = healthy;
  db = createFakeDb({ commerce_connections: [{
    id: 'conn-1', workspace_id: WS, installation_id: 'inst-1', provider_type: 'opencart', store_id: STORE,
    approved_origin: 'https://shop.example', external_store_id: '0', capabilities: ['products.read'], permissions: { products: true }, platform_version: '4.1.0.4', protocol_version: 'webyar-commerce/1',
    revoked_at: null, health: 'degraded', last_success_at: null, last_error_code: 'commerce_timeout', last_error_at: '2026-09-01T00:00:00Z',
  }] });
});

describe('the store answers again', () => {
  it('a check that finds it healthy clears the earlier error', async () => {
    expect(await runCapabilityHandshake(CONFIG, 'conn-1', { workspaceId: WS })).toEqual({ health: 'connected', error: null });
    expect(row()).toMatchObject({ health: 'connected', last_error_code: null, last_error_at: null });
    expect(row().last_success_at).toBeTruthy();
  });

  it('so does the assistant\'s next good read', async () => {
    const read = (store: () => Promise<unknown>) =>
      withCommerceConnector(CONFIG, WS, 'conn-1', { capability: 'products.read', toolName: 'test' }, store);
    await read(async () => null);
    await vi.waitFor(() => expect(row()).toMatchObject({ health: 'connected', last_error_code: null, last_error_at: null }));
    // The next failure is told at once, not held back by the one before.
    await expect(read(async () => { throw new CommerceError('commerce_timeout', 'timed out'); })).rejects.toMatchObject({ code: 'commerce_timeout' });
    await vi.waitFor(() => expect(row()).toMatchObject({ health: 'degraded', last_error_code: 'commerce_timeout' }));
  });
});

describe('what a check answers and writes', () => {
  it('a store that cannot be reached is offline, with why', async () => {
    answer = () => { throw new CommerceError('commerce_timeout', 'timed out'); };
    expect(await runCapabilityHandshake(CONFIG, 'conn-1')).toEqual({ health: 'offline', error: 'commerce_timeout' });
    expect(row()).toMatchObject({ health: 'offline', last_error_code: 'commerce_timeout', last_success_at: null });
  });

  it('an answer in another protocol proves nothing about who holds the store', async () => {
    answer = () => ({ ...healthy(), protocolVersion: 'unknown' });
    expect(await runCapabilityHandshake(CONFIG, 'conn-1')).toMatchObject({ health: 'protocol_mismatch' });
    expect(row().last_success_at).toBeNull();
  });

  it('a connection ended while the check ran stays as it was ended', async () => {
    answer = () => {
      Object.assign(row(), { revoked_at: '2026-09-02T00:00:00Z', health: 'disconnected' });
      return healthy();
    };
    await runCapabilityHandshake(CONFIG, 'conn-1');
    expect(row()).toMatchObject({ health: 'disconnected', last_success_at: null });
  });

  it('answers null for a connection of another workspace or one that has ended', async () => {
    expect(await runCapabilityHandshake(CONFIG, 'conn-1', { workspaceId: '11111111-1111-4111-8111-111111111111' })).toBeNull();
    row().revoked_at = '2026-09-02T00:00:00Z';
    expect(await runCapabilityHandshake(CONFIG, 'conn-1')).toBeNull();
  });
});

/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * `commerce_connections.catalog_ready` is the assistant's only guard against
 * answering from an index that has not been filled yet: gateway.ts refuses
 * live reads with `catalog_syncing` while it is false, and the AI runner
 * short-circuits the whole turn.
 *
 * It therefore has exactly one legitimate writer for the `true` value — a
 * sync job that walked the catalogue to completion (sync.ts). The capability
 * handshake reads a field with the SAME NAME off the store's /health, but
 * that one answers a different question ("can this store serve its
 * catalogue?") and the connector plugin hardcodes it to true. Copying it
 * across raised the flag at pairing time, so the guard never fired and the
 * assistant reported an empty catalogue as a complete one.
 *
 * This is the regression guard for that: a handshake may LOWER the flag,
 * never raise it.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

let db: FakeDb;
let handshakeCatalogReady = true;
let handshakeProtocol = 'webyar-commerce/1';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async () => {},
  readInstallationSecret: async () => 'a-secret',
}));
vi.mock('../../../server/services/commerce/audit.js', () => ({ writeCommerceAudit: async () => {} }));
vi.mock('../../../server/services/plugins/state.js', () => ({ installPlugin: async () => {} }));
vi.mock('../../../server/services/commerce/connectors/woocommerce.js', () => ({
  WooCommerceConnector: class {
    async negotiateCapabilities() {
      return {
        protocolVersion: handshakeProtocol,
        connectorVersion: '1.0.0',
        woocommerceVersion: '11.1.1',
        wordpressVersion: '7.1.1',
        hposEnabled: true,
        capabilities: ['products.read'],
        catalogReady: handshakeCatalogReady,
      };
    }
  },
}));

const { runCapabilityHandshake } = await import('../../../server/services/commerce/pairing.js');

const CONFIG = {} as Parameters<typeof runCapabilityHandshake>[0];
const check = async (catalogReady: boolean) => {
  db.tables.commerce_connections[0].catalog_ready = catalogReady;
  await runCapabilityHandshake(CONFIG, 'conn-1');
  return db.tables.commerce_connections[0];
};

beforeEach(() => {
  handshakeCatalogReady = true;
  handshakeProtocol = 'webyar-commerce/1';
  db = createFakeDb({
    commerce_connections: [{ id: 'conn-1', installation_id: 'inst-1', approved_origin: 'https://shop.example.com', workspace_id: 'ws-1', health: 'reconnecting', revoked_at: null }],
  });
});

describe('catalog_ready is only raised by a completed sync', () => {
  it('does not raise the flag when the store reports its catalogue is ready', async () => {
    // The live plugin answers /health with a constant catalog_ready:true, so
    // this is the ordinary case, not an edge case.
    expect(await check(false)).toMatchObject({ health: 'connected', catalog_ready: false });
  });

  it('still lowers the flag when the store reports it cannot serve its catalogue', async () => {
    handshakeCatalogReady = false;
    expect(await check(true)).toMatchObject({ health: 'connected', catalog_ready: false });
  });

  it('records the rest of the handshake either way', async () => {
    expect(await check(true)).toMatchObject({
      connector_version: '1.0.0',
      woocommerce_version: '11.1.1',
      wordpress_version: '7.1.1',
      hpos_enabled: true,
      protocol_version: 'webyar-commerce/1',
      catalog_ready: true,
    });
  });

  it('flags a protocol mismatch without touching readiness', async () => {
    handshakeProtocol = 'webyar-commerce/999';
    expect(await check(true)).toMatchObject({ health: 'protocol_mismatch', catalog_ready: true });
  });
});

/**
 * What "Check connection" finds, for each of the three stores: the health the
 * connection is left with and the code the panel puts into words. The real
 * connectors and handshake; only the shop's HTTP answer is faked.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';
import { CommerceError } from '../../../shared/commerce/types';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';
import { refusalOf } from './support/pluginRefusals';

const PROTOCOL = 'webyar-commerce/1';
const STORE_URL = 'https://shop.example.com/';

let db: FakeDb;
let secret: string | null;
let answer: () => { status: number; json: unknown };

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/cacheBus.js', () => ({ publishCacheInvalidation: () => {}, onInvalidate: () => {} }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async () => {}, revokeInstallationSecrets: async () => {}, readInstallationSecret: async () => secret,
}));
vi.mock('../../../server/services/commerce/httpClient.js', () => ({ commerceHttpRequest: async () => answer() }));

const { firstStoreCheck, runCapabilityHandshake } = await import('../../../server/services/commerce/pairing.js');
const CONFIG = {} as Parameters<typeof runCapabilityHandshake>[0];

type Provider = 'woocommerce' | 'whmcs' | 'opencart';
const PROVIDERS: Provider[] = ['woocommerce', 'whmcs', 'opencart'];

/** A healthy shop's answer, in each package's own shape. */
const HEALTHY: Record<Provider, (over?: Record<string, unknown>) => unknown> = {
  woocommerce: (over) => ({ protocol_version: PROTOCOL, connector_version: '1.2.6', capabilities: ['products.read'], catalog_ready: true, ...over }),
  whmcs: (over) => ({ ok: true, data: { protocol_version: PROTOCOL, connector_version: '1.2.3', capabilities: [], schema_ok: true, ...over } }),
  opencart: (over) => ({ protocol_version: PROTOCOL, connector_version: '1.1.3', platform_version: '4.1.0.4', capabilities: [], store: { id: '0', url: STORE_URL }, ...over }),
};

const row = () => db.tables.commerce_connections[0];
const check = () => runCapabilityHandshake(CONFIG, 'conn-1', { workspaceId: 'ws-1' });

function connected(provider: Provider): void {
  db = createFakeDb({
    commerce_connections: [{
      id: 'conn-1', workspace_id: 'ws-1', installation_id: 'inst-1', provider_type: provider, revoked_at: null, health: 'offline',
      store_id: provider === 'opencart' ? STORE_URL : 'https://shop.example.com', approved_origin: 'https://shop.example.com', external_store_id: '0',
      platform_version: '4.1.0.4', protocol_version: PROTOCOL, last_error_code: 'commerce_timeout', last_error_at: '2026-12-01T00:00:00Z',
    }],
  });
}

beforeEach(() => { secret = 'installation-secret'; });

describe.each(PROVIDERS)('checking a %s store', (provider) => {
  beforeEach(() => connected(provider));

  it('it works: the old error goes with the state it explained', async () => {
    answer = () => ({ status: 200, json: HEALTHY[provider]() });
    expect(await check()).toEqual({ health: 'connected', error: null });
    expect(row()).toMatchObject({ health: 'connected', last_error_code: null, last_error_at: null });
  });

  it('it refuses our key', async () => {
    answer = () => ({ status: 401, json: refusalOf[provider](401, 'bad_signature') });
    const found = await check();
    expect(found!.health).toBe('authentication_error');
    expect(pluginErrorKeyOf(found!.error)).toBe('store_authentication_error');
    expect(row()).toMatchObject({ health: 'authentication_error', last_error_code: found!.error });
  });

  it('it does not answer', async () => {
    answer = () => { throw new CommerceError('commerce_live_unavailable', 'connection refused'); };
    const found = await check();
    expect(found!.health).toBe('offline');
    expect(pluginErrorKeyOf(found!.error)).toBe('store_offline');
  });

  it('it speaks a protocol we do not know', async () => {
    answer = () => ({ status: 200, json: HEALTHY[provider]({ protocol_version: 'someone-else/9' }) });
    const found = await check();
    expect(found!.health).toBe('protocol_mismatch');
    expect(pluginErrorKeyOf(found!.error)).toBe('store_protocol_mismatch');
  });

  it('without a key of ours there is nothing to ask with', async () => {
    secret = null;
    expect((await check())!.health).toBe('authentication_error');
  });

  it('another workspace cannot have it checked', async () => {
    answer = () => { throw new Error('the shop was contacted'); };
    expect(await runCapabilityHandshake(CONFIG, 'conn-1', { workspaceId: 'ws-2' })).toBeNull();
    expect(row().health).toBe('offline');
  });
});

describe.each(PROVIDERS)('a %s store that has just been connected', (provider) => {
  /** The shop's answers in turn; the last one stays. */
  const answers = (...statuses: number[]) => {
    const seen: unknown[] = [];
    answer = () => {
      seen.push(row().health);
      const status = statuses[Math.min(seen.length, statuses.length) - 1];
      return { status, json: status === 200 ? HEALTHY[provider]() : refusalOf[provider](status, 'bad_signature') };
    };
    return seen;
  };
  const first = () => firstStoreCheck(CONFIG, 'conn-1', [0, 0, 0]);

  beforeEach(() => {
    connected(provider);
    Object.assign(row(), { health: 'reconnecting', last_error_code: null, last_error_at: null });
  });

  it('may not have kept its key yet: it is asked again before anything is called wrong', async () => {
    const seen = answers(401, 401, 200);
    await first();
    expect(seen).toEqual(['reconnecting', 'reconnecting', 'reconnecting']);
    expect(row()).toMatchObject({ health: 'connected', last_error_code: null });
  });

  it('is left alone once it has answered', async () => {
    const seen = answers(200);
    await first();
    expect(seen).toHaveLength(1);
  });

  it('that goes on refusing needs attention', async () => {
    answers(401);
    await first();
    expect(row()).toMatchObject({ health: 'authentication_error', last_error_code: 'commerce_permission_denied' });
  });
});

describe('what only one of them can answer', () => {
  it.each(['woocommerce', 'whmcs'] as const)('%s: the site is there, our plugin on it is not', async (provider) => {
    connected(provider);
    answer = () => ({ status: 404, json: { code: 'rest_no_route' } });
    expect(await check()).toEqual({ health: 'offline', error: 'store_plugin_inactive' });
  });

  it('OpenCart: a copy of the shop, or a shop that moved', async () => {
    connected('opencart');
    answer = () => ({ status: 200, json: HEALTHY.opencart({ store: { id: '0', url: 'https://copy.example.com/' } }) });
    expect(await check()).toEqual({ health: 'stale_origin', error: 'store_stale_origin' });
  });

  it('WHMCS: a database our addon cannot read', async () => {
    connected('whmcs');
    answer = () => ({ status: 200, json: HEALTHY.whmcs({ schema_ok: false }) });
    expect(await check()).toEqual({ health: 'degraded', error: 'schema_unsupported' });
  });
});

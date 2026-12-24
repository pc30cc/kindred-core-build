/**
 * What a store's answer does to the state its connection is in: found by a
 * check, or met by the assistant when it reads a store that is never polled
 * (OpenCart). The real gateway, connectors and HTTP client; only `fetch`, the
 * name lookup and the database are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CommerceError, DirectCommerceConnector } from '../../../shared/commerce/types.js';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';
import { refusalOf } from './support/pluginRefusals';

const PROTOCOL = 'webyar-commerce/1';
const MINUTE = 60_000;

let db: FakeDb;
let shop: (request: RequestInit, url: string) => Response;
let asked: number;
/** A connection of its own for every case: what is remembered of one for a while is not met by the next. */
let id: string;
let stores = 0;
let resolves: { ok: true } | { ok: false; reason: string };
let published: string[];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/cacheBus.js', () => ({
  publishCacheInvalidation: (scopes: string[]) => { published.push(...scopes); },
  onInvalidate: () => {},
  onCacheInvalidation: () => () => {},
}));
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  storeInstallationSecret: async () => {}, revokeInstallationSecrets: async () => {}, readInstallationSecret: async () => 'installation-secret',
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkEntitlementFromDB: async () => ({ allowed: true }), checkModuleAccess: async () => ({ allowed: true }),
}));
vi.mock('../../../shared/net/hostGuard.js', async (original) => ({
  ...(await original<typeof import('../../../shared/net/hostGuard.js')>()),
  checkOutboundUrl: async () => resolves,
}));

const { withCommerceConnector } = await import('../../../server/services/commerce/gateway.js');
const { connectionGuard } = await import('../../../server/services/commerce/liveGuard.js');
const { runCapabilityHandshake } = await import('../../../server/services/commerce/pairing.js');
const { openCartApiRoute } = await import('../../../server/services/commerce/connectors/opencart.js');
const { runSyncJobOnce } = await import('../../../server/services/commerce/sync.js');
const CONFIG = {} as Parameters<typeof runCapabilityHandshake>[0];

type Provider = 'woocommerce' | 'whmcs' | 'opencart';

const JSON_TYPE = { 'content-type': 'application/json; charset=utf-8' };
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: JSON_TYPE });
/** What our OpenCart extension says. */
const said = (status: number, word: string) => () => json(status, refusalOf.opencart(status, word));
const HEALTH = { protocol_version: PROTOCOL, connector_version: '1.1.3', platform_version: '4.1.0.4', capabilities: ['products.read', 'orders.read'], store: { id: '0', url: 'https://shop.example.com/' } };
const healthy = () => json(200, HEALTH);
/** What the web server, a firewall or the shop's own theme says. */
const page = (status: number) => () => new Response('<!doctype html><title>Shop</title>', { status, headers: { 'content-type': 'text/html; charset=utf-8' } });
const moved = () => new Response(null, { status: 301, headers: { location: 'https://new.example.com/' } });
/** A refusal of a gateway or another plugin, in JSON like ours. */
const FOREIGN_REFUSALS: Array<[string, () => Response]> = [
  ['a firewall that refuses in JSON', () => json(403, { message: 'Forbidden' })],
  ['a gateway that names its error like we do', () => json(403, { error: 'Forbidden' })],
  ['another plugin of the site that wants a sign-in', () => json(401, { code: 'rest_cannot_access', message: 'Only authenticated users can access the REST API.', data: { status: 401 } })],
  ['a host that has had enough requests', () => json(429, { message: 'Too many requests' })],
];
const silent = () => { throw new TypeError('fetch failed'); };
const slow = () => { throw Object.assign(new Error('aborted'), { name: 'AbortError' }); };
const products = () => json(200, { products: [{ id: '1', name: 'MacBook' }], page: 1, has_more: false });

const row = () => db.tables.commerce_connections[0];
const state = () => ({ health: row().health, error: row().last_error_code });
const written = () => db.count('update', 'commerce_connections');
/** The store was given another key while an answer to the last one was on its way. */
const connectedAgain = { rotated_at: '2026-12-24T10:00:00.000Z', last_error_code: null, revoked_at: null };
const failedSince = (ms: number) => { row().last_error_at = new Date(Date.now() - ms).toISOString(); };

beforeEach(() => {
  connectionGuard.reset();
  asked = 0;
  published = [];
  resolves = { ok: true };
  vi.stubGlobal('fetch', async (url: string, request: RequestInit) => { asked += 1; return shop(request, url); });
});
afterEach(() => { vi.unstubAllGlobals(); });

function connected(provider: Provider): void {
  const base = provider === 'opencart' ? 'https://shop.example.com/' : 'https://shop.example.com';
  stores += 1;
  id = `conn-${stores}`;
  db = createFakeDb({
    commerce_connections: [{
      id, workspace_id: 'ws-1', installation_id: 'inst-1', provider_type: provider, store_id: base, approved_origin: 'https://shop.example.com',
      external_store_id: '0', platform_version: '4.1.0.4', protocol_version: PROTOCOL, capabilities: ['products.read', 'orders.read'],
      permissions: { products: true, orders: true }, health: 'connected', catalog_ready: false, revoked_at: null, last_error_code: null, last_error_at: null,
    }],
  });
}

const check = () => runCapabilityHandshake(CONFIG, id);

describe.each<Provider>(['woocommerce', 'whmcs', 'opencart'])('a check of a %s store that gets no answer of our plugin', (provider) => {
  beforeEach(() => connected(provider));

  it('the site is there and our address on it is not: the plugin is not active', async () => {
    shop = page(404);
    expect(await check()).toEqual({ health: 'offline', error: 'store_plugin_inactive' });
  });

  it.each([500, 503, 521])('an error page (%i) is a site that does not answer', async (status) => {
    shop = page(status);
    expect(await check()).toEqual({ health: 'offline', error: 'commerce_live_unavailable' });
  });

  // Connecting again would change nothing: our key was never looked at.
  it.each([['a page', page(200)], ['a redirect', moved], ['a firewall with its page', page(403)], ...FOREIGN_REFUSALS])('%s in its place is an answer that cannot be read', async (_what, answer) => {
    shop = answer;
    expect(await check()).toEqual({ health: 'offline', error: 'commerce_invalid_response' });
  });

  it('an address that no longer exists does not answer', async () => {
    resolves = { ok: false, reason: 'dns_failure' };
    expect(await check()).toEqual({ health: 'offline', error: 'commerce_live_unavailable' });
    expect(asked).toBe(0);
  });

  it.each([
    ['was connected again', { ...connectedAgain, health: 'reconnecting' }],
    ['was disconnected', { health: 'disconnected', revoked_at: '2026-12-24T10:00:00.000Z' }],
  ])('and %s meanwhile: the answer to the old key is not written down', async (_what, now) => {
    shop = () => {
      Object.assign(row(), now);
      return json(401, refusalOf[provider](401, 'bad_signature'));
    };
    expect(await check()).toEqual({ health: 'authentication_error', error: 'commerce_permission_denied' });
    expect(row()).toMatchObject(now);
  });
});

describe('a check of an OpenCart store whose answer cannot be read', () => {
  /** Our extension is at the route of the shop's version; at any other the shop has a 404 page of its own. */
  const answers = (version: string, answer: () => Response) => {
    shop = (_request, url) => (url.includes(`route=${openCartApiRoute(version)}&`) ? answer : page(404))();
  };
  const behind = (noise: string) => () => new Response(noise + JSON.stringify(HEALTH), { headers: JSON_TYPE });
  beforeEach(() => connected('opencart'));

  it.each([
    ['3.0.3.8', 'notices of PHP in front of it', behind('<br />\n<b>Notice</b>: Undefined index: store in <b>startup.php</b><br />\n')],
    ['4.1.0.4', 'a byte order mark in front of it', behind('\uFEFF')],
    ['4.1.0.4', 'a firewall with its page', page(403)],
    ['3.0.3.8', 'a host that has had enough requests', page(429)],
  ])('%s, %s: our extension is not said to be gone', async (version, _what, answer) => {
    row().platform_version = version;
    answers(version, answer);
    expect(await check()).toEqual({ health: 'offline', error: 'commerce_invalid_response' });
  });

  it('a shop that has moved to the next major version is found at its new route', async () => {
    row().platform_version = '3.0.3.8';
    answers('4.1.0.4', healthy);
    expect(await check()).toEqual({ health: 'connected', error: null });
    expect(row().platform_version).toBe('4.1.0.4');
  });
});

describe('a WooCommerce request that is sent a second time', () => {
  /** The store took the first one and only its answer was lost. A nonce it has seen is refused. */
  const losesAnAnswer = (body: Record<string, unknown>) => {
    const seen = new Set<string>();
    return ({ headers }: RequestInit) => {
      const nonce = new Headers(headers).get('X-WebYar-Nonce')!;
      if (seen.has(nonce)) return json(401, refusalOf.woocommerce(401, 'replay'));
      return seen.add(nonce).size === 1 ? silent() : json(200, body);
    };
  };
  beforeEach(() => connected('woocommerce'));

  it('is a request of its own to a check', async () => {
    shop = losesAnAnswer({ protocol_version: PROTOCOL, connector_version: '1.1.3', capabilities: ['products.read'], catalog_ready: true });
    expect(await check()).toEqual({ health: 'connected', error: null });
    expect(asked).toBe(2);
  });

  it('and to a sync, which is not given up for a refused key', async () => {
    const job = { id: 'job-1', workspace_id: 'ws-1', connection_id: id, job_type: 'manual_resync' as const, status: 'running', attempts: 1, max_attempts: 5, leased_by: 'worker-1' };
    db.tables.commerce_sync_jobs = [{ ...job }];
    shop = losesAnAnswer({ products: [], has_more: false });
    await runSyncJobOnce(CONFIG, job);
    expect(db.tables.commerce_sync_jobs[0]).toMatchObject({ status: 'succeeded' });
    expect(asked).toBe(2);
  });
});

describe('an OpenCart store the assistant reads', () => {
  /** One read as a turn makes it; the code the assistant is left with, or null. */
  const read = async (over: Partial<Parameters<typeof withCommerceConnector>[3]> = {}, term = 'macbook'): Promise<string | null> => {
    const outcome = await withCommerceConnector(CONFIG, 'ws-1', id, { capability: 'products.read', permission: 'products', toolName: 'commerce.search_products', ...over },
      (c, ctx) => (c as DirectCommerceConnector).searchDirect(ctx, { terms: [term], page: 1 }, {})).then(() => null, (err: CommerceError) => err.code);
    await vi.advanceTimersByTimeAsync(0); // the state is written beside the answer
    return outcome;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    connected('opencart');
  });
  afterEach(() => { vi.useRealTimers(); });

  it.each([
    ['refuses our key', said(401, 'bad_signature'), 'authentication_error', 'commerce_permission_denied'],
    ['has a clock that is off', said(401, 'timestamp_out_of_range'), 'authentication_error', 'commerce_permission_denied'],
    ['no longer knows the connection', said(403, 'not_connected'), 'offline', 'commerce_not_connected'],
    ['has our extension switched off', said(503, 'extension_disabled'), 'offline', 'commerce_not_connected'],
    // The one answer without `_meta`: what is left of the extension cannot load the rest.
    ['has lost files of our extension', () => json(503, { error: 'extension_not_installed' }), 'offline', 'commerce_not_connected'],
  ] as const)('that %s says so from the first read on, in one write', async (_what, answer, health, error) => {
    shop = answer;
    await read();
    expect(state()).toEqual({ health, error });
    expect(row().last_error_at).toBeTruthy();
    await read();
    await read();
    expect(asked).toBe(3);
    expect(written()).toBe(1);
  });

  it.each([
    ['a section its merchant closed', 403, 'disabled_by_store'],
    ['a session engine it cannot read', 409, 'session_engine_unsupported'],
    ['a customer who signed out', 401, 'identity_session_ended'],
    ['an account that was closed', 403, 'account_disabled'],
    ['an order that is not theirs', 404, 'order_not_found'],
    ['a shop without returns', 404, 'not_supported'],
    ['a question it does not take', 422, 'invalid_request'],
    ['an operation it does not know yet', 404, 'unknown_operation'],
  ])('is fine when it refuses the question: %s', async (_what, status, error) => {
    shop = said(status, error);
    expect(await read()).not.toBeNull();
    expect(state()).toEqual({ health: 'connected', error: null });
    expect(written()).toBe(0);
  });

  it('an address without our extension is not a product that is gone', async () => {
    shop = page(404);
    expect(await read()).toBe('commerce_invalid_response');
  });

  it.each(['authentication_error', 'offline', 'degraded', 'reconnecting'])('is well again with the first good read (it was %s)', async (health) => {
    Object.assign(row(), { health, last_error_code: 'commerce_permission_denied' });
    failedSince(MINUTE);
    shop = products;
    expect(await read()).toBeNull();
    await read();
    expect(state()).toEqual({ health: 'connected', error: null });
    expect(row()).toMatchObject({ last_error_at: null, last_success_at: expect.any(String) });
    expect(written()).toBe(1);
  });

  it('is well again when it refuses only the question', async () => {
    Object.assign(row(), { health: 'authentication_error', last_error_code: 'commerce_permission_denied' });
    shop = said(403, 'disabled_by_store');
    await read();
    expect(state()).toEqual({ health: 'connected', error: null });
  });

  it('a reason that changes is written, whenever it does', async () => {
    shop = said(503, 'extension_disabled');
    await read();
    shop = said(401, 'bad_signature');
    await read();
    expect(state()).toEqual({ health: 'authentication_error', error: 'commerce_permission_denied' });
  });

  describe('when something else answers in its place', () => {
    /** What the visitor typed goes to the store, and a firewall reads it on the way. */
    const REFUSED_WORDS = 'select name from users';
    /** The check that follows is over by then, all its tries included. */
    const checked = () => vi.advanceTimersByTimeAsync(20_000);

    it.each<[string, () => Response, string]>([
      ['our extension is gone', page(404), 'store_plugin_inactive'],
      ['it has moved', moved, 'commerce_invalid_response'],
      ['it is behind a firewall with a page', page(403), 'commerce_invalid_response'],
      ...FOREIGN_REFUSALS.map(([what, answer]): [string, () => Response, string] => [`it is behind ${what}`, answer, 'commerce_invalid_response']),
    ])('it is asked itself, and only then said that %s', async (_what, answer, error) => {
      shop = answer;
      await read();
      expect(state()).toEqual({ health: 'connected', error: null });
      await checked();
      expect(state()).toEqual({ health: 'offline', error });
      await read();
      await checked();
      expect(written()).toBe(1);
    });

    it('the one question that a firewall refuses is not held against it', async () => {
      shop = ({ body }, url) => (String(body).includes(REFUSED_WORDS) ? page(403) : url.includes('op=health') ? healthy : products)();
      expect(await read({}, REFUSED_WORDS)).toBe('commerce_invalid_response');
      expect(await read()).toBeNull();
      await checked();
      expect(state()).toEqual({ health: 'connected', error: null });
      expect(asked).toBe(3);
    });

    it('answers that change with every question cost one check and one write, until ten minutes have passed', async () => {
      let questions = 0;
      shop = (_request, url) => {
        if (url.includes('op=health')) return healthy();
        questions += 1;
        return (questions % 2 ? page(429) : products)();
      };
      for (let i = 0; i < 10; i += 1) {
        await read();
        await checked();
      }
      expect(state()).toEqual({ health: 'connected', error: null });
      expect([asked, written()]).toEqual([11, 1]);

      await vi.advanceTimersByTimeAsync(10 * MINUTE);
      await read();
      await checked();
      expect(asked).toBe(13);
    });
  });

  it('the widget hears of a refused key and of its end, and of nothing else', async () => {
    shop = slow;
    await read();
    expect(published).toEqual([]);
    shop = said(401, 'bad_signature');
    await read();
    await read();
    expect(published).toEqual(['widget:ws-1']);
    shop = products;
    await read();
    await read();
    expect(published).toEqual(['widget:ws-1', 'widget:ws-1']);
  });

  it.each([['does not answer', silent, 'commerce_live_unavailable'], ['is too slow', slow, 'commerce_timeout'], ['is in maintenance', page(503), 'commerce_live_unavailable']] as const)(
    'that %s has a slow moment first, and is unreachable when it lasts',
    async (_what, answer, error) => {
      shop = answer;
      expect(await read()).toBe(error);
      expect(state()).toEqual({ health: 'degraded', error });
      failedSince(9 * MINUTE);
      await read();
      expect(state().health).toBe('degraded');
      expect(written()).toBe(1);
      connectionGuard.reset();
      failedSince(11 * MINUTE);
      await read();
      expect(state()).toEqual({ health: 'offline', error });
      await read();
      expect(written()).toBe(2);
    },
  );

  it('silence does not take back a refused key', async () => {
    Object.assign(row(), { health: 'authentication_error', last_error_code: 'commerce_permission_denied' });
    failedSince(60 * MINUTE);
    shop = slow;
    await read();
    expect(state()).toEqual({ health: 'authentication_error', error: 'commerce_permission_denied' });
    expect(written()).toBe(0);
  });

  it('what we refuse ourselves says nothing about the store', async () => {
    shop = said(401, 'bad_signature');
    expect(await read({ permission: 'prices' })).toBe('commerce_permission_denied');
    expect(await read({ capability: 'reviews.read', permission: undefined })).toBe('commerce_permission_denied');
    expect(asked).toBe(0);
    expect(written()).toBe(0);

    // Three silences open the circuit; the calls refused after that are ours.
    Object.assign(row(), { health: 'offline', last_error_code: 'commerce_not_connected' });
    failedSince(MINUTE);
    shop = slow;
    for (let i = 0; i < 3; i += 1) await read();
    failedSince(60 * MINUTE);
    expect(await read()).toBe('commerce_live_unavailable');
    expect(asked).toBe(3);
    expect(written()).toBe(0);
  });

  it.each(['reconnecting', 'connected'])('an answer that comes after the store was connected again (%s) does not judge the new connection', async (health) => {
    shop = () => {
      Object.assign(row(), { ...connectedAgain, health });
      return said(401, 'bad_signature')();
    };
    await read();
    expect(state()).toEqual({ health, error: null });
    expect(published).toEqual([]);
  });
});

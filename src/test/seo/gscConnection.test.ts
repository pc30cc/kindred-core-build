// @vitest-environment node
/**
 * A Search Console connection outlives a bad moment at Google: only an answer
 * that says the grant or the client is refused is written on it. The token
 * endpoint answers a withdrawn grant with 400 invalid_grant, which is
 * `revoked`; a timeout, a rate limit or a 5xx fails that one call and leaves
 * the connection as it is. A stored result is kept only while it can be served.
 * An access token Google takes no longer is asked for anew, once.
 * Only a site the account can read is offered; one it may not read says so,
 * and a linked property can give its place to another.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';
import type { ServerConfig } from '../../../server/config.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
let refreshEveryHours = 6;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/seo/gscLimits.js', () => ({
  resolveGscLimits: async () => ({ limits: { seo_gsc_max_properties: 5, seo_gsc_sync_frequency_hours: refreshEveryHours }, planSlug: 'pro', planName: 'Pro' }),
}));

process.env.GOOGLE_OAUTH_CLIENT_ID = 'client';
process.env.GOOGLE_OAUTH_CLIENT_SECRET = 'secret';
process.env.GOOGLE_OAUTH_REDIRECT_URI = 'https://api.example.test/callback';

const MASTER_KEY = Buffer.alloc(32, 7).toString('base64');
const config = { pluginSecretsMasterKey: MASTER_KEY } as unknown as ServerConfig;

const gsc = await import('../../../server/services/seo/gsc/index.js');
const { createGoogleAdapter } = await import('../../../server/services/seo/gsc/providers/google.js');
const { encryptPluginSecret } = await import('../../../server/lib/pluginCrypto.js');

const PROPERTY = 'pppppppp-pppp-pppp-pppp-pppppppppppp';
let ws = '';
let run = 0;

/** What the token endpoint answers; everything else is a working Search Console. */
let token: () => Response | Promise<Response>;
let search: () => Response;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const granted = () => json(200, { access_token: 'access', expires_in: 3600 });

beforeEach(() => {
  // The access token is cached per workspace in the process: a new one per test.
  ws = `aaaaaaaa-aaaa-aaaa-aaaa-${String(++run).padStart(12, '0')}`;
  refreshEveryHours = 6;
  tables = {
    seo_gsc_connections: [{
      id: 'c1', workspace_id: ws, google_account_email: 'a@example.test', status: 'active', last_error: null,
      refresh_token_envelope: encryptPluginSecret('refresh', MASTER_KEY), created_at: '2026-01-01T00:00:00.000Z',
    }],
    seo_gsc_properties: [{ id: PROPERTY, workspace_id: ws, site_url: 'sc-domain:example.test' }],
    seo_gsc_query_cache: [],
  };
  fakeSb = makeFakeSupabase(tables);
  token = granted;
  search = () => json(200, { rows: [{ keys: ['q'], clicks: 1, impressions: 2, ctr: 0.5, position: 3 }] });
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', async (url: string) => {
    if (String(url).startsWith('https://oauth2.googleapis.com/token')) return token();
    if (String(url).endsWith('/sites')) return json(200, { siteEntry: [
      { siteUrl: 'sc-domain:example.test', permissionLevel: 'siteOwner' },
      { siteUrl: 'https://unverified.example.test/', permissionLevel: 'siteUnverifiedUser' },
    ] });
    return search();
  });
});

const stored = () => ({ status: tables.seo_gsc_connections[0].status, last_error: tables.seo_gsc_connections[0].last_error });
const codeOf = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code);

describe('a failed refresh of the access token', () => {
  const PASSING: Array<[string, () => Response | Promise<Response>, string]> = [
    ['a 503', () => json(503, { error: 'internal_failure' }), 'gsc_provider_error'],
    ['a rate limit', () => json(429, { error: 'rate_limit' }), 'gsc_rate_limited'],
    ['no connection', () => Promise.reject(new Error('ECONNRESET')), 'gsc_network_error'],
    ['a timeout', () => Promise.reject(Object.assign(new Error('aborted'), { name: 'AbortError' })), 'gsc_timeout'],
  ];
  for (const [name, answer, code] of PASSING) {
    it(`${name} fails the call and leaves the workspace connected`, async () => {
      token = answer;
      expect(await codeOf(gsc.discoverAvailableSites(config, ws))).toBe(code);
      expect(stored()).toEqual({ status: 'active', last_error: null });
      expect((await gsc.getConnectionInfo(config, ws)).connected).toBe(true);
      token = granted;
      expect(await gsc.discoverAvailableSites(config, ws)).toHaveLength(1);
    });
  }

  for (const status of [400, 401]) {
    it(`${status} invalid_grant is a withdrawn grant, kept until the owner reconnects`, async () => {
      token = () => json(status, { error: 'invalid_grant', error_description: 'Token has been expired or revoked.' });
      expect(await codeOf(gsc.discoverAvailableSites(config, ws))).toBe('gsc_token_revoked');
      expect(stored()).toEqual({ status: 'revoked', last_error: 'gsc_token_revoked' });
      expect(await gsc.getConnectionInfo(config, ws)).toMatchObject({ connected: false, status: 'revoked' });
      token = granted;
      expect(await codeOf(gsc.discoverAvailableSites(config, ws))).toBe('gsc_token_revoked');
    });
  }

  it('a refused client is an error an operator has to see', async () => {
    token = () => json(400, { error: 'unauthorized_client' });
    expect(await codeOf(gsc.discoverAvailableSites(config, ws))).toBe('gsc_auth_failed');
    expect(stored()).toEqual({ status: 'error', last_error: 'gsc_auth_failed' });
    expect((await gsc.getConnectionInfo(config, ws)).connected).toBe(false);
  });

  it('a connection marked earlier for a passing failure reads as connected and heals', async () => {
    Object.assign(tables.seo_gsc_connections[0], { status: 'error', last_error: 'gsc_provider_error' });
    expect(await gsc.getConnectionInfo(config, ws)).toMatchObject({ connected: true, status: 'active', lastError: null });
    await gsc.discoverAvailableSites(config, ws);
    expect(stored()).toEqual({ status: 'active', last_error: null });
  });
});

describe('an access token Google takes no longer, before it ran out', () => {
  const refused = () => json(401, { error: { code: 401, message: 'Invalid Credentials' } });
  const QUERY = { startDate: '2026-01-01', endDate: '2026-01-28', dimensions: ['query' as const] };

  it('is asked for anew once, and the report is read', async () => {
    let asked = 0;
    token = () => json(200, { access_token: `access-${++asked}`, expires_in: 3600 });
    await gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY);
    let reads = 0;
    search = () => (reads++ === 0 ? refused() : json(200, { rows: [] }));
    expect(await gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY, { forceRefresh: true })).toMatchObject({ rows: [], cached: false });
    expect([asked, reads]).toEqual([2, 2]);
  });

  it('says the access was withdrawn when Google gives no other', async () => {
    await gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY);
    search = refused;
    token = () => json(400, { error: 'invalid_grant' });
    expect(await codeOf(gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY, { forceRefresh: true }))).toBe('gsc_token_revoked');
    expect(await gsc.getConnectionInfo(config, ws)).toMatchObject({ connected: false, status: 'revoked' });
    expect(tables.seo_gsc_properties).toHaveLength(1);
  });

  it('a second refusal stands: no third try', async () => {
    let reads = 0;
    search = () => { reads++; return refused(); };
    expect(await codeOf(gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY))).toBe('gsc_auth_failed');
    expect(reads).toBe(2);
  });
});

it('a disconnect the database did not take is not answered as done', async () => {
  fakeSb = makeFakeSupabase(tables, (table, call) => table === 'seo_gsc_connections' && call === 'delete');
  expect(await codeOf(gsc.disconnectGsc(config, ws))).toBe('gsc_provider_error');
  expect(tables.seo_gsc_connections).toHaveLength(1);
  fakeSb = makeFakeSupabase(tables);
  await gsc.disconnectGsc(config, ws);
  expect(tables.seo_gsc_connections).toHaveLength(0);
});

it('a sign-in code Google no longer takes is an expired sign-in, not a withdrawn grant', async () => {
  const adapter = createGoogleAdapter({ clientId: 'c', clientSecret: 's', redirectUri: 'r' }, {
    fetchImpl: (async () => json(400, { error: 'invalid_grant', error_description: 'Malformed auth code.' })) as never,
  });
  expect(await codeOf(adapter.exchangeCodeForTokens('used'))).toBe('gsc_invalid_state');
});

describe('stored Search Analytics results', () => {
  const hoursAgo = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();
  const query = { startDate: '2026-01-01', endDate: '2026-01-28', dimensions: ['query'] } as never;
  const kept = () => tables.seo_gsc_query_cache.map((r) => r.query_hash).filter((h) => String(h).startsWith('old')).sort();
  beforeEach(() => {
    tables.seo_gsc_query_cache.push(
      { id: '1', property_id: PROPERTY, query_hash: 'old-3h', rows: [], fetched_at: hoursAgo(3) },
      { id: '2', property_id: PROPERTY, query_hash: 'old-50h', rows: [], fetched_at: hoursAgo(50) },
      { id: '3', property_id: 'another', query_hash: 'old-other', rows: [], fetched_at: hoursAgo(50) },
    );
  });

  it('those older than two days go when the property gets a new one', async () => {
    const result = await gsc.querySearchAnalytics(config, ws, PROPERTY, query);
    expect(result).toMatchObject({ cached: false, rows: [{ clicks: 1 }] });
    expect(kept()).toEqual(['old-3h', 'old-other']);
    expect((await gsc.querySearchAnalytics(config, ws, PROPERTY, query)).cached).toBe(true);
  });

  it('a plan that refreshes less often keeps them as long as they are served', async () => {
    refreshEveryHours = 72;
    await gsc.querySearchAnalytics(config, ws, PROPERTY, query);
    expect(kept()).toEqual(['old-3h', 'old-50h', 'old-other']);
  });
});

describe('the properties of the account', () => {
  const QUERY = { startDate: '2026-01-01', endDate: '2026-01-28', dimensions: ['query' as const] };
  const refusal = (message: string, reason: string) => () => json(403, { error: { code: 403, message, errors: [{ reason }] } });

  it('one it never verified is not offered', async () => {
    expect((await gsc.discoverAvailableSites(config, ws)).map((s) => s.siteUrl)).toEqual(['sc-domain:example.test']);
  });

  it('one it may not read is told apart from a connection that failed', async () => {
    search = refusal("User does not have sufficient permission for site 'sc-domain:example.test'.", 'forbidden');
    expect(await codeOf(gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY))).toBe('gsc_property_forbidden');
    search = refusal('Search Console API has not been used in project 1 before or it is disabled.', 'accessNotConfigured');
    expect(await codeOf(gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY))).toBe('gsc_auth_failed');
  });

  it('a linked one gives its place to another, and nothing read for it stays', async () => {
    Object.assign(tables.seo_gsc_properties[0], { is_primary: true });
    await gsc.querySearchAnalytics(config, ws, PROPERTY, QUERY);
    expect(tables.seo_gsc_query_cache).toHaveLength(1);
    const property = await gsc.replaceProperty(config, ws, PROPERTY, 'https://two.example.test/', null);
    expect(property).toMatchObject({ siteUrl: 'https://two.example.test/', isPrimary: true });
    expect(property.id).not.toBe(PROPERTY);
    expect([tables.seo_gsc_properties.length, tables.seo_gsc_query_cache.length]).toEqual([1, 0]);
    // Only a property of this workspace.
    expect(await codeOf(gsc.replaceProperty(config, 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb', property.id, 'https://three.example.test/', null))).toBe('gsc_property_not_found');
  });
});

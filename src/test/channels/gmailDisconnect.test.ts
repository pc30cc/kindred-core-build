// @vitest-environment node
/**
 * LETTING A GMAIL MAILBOX GO, through the panel's own route. Google takes back
 * everything an account gave our app when one of its keys is revoked, the
 * Search Console of the same account included, so the key is only given back
 * there when nothing else uses it. Our own copy goes in every case.
 *
 * And what Google says of a failure stays in the log: the panel hears a code.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { onProvider, stackConfig, stackDb, startCore, type ProviderAnswer, type Row } from './channelsStack';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'member', isAdmin: false, role: 'owner' }),
  serverConfigOf: (req: { serverConfig: unknown }) => req.serverConfig,
}));
vi.stubEnv('GOOGLE_OAUTH_CLIENT_ID', 'client');
vi.stubEnv('GOOGLE_OAUTH_CLIENT_SECRET', 'secret');
vi.stubEnv('GOOGLE_GMAIL_OAUTH_REDIRECT_URI', 'https://api.example.com/api/plugins/gmail/oauth/callback');

const { pluginsRouter } = await import('../../../server/routes/plugins.js');
const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { mailOAuthStateParam } = await import('../../../server/services/channels/mailOAuthState.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const ADDRESS = 'support@test.local';
const KEY = 'refresh-key-of-the-mailbox';

let core: Awaited<ReturnType<typeof startCore>>;
let said: string[];
beforeAll(async () => { core = await startCore({ '/api/plugins': pluginsRouter }); });
afterAll(() => core.close());
beforeEach(async () => {
  stackDb.reset();
  said = [];
  for (const level of ['log', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void said.push(args.map(String).join(' ')));
  stackDb.tables.workspace_plugin_installations = [{ id: 'inst', workspace_id: WORKSPACE, plugin_id: 'gmail', instance_key: 'default', status: 'installed', settings: {} }];
  stackDb.tables.channel_integrations = [{ id: 'box', workspace_id: WORKSPACE, installation_id: 'inst', provider: 'gmail', external_account_id: ADDRESS, status: 'connected', metadata: {} }];
  await storePluginSecret(stackConfig as unknown as Parameters<typeof storePluginSecret>[0], 'inst', 'gmail_refresh_token', KEY);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Google; `refusal` is its answer to a sign-in. */
const google = (refusal?: ProviderAnswer) => {
  const calls = onProvider(({ url }) => {
    if (url.pathname === '/token') return refusal ?? { access_token: 'access', expires_in: 3600 };
    if (url.pathname === '/revoke' || url.pathname.endsWith('/users/me/stop')) return {};
    throw new Error(`Google: unexpected ${url.href}`);
  });
  return () => calls.filter(({ url }) => url.pathname === '/revoke').length;
};
const disconnect = () => core.call('POST', '/api/plugins/gmail/disconnect', { workspace_id: WORKSPACE });
const searchConsole = (workspace_id: string, google_account_email: string | null): Row => ({ id: `gsc-${workspace_id}`, workspace_id, google_account_email });

describe('disconnecting a Gmail mailbox', () => {
  it('gives the key back to Google when nothing else uses the account', async () => {
    const givenBack = google();
    stackDb.tables.seo_gsc_connections = [searchConsole('another', 'somebody@test.local'), searchConsole('a-third', null)];
    expect((await disconnect()).body).toEqual({ ok: true });
    expect(givenBack()).toBe(1);
    expect(stackDb.rows('plugin_secrets')).toEqual([]);
    expect(stackDb.rows('channel_integrations')).toMatchObject([{ status: 'disconnected', external_account_id: null }]);
    // In one step: cut short between two, it would be kept from every other workspace.
    expect(stackDb.writes.filter(({ table, row }) => table === 'channel_integrations' && row.status === 'disconnected' && row.external_account_id)).toEqual([]);
  });

  it.each([
    ['Search Console reads with the same account', [searchConsole(WORKSPACE, ADDRESS)]],
    ['another workspace’s does', [searchConsole('another', ADDRESS)]],
    ['this workspace’s does with an account Google did not name', [searchConsole(WORKSPACE, null)]],
  ])('only forgets the key when %s', async (_why, connections) => {
    const givenBack = google();
    stackDb.tables.seo_gsc_connections = connections;
    expect((await disconnect()).body).toEqual({ ok: true });
    expect(givenBack()).toBe(0);
    expect(stackDb.rows('plugin_secrets')).toEqual([]);
  });
});

it('a sign-in that came back too late is a code for the panel, and Google’s words are in the log', async () => {
  google([400, { error: 'invalid_grant', error_description: 'Malformed auth code.' }]);
  stackDb.tables.channel_oauth_states = [{
    id: 'state', provider: 'gmail', token: 'a-token', workspace_id: WORKSPACE, installation_id: 'inst', initiated_by: 'member',
    consumed_at: null, expires_at: new Date(Date.now() + 60_000).toISOString(),
  }];
  const refused = await core.call('POST', '/api/plugins/gmail/oauth/complete', { code: 'spent', state: mailOAuthStateParam('a-token', 'plugins') });
  expect([refused.status, refused.body]).toEqual([401, { error: 'gmail_invalid_state' }]);
  expect(said.join('\n')).toContain('Malformed auth code.');
});

// @vitest-environment node
/**
 * Connecting Yahoo with another address opens another mailbox.
 *
 * The mail of a Yahoo mailbox is stored under its `channel_integrations` row,
 * so one row is one address: another address gets a row of its own, the
 * address connected before is let go of (its row disconnected), and the same
 * address connected again finds its own row, with its mail and its threads.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';
import { createFakeDb, type FakeDb } from '../commerce/support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const OTHER_WS = '11111111-1111-4111-8111-111111111111';
const CONFIG = {} as ServerConfig;

let db: FakeDb;
const state = vi.hoisted(() => ({ email: '', secrets: new Map<string, string>() }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/channels/mailOAuthState.js', () => ({
  consumeMailOAuthState: async () => ({ workspace_id: WS, installation_id: 'inst-yahoo' }),
}));
vi.mock('../../../server/services/plugins/state.js', () => ({
  getInstallation: async (_c: unknown, workspaceId: string) => (workspaceId === WS ? { id: 'inst-yahoo', status: 'installed' } : null),
  installPlugin: async () => ({ id: 'inst-yahoo', status: 'installed' }),
  getInstallationById: async (_c: unknown, id: string) => ({ id, workspace_id: WS, plugin_id: 'yahoomail', status: 'installed' }),
  setInstallationStatus: async () => {},
  switchOnConnected: async () => {},
}));
vi.mock('../../../server/services/plugins/secrets.js', () => ({
  storePluginSecret: async (_c: unknown, id: string, _k: string, value: string) => { state.secrets.set(id, value); },
  readPluginSecret: async (_c: unknown, id: string) => state.secrets.get(id) ?? null,
  deletePluginSecret: async (_c: unknown, id: string) => { state.secrets.delete(id); },
}));
vi.mock('../../../server/services/channels/yahoo/oauthConfig.js', () => ({
  getYahooOAuthConfig: () => ({ clientId: 'c', clientSecret: 's', redirectUri: 'https://x/cb' }),
}));
vi.mock('../../../channels/mail/yahoo/client.js', () => ({
  buildYahooAuthUrl: () => 'https://x',
  createYahooAdapter: () => ({
    exchangeCodeForTokens: async () => ({ accessToken: 'at', refreshToken: `rt-${state.email}`, expiresInSeconds: 3600 }),
    fetchAccountEmail: async () => state.email,
  }),
}));

const { handleYahooOAuthCallback, disconnectYahoo, getYahooConnectionInfo } = await import('../../../server/services/channels/yahoo/oauth.js');

const connect = async (email: string) => {
  state.email = email;
  await handleYahooOAuthCallback(CONFIG, 'code', 'state', 'owner');
};
const rows = () => db.tables.channel_integrations as Array<Record<string, unknown> & { id: string }>;
const rowOf = (email: string) => rows().find((r) => r.workspace_id === WS && r.username === email);
const polled = () => db.tables.channel_jobs.map((j) => [j.integration_id, (j.payload as { email_address: string }).email_address]);

/** The two ownership functions of migration 048, and the unique index behind them. */
function claims(): FakeDb['client']['rpc'] {
  return async (fn, args) => {
    const { _integration_id: id, _external_account_id: account } = args as Record<string, string>;
    const row = rows().find((r) => r.id === id);
    if (!row) return { data: 'missing', error: null };
    if (fn === 'release_channel_provider_account') {
      row.external_account_id = null;
      return { data: null, error: null };
    }
    if (row.external_account_id === account) return { data: 'owned', error: null };
    if (rows().some((r) => r !== row && r.external_account_id === account)) return { data: 'conflict', error: null };
    row.external_account_id = account;
    return { data: 'claimed', error: null };
  };
}

beforeEach(() => {
  state.secrets.clear();
  db = createFakeDb({ channel_integrations: [], channel_jobs: [] });
  db.client.rpc = claims();
  // The columns' defaults, and a clock that moves with every row.
  let made = 0;
  const from = db.client.from.bind(db.client);
  db.client.from = (table: string) => {
    const builder = from(table);
    const insert = builder.insert.bind(builder);
    builder.insert = (row) => insert({
      ...(table === 'channel_jobs' ? { status: 'pending' } : { external_account_id: null, username: null, metadata: {} }),
      created_at: new Date(Date.UTC(2026, 11, 1, 0, made++)).toISOString(),
      ...(row as object),
    });
    return builder;
  };
});

describe('connecting Yahoo with another address', () => {
  it('after a disconnect: the new address does not take over the row, and the mail, of the first', async () => {
    await connect('first@yahoo.test');
    const first = rowOf('first@yahoo.test')!.id;
    await disconnectYahoo(CONFIG, WS);
    await connect('second@yahoo.test');

    expect(rowOf('first@yahoo.test')).toMatchObject({ id: first, status: 'disconnected', external_account_id: null });
    const second = rowOf('second@yahoo.test')!;
    expect(second.id).not.toBe(first);
    expect(second).toMatchObject({ status: 'connected', external_account_id: 'second@yahoo.test' });
    expect(await getYahooConnectionInfo(CONFIG, WS)).toMatchObject({ connected: true, emailAddress: 'second@yahoo.test' });
    expect(polled()).toEqual([[first, 'first@yahoo.test'], [second.id, 'second@yahoo.test']]);
  });

  it('without a disconnect: the first is let go of (a disconnected row is what ends its polling)', async () => {
    await connect('first@yahoo.test');
    await connect('second@yahoo.test');
    expect(rowOf('first@yahoo.test')).toMatchObject({ status: 'disconnected', external_account_id: null });
    expect(rowOf('second@yahoo.test')).toMatchObject({ status: 'connected', external_account_id: 'second@yahoo.test' });
  });

  it('back to the first address: its own row again, and that row is the mailbox', async () => {
    await connect('first@yahoo.test');
    const first = rowOf('first@yahoo.test')!.id;
    await connect('second@yahoo.test');
    await connect('First@yahoo.test');
    expect(rows()).toHaveLength(2);
    expect(rows().find((r) => r.id === first)).toMatchObject({ status: 'connected', external_account_id: 'First@yahoo.test' });
    expect(await getYahooConnectionInfo(CONFIG, WS)).toMatchObject({ connected: true, emailAddress: 'First@yahoo.test' });
    await disconnectYahoo(CONFIG, WS);
    expect(rows().every((r) => r.status === 'disconnected')).toBe(true);
  });

  it('the same address keeps its row', async () => {
    await connect('first@yahoo.test');
    await disconnectYahoo(CONFIG, WS);
    await connect('first@yahoo.test');
    expect(rows()).toHaveLength(1);
    expect(rows()[0]).toMatchObject({ status: 'connected', external_account_id: 'first@yahoo.test' });
  });

  it('an address another workspace holds is refused, and the connected mailbox stays', async () => {
    rows().push({ id: 'theirs', workspace_id: OTHER_WS, installation_id: 'inst-other', provider: 'yahoo', status: 'connected', external_account_id: 'second@yahoo.test', username: 'second@yahoo.test' });
    await connect('first@yahoo.test');
    await expect(connect('second@yahoo.test')).rejects.toMatchObject({ code: 'yahoo_account_already_connected' });
    expect(await getYahooConnectionInfo(CONFIG, WS)).toMatchObject({ connected: true, emailAddress: 'first@yahoo.test' });
    expect(state.secrets.get('inst-yahoo')).toBe('rt-first@yahoo.test');
    // Tried again, it does not pile up rows.
    await expect(connect('second@yahoo.test')).rejects.toMatchObject({ code: 'yahoo_account_already_connected' });
    expect(rows().filter((r) => r.workspace_id === WS)).toHaveLength(2);
  });
});

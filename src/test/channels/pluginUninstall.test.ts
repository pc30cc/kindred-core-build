// @vitest-environment node
/**
 * Uninstalling a plugin disconnects what it connected: a bot's webhook, a
 * mailbox, every store. The row alone said "not installed" while the channel
 * kept delivering and the store kept answering.
 *
 * Runs the real route and services on the in-memory database; only the
 * provider clients are doubles.
 */
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb } from '../commerce/support/fakeSupabase';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const db = createFakeDb();
const revoked = vi.hoisted(() => [] as string[]);

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client, getAnonClient: () => db.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/channels/gmail/oauthConfig.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/channels/gmail/oauthConfig.js')>()),
  getGmailOAuthConfig: () => ({ clientId: 'c', clientSecret: 's', redirectUri: 'https://api.example.test/cb' }),
}));
vi.mock('../../../channels/mail/gmail/client.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../channels/mail/gmail/client.js')>();
  return {
    ...actual,
    createGmailAdapter: () => ({
      refreshAccessToken: async () => ({ accessToken: 'access', expiresIn: 3600 }),
      stopWatch: async () => undefined,
      revokeToken: async (token: string) => { revoked.push(token); },
    }),
  };
});

const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { pluginsRouter } = await import('../../../server/routes/plugins.js');

const config = {
  supabaseUrl: 'http://db',
  supabaseServiceRoleKey: 'k',
  pluginSecretsMasterKey: Buffer.alloc(32, 7).toString('base64'),
  channelsWebhookSigningKey: 'a'.repeat(64),
  publicChannelsBaseUrl: 'https://channels.example.test',
} as never;

let url = '';
let close = () => {};

beforeAll(async () => {
  const app = express();
  app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
  app.use(express.json());
  app.use('/api/plugins', pluginsRouter);
  await new Promise<void>((resolve) => {
    const server = app.listen(0, '127.0.0.1', () => {
      url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      close = () => server.close();
      resolve();
    });
  });
});
afterAll(() => close());
beforeEach(() => {
  revoked.length = 0;
  db.tables = {};
});

async function uninstall(pluginId: string) {
  const res = await fetch(`${url}/api/plugins/uninstall`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ workspace_id: WS, plugin_id: pluginId }),
  });
  return { status: res.status, body: await res.json() };
}

function install(pluginId: string, id = `inst-${pluginId}`, instanceKey = 'default', workspaceId = WS) {
  (db.tables.workspace_plugin_installations ??= []).push({
    id, workspace_id: workspaceId, plugin_id: pluginId, instance_key: instanceKey, status: 'active',
  });
  return id;
}

async function channel(pluginId: string, secretKey: string) {
  const installationId = install(pluginId);
  (db.tables.channel_integrations ??= []).push({
    id: `int-${pluginId}`, workspace_id: WS, installation_id: installationId, provider: pluginId,
    public_integration_id: 'pub', status: 'connected', external_account_id: '111', metadata: {},
  });
  await storePluginSecret(config, installationId, secretKey, 'credential-value');
}

function store(id: string, provider: string, installationId: string, workspaceId = WS) {
  (db.tables.commerce_connections ??= []).push({
    id, workspace_id: workspaceId, installation_id: installationId, provider_type: provider, health: 'connected', revoked_at: null,
  });
  (db.tables.commerce_sync_jobs ??= []).push({ id: `job-${id}`, workspace_id: workspaceId, connection_id: id, status: 'queued' });
}

const installation = (id: string) => db.tables.workspace_plugin_installations.find((row) => row.id === id);
const integration = (pluginId: string) => db.tables.channel_integrations.find((row) => row.id === `int-${pluginId}`);
const connection = (id: string) => db.tables.commerce_connections.find((row) => row.id === id);
const secrets = () => (db.tables.plugin_secrets ?? []).map((row) => row.secret_key);

describe('uninstalling a plugin', () => {
  it('disconnects a bot, and leaves its credential to the disconnect that needs it', async () => {
    await channel('telegram', 'telegram_bot_token');
    expect(await uninstall('telegram')).toEqual({ status: 200, body: { ok: true } });
    expect(integration('telegram')).toMatchObject({ status: 'disconnected' });
    expect(installation('inst-telegram')).toMatchObject({ status: 'uninstalled' });
    expect(db.tables.channel_provider_operations).toMatchObject([{ operation: 'disconnect', integration_id: 'int-telegram' }]);
    expect(secrets()).toEqual(['telegram_bot_token']);
  });

  it.each([['gmail', 'gmail_refresh_token'], ['yahoomail', 'yahoo_refresh_token']])('disconnects a mailbox (%s)', async (pluginId, secretKey) => {
    await channel(pluginId, secretKey);
    expect(await uninstall(pluginId)).toEqual({ status: 200, body: { ok: true } });
    expect(integration(pluginId)).toMatchObject({ status: 'disconnected' });
    expect(secrets()).toEqual([]);
    expect(installation(`inst-${pluginId}`)).toMatchObject({ status: 'uninstalled' });
    expect(revoked).toEqual(pluginId === 'gmail' ? ['credential-value'] : []);
  });

  it.each(['woocommerce', 'whmcs'])('disconnects a store (%s)', async (pluginId) => {
    store('conn-1', pluginId, install(pluginId));
    await storePluginSecret(config, `inst-${pluginId}`, 'commerce_installation_secret', 'shared');
    expect(await uninstall(pluginId)).toEqual({ status: 200, body: { ok: true } });
    expect(connection('conn-1')).toMatchObject({ health: 'disconnected' });
    expect(connection('conn-1')?.revoked_at).toBeTruthy();
    expect(db.tables.commerce_sync_jobs).toEqual([]);
    expect(secrets()).toEqual([]);
    expect(installation(`inst-${pluginId}`)).toMatchObject({ status: 'uninstalled' });
  });

  it('disconnects every store of a plugin that has one installation per store, and only this workspace and plugin', async () => {
    store('conn-1', 'opencart', install('opencart', 'inst-a', 'store:a'));
    store('conn-2', 'opencart', install('opencart', 'inst-b', 'store:b'));
    store('conn-3', 'opencart', install('opencart', 'inst-c', 'store:c', OTHER_WS), OTHER_WS);
    store('conn-4', 'woocommerce', install('woocommerce'));
    expect(await uninstall('opencart')).toEqual({ status: 200, body: { ok: true } });
    for (const id of ['conn-1', 'conn-2']) expect(connection(id)?.revoked_at).toBeTruthy();
    for (const id of ['inst-a', 'inst-b']) expect(installation(id)).toMatchObject({ status: 'uninstalled' });
    for (const id of ['conn-3', 'conn-4']) expect(connection(id)?.revoked_at).toBeNull();
    for (const id of ['inst-c', 'inst-woocommerce']) expect(installation(id)).toMatchObject({ status: 'active' });
  });

  it('is harmless for a plugin that was never installed', async () => {
    expect(await uninstall('opencart')).toEqual({ status: 200, body: { ok: true } });
    expect(await uninstall('gmail')).toEqual({ status: 200, body: { ok: true } });
  });
});

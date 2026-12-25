// @vitest-environment node
/**
 * Connected, off, on, removed (server/services/plugins/lifecycle.ts), for the
 * three kinds of plugin: a messenger, a mailbox and a store that a workspace
 * may have several of. The routes and the queue's own SQL are checked on a
 * real database in src/test/integration/plugins.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(holder.db as FakeServiceDb) }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: vi.fn(async () => undefined) }));

const { removePlugin, setPluginEnabled } = await import('../../../server/services/plugins/lifecycle.js');
const { listPluginAccounts } = await import('../../../server/services/plugins/accounts.js');
const { clearPluginPauseCache, isPluginPaused, pausedInstallationIds } = await import('../../../server/services/plugins/pause.js');
const { OUTBOUND_SENT } = await import('../../../server/services/channels/jobs.js');

const config = { pluginSecretsMasterKey: 'a'.repeat(64) } as ServerConfig;
const WS = 'ws-1';
const OTHER = 'ws-2';
const USER = 'user-1';

let db: FakeServiceDb;
const rows = (table: string): Row[] => (db.tables[table] ??= []);
const row = (table: string, id: string): Row => rows(table).find((r) => r.id === id) as Row;
const jobsOf = (integrationId: string, status = 'pending') =>
  rows('channel_jobs').filter((job) => job.integration_id === integrationId && job.status === status);
const audit = () => rows('audit_logs').map(({ action, entity_id: id, user_id: user, workspace_id: ws, new_value: value }) =>
  ({ action, id, user, ws, value }));

function installation(id: string, pluginId: string, patch: Row = {}): string {
  rows('workspace_plugin_installations').push({
    id, workspace_id: WS, plugin_id: pluginId, instance_key: 'default', status: 'installed', settings: { kept: true }, ...patch,
  });
  rows('plugin_secrets').push({ installation_id: id, secret_key: 'credential' });
  return id;
}

function channel(id: string, provider: string, patch: Row = {}): string {
  const pluginId = provider === 'yahoo' ? 'yahoomail' : provider;
  rows('channel_integrations').push({
    id, provider, workspace_id: WS, installation_id: installation(`inst-${id}`, pluginId), status: 'connected',
    external_account_id: `account-${id}`, public_integration_id: `public-${id}`, username: 'sample', display_name: 'Sample',
    webhook_verified_at: '2026-01-01T00:00:00Z', last_inbound_at: null, last_outbound_at: null,
    last_error_code: null, last_error_at: null, metadata: {}, created_at: '2026-01-01T00:00:00Z', ...patch,
  });
  return id;
}

function store(id: string, provider: string, patch: Row = {}): string {
  const workspaceId = String(patch.workspace_id ?? WS);
  rows('commerce_connections').push({
    id, provider_type: provider, workspace_id: workspaceId,
    installation_id: installation(`inst-${id}`, provider, { instance_key: id, workspace_id: workspaceId }),
    store_id: `https://${id}.test.local`, store_name: null, health: 'connected', revoked_at: null, permissions: {},
    created_at: '2026-01-01T00:00:00Z', ...patch,
  });
  return id;
}

const statusOf = (id: string) => row('workspace_plugin_installations', `inst-${id}`).status;
const turn = (pluginId: string, enabled: boolean, connectionId?: string) =>
  setPluginEnabled(config, { workspaceId: WS, pluginId, enabled, userId: USER, connectionId });

beforeEach(() => {
  db = createFakeServiceDb();
  // The columns' defaults.
  db.beforeInsert = (table, inserted) => {
    if (table === 'channel_jobs') inserted.status ??= 'pending';
    if (table === 'commerce_sync_jobs') inserted.status ??= 'queued';
  };
  holder.db = db;
  clearPluginPauseCache();
});

describe('a messenger', () => {
  function queued(id: string, jobType: string, payload: Row, patch: Row = {}): void {
    rows('channel_jobs').push({ id, provider: 'telegram', job_type: jobType, workspace_id: WS, integration_id: 'bot', status: 'pending', payload, ...patch });
  }

  it('off cancels what waits, says so on its message, and leaves everything else', async () => {
    channel('bot', 'telegram');
    rows('conversation_messages').push({ id: 'm-1', conversation_id: 'c-1', metadata: { source: 'inbox' } }, { id: 'm-2', conversation_id: 'c-1', metadata: {} });
    queued('reply', 'telegram_outbound_message', { message_id: 'm-1' });
    queued('screen', 'provider_outbound_action', { actions: [] });
    // The provider has this one already: only its report is missing.
    queued('sent', 'telegram_outbound_message', { message_id: 'm-2', [OUTBOUND_SENT]: '2026-01-01T00:00:00Z' });
    queued('inbound', 'telegram_inbound_event', {});
    queued('other bot', 'telegram_outbound_message', { message_id: 'm-2' }, { integration_id: 'another' });

    expect(await turn('telegram', false)).toEqual({ ok: true });

    expect(statusOf('bot')).toBe('disabled');
    expect(await isPluginPaused(config, WS, 'telegram')).toBe(true);
    expect(rows('channel_jobs').map((job) => [job.id, job.status])).toEqual([
      ['reply', 'cancelled'], ['screen', 'cancelled'], ['sent', 'pending'], ['inbound', 'pending'], ['other bot', 'pending'],
    ]);
    expect(row('conversation_messages', 'm-1').metadata).toMatchObject({
      source: 'inbox', channel_delivery: 'failed', channel_delivery_error: 'plugin_paused',
    });
    expect(row('conversation_messages', 'm-2').metadata).toEqual({});
    expect(row('channel_integrations', 'bot')).toMatchObject({ status: 'connected', external_account_id: 'account-bot' });
    expect(rows('plugin_secrets')).toHaveLength(1);
    expect(row('workspace_plugin_installations', 'inst-bot').settings).toEqual({ kept: true });
  });

  it('on brings the bot back and nothing that was cancelled with it', async () => {
    channel('bot', 'telegram');
    queued('reply', 'telegram_outbound_message', { message_id: 'm-1' });
    await turn('telegram', false);
    await turn('telegram', true);
    expect(statusOf('bot')).toBe('installed');
    expect(await isPluginPaused(config, WS, 'telegram')).toBe(false);
    expect(rows('channel_jobs').map((job) => job.status)).toEqual(['cancelled']);
    expect(audit()).toEqual([
      { action: 'plugin.disabled', id: 'inst-bot', user: USER, ws: WS, value: { plugin_id: 'telegram' } },
      { action: 'plugin.enabled', id: 'inst-bot', user: USER, ws: WS, value: { plugin_id: 'telegram' } },
    ]);
  });

  it('a queue that cannot be reached does not undo the switch: the worker refuses what is left', async () => {
    channel('bot', 'telegram');
    db.failing.add('channel_jobs');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(await turn('telegram', false)).toEqual({ ok: true });
    expect(statusOf('bot')).toBe('disabled');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it.each([
    ['never installed', () => undefined],
    ['installed only', () => { installation('inst-bot', 'telegram'); }],
    ['a connect that failed', () => { channel('bot', 'telegram', { status: 'error', external_account_id: null }); }],
    ['disconnected', () => { channel('bot', 'telegram', { status: 'disconnected', external_account_id: null }); }],
  ])('has no switch while nothing is connected (%s)', async (_case, prepare) => {
    prepare();
    for (const enabled of [true, false]) expect(await turn('telegram', enabled)).toEqual({ ok: false, reason: 'not_connected' });
    expect(rows('workspace_plugin_installations').every((r) => r.status === 'installed')).toBe(true);
    expect(audit()).toEqual([]);
  });

  it('removed: the worker is asked to take its webhook off, and what was sent stays', async () => {
    channel('bot', 'telegram');
    rows('plugin_secrets')[0].secret_key = 'telegram_bot_token';
    rows('conversation_messages').push({ id: 'm-1', conversation_id: 'c-1', metadata: {} });
    await removePlugin(config, { workspaceId: WS, pluginId: 'telegram', userId: USER });
    expect(statusOf('bot')).toBe('uninstalled');
    expect(row('channel_integrations', 'bot').status).toBe('disconnected');
    expect(rows('channel_provider_operations')).toMatchObject([{ operation: 'disconnect', integration_id: 'bot' }]);
    expect(rows('conversation_messages')).toHaveLength(1);
    expect(audit().at(-1)).toMatchObject({ action: 'plugin.removed', id: 'inst-bot', user: USER });
  });

  it('never installed: removing it does nothing', async () => {
    await removePlugin(config, { workspaceId: WS, pluginId: 'telegram', userId: USER });
    expect(audit()).toEqual([]);
  });
});

describe('a mailbox', () => {
  const polls = () => jobsOf('mail').filter((job) => job.job_type === 'yahoo_poll_inbox');

  it('off stops its loop; on starts one from where it stopped, however often it is pressed', async () => {
    channel('mail', 'yahoo', { external_account_id: 'team@test.local', metadata: { yahoo_last_uid: 41, yahoo_uid_validity: 3, yahoo_last_spam_uid: 7, yahoo_spam_uid_validity: 5 } });
    rows('channel_jobs').push({ id: 'loop', provider: 'yahoo', job_type: 'yahoo_poll_inbox', workspace_id: WS, integration_id: 'mail', status: 'pending', payload: {} });

    await turn('yahoomail', false);
    expect(polls()).toEqual([]);
    expect(await isPluginPaused(config, WS, 'yahoo')).toBe(true);

    await turn('yahoomail', true);
    await turn('yahoomail', true);
    expect(polls()).toHaveLength(1);
    expect(polls()[0].payload).toEqual({ email_address: 'team@test.local', since_uid: 41, uid_validity: 3, spam_since_uid: 7, spam_uid_validity: 5 });
  });

  it('off cancels a mail that waits, never one that may have left', async () => {
    channel('mail', 'gmail');
    const mail = (id: string, payload: Row) => {
      rows('email_messages').push({ id, workspace_id: WS, delivery_status: 'queued' });
      rows('channel_jobs').push({
        id, provider: 'gmail', job_type: 'gmail_outbound_message', workspace_id: WS, integration_id: 'mail', status: 'pending',
        payload: { email_message_id: id, message_id: '<rfc@test.local>', ...payload },
      });
    };
    mail('waiting', {});
    mail('started', { mail_send_started_at: '2026-01-01T00:00:00Z' });
    await turn('gmail', false);
    expect(row('email_messages', 'waiting')).toMatchObject({ delivery_status: 'failed', delivery_error: 'plugin_paused' });
    expect(row('email_messages', 'started')).toMatchObject({ delivery_status: 'queued' });
    expect(rows('channel_jobs').map((job) => job.status)).toEqual(['cancelled', 'pending']);
  });

  it.each([['gmail', 'gmail'], ['yahoo', 'yahoomail']])('removed for real, switched off or not (%s)', async (provider, pluginId) => {
    channel('mail', provider);
    rows('plugin_secrets')[0].secret_key = `${provider}_refresh_token`;
    await turn(pluginId, false);
    await removePlugin(config, { workspaceId: WS, pluginId, userId: USER });
    expect(statusOf('mail')).toBe('uninstalled');
    expect(row('channel_integrations', 'mail').status).toBe('disconnected');
    expect(rows('plugin_secrets')).toEqual([]);
    expect(audit().map((line) => line.action)).toEqual(['plugin.disabled', 'plugin.removed']);
  });
});

describe('a store plugin with several stores', () => {
  beforeEach(() => {
    store('one', 'opencart');
    store('two', 'opencart');
    store('gone', 'opencart', { revoked_at: '2026-01-01T00:00:00Z' });
    row('workspace_plugin_installations', 'inst-gone').status = 'uninstalled';
    store('theirs', 'opencart', { workspace_id: OTHER });
  });

  it('one store is switched without the others', async () => {
    expect(await turn('opencart', false, 'one')).toEqual({ ok: true });
    expect([statusOf('one'), statusOf('two')]).toEqual(['disabled', 'installed']);
    // The plugin itself is off only when none of its stores is on.
    expect(await isPluginPaused(config, WS, 'opencart')).toBe(false);
    expect([...await pausedInstallationIds(config, WS)]).toEqual(['inst-one']);
    const accounts = (await listPluginAccounts(config, WS)).get('opencart') ?? [];
    expect(accounts.map((account) => [account.label, account.paused])).toEqual([['one.test.local', true], ['two.test.local', false]]);
    expect(audit()).toEqual([
      { action: 'plugin.disabled', id: 'inst-one', user: USER, ws: WS, value: { plugin_id: 'opencart', connection_id: 'one' } },
    ]);
  });

  it('without a store named, all of them are', async () => {
    await turn('opencart', false);
    expect([statusOf('one'), statusOf('two')]).toEqual(['disabled', 'disabled']);
    expect(await isPluginPaused(config, WS, 'opencart')).toBe(true);
    await turn('opencart', true);
    expect([statusOf('one'), statusOf('two')]).toEqual(['installed', 'installed']);
    expect(audit()).toHaveLength(4);
  });

  it('another workspace’s store, a removed one and another plugin’s are all refused', async () => {
    store('shop', 'woocommerce');
    for (const id of ['theirs', 'gone', 'shop', 'nothing']) {
      expect(await turn('opencart', false, id), id).toEqual({ ok: false, reason: 'not_connected' });
    }
    expect(['one', 'two', 'gone', 'theirs', 'shop'].map(statusOf)).toEqual(['installed', 'installed', 'uninstalled', 'installed', 'installed']);
    expect(audit()).toEqual([]);
  });

  it('removed: every store of this workspace, their keys and any row left behind; nobody else’s', async () => {
    row('workspace_plugin_installations', 'inst-gone').status = 'installed';
    for (const secret of rows('plugin_secrets')) secret.secret_key = 'commerce_installation_secret';
    await removePlugin(config, { workspaceId: WS, pluginId: 'opencart', userId: USER });
    expect(['one', 'two', 'gone', 'theirs'].map(statusOf)).toEqual(['uninstalled', 'uninstalled', 'uninstalled', 'installed']);
    expect(rows('commerce_connections').map((r) => [r.id, r.revoked_at !== null])).toEqual([
      ['one', true], ['two', true], ['gone', true], ['theirs', false],
    ]);
    expect(rows('plugin_secrets').map((r) => r.installation_id)).toContain('inst-theirs');
    expect(rows('plugin_secrets').map((r) => r.installation_id)).not.toContain('inst-one');
    expect(audit().filter((line) => line.action === 'plugin.removed').map((line) => line.id)).toEqual(['inst-one', 'inst-two', 'inst-gone']);
  });
});

describe('a store with an index of products', () => {
  it('off forgets its sync; on reads the whole catalogue once', async () => {
    store('shop', 'woocommerce');
    rows('commerce_sync_jobs').push({ id: 'old', workspace_id: WS, connection_id: 'shop', job_type: 'incremental_sync', status: 'queued' });
    await turn('woocommerce', false);
    expect(rows('commerce_sync_jobs')).toEqual([]);
    await turn('woocommerce', true);
    await turn('woocommerce', true);
    expect(rows('commerce_sync_jobs')).toMatchObject([{ connection_id: 'shop', job_type: 'manual_resync' }]);
  });
});

// @vitest-environment node
/**
 * The Plugins section against a database built by the whole migration chain,
 * through the real routes and the real data layer (postgres-only mode):
 *
 *   - who may: the workspace's owner and admins, never the rest of the team;
 *   - the states of the list, decided by what is really connected;
 *   - off: what was waiting to go out is cancelled and its message says so, a
 *     poll loop and a store's sync stop, and everything else is kept;
 *   - on: nothing cancelled is sent after all, exactly one poll loop and one
 *     full sync start;
 *   - remove: a bot's webhook is taken off by the worker, a store's key is
 *     destroyed, and the settings are still there the next time;
 *   - one store of several (OpenCart) is switched on its own;
 *   - the plan's locks, a mailbox without its page, the platform's own switches
 *     and another workspace.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { PluginCatalogItem } from '../../../server/services/plugins/catalog.js';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('plugins: the workspace switches, on the real chain', () => {
  let chain: FullChainDatabase;
  let server: Server;
  let base = '';
  let seal: (installationId: string, key: string) => Promise<unknown>;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];

  let plan = '';
  let ws = '';
  let owner = '';
  let agent = '';
  const tokens = new Map<string, string>();

  async function person(name: string): Promise<string> {
    const id = randomUUID();
    const email = `${name}-${id.slice(0, 6)}@test.local`;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, email, name]);
    await q(`INSERT INTO public.user_credentials (user_id, email_verified_at) VALUES ($1, now())`, [id]);
    const token = randomBytes(32).toString('base64url');
    await q(
      `INSERT INTO public.auth_sessions (user_id, email, token_hash, expires_at) VALUES ($1, $2, $3, now() + interval '1 hour')`,
      [id, email, createHash('sha256').update(token).digest('hex')],
    );
    tokens.set(id, token);
    return id;
  }

  async function workspace(ownerId: string): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Sample', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, ownerId]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [id, ownerId]);
    await q(
      `INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
       VALUES ($1, $2, 'active', 'monthly', 'account', now(), now() + interval '20 days')
       ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active', current_period_end = EXCLUDED.current_period_end`,
      [id, plan],
    );
    return id;
  }

  async function call(method: string, path: string, body?: unknown, as: string = owner): Promise<{ status: number; body: Row }> {
    const res = await fetch(`${base}/api/plugins${path}`, {
      method,
      headers: { 'content-type': 'application/json', ...(tokens.has(as) ? { authorization: `Bearer ${tokens.get(as)}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: (await res.json().catch(() => ({}))) as Row };
  }
  const post = (path: string, body: Row, as?: string) => call('POST', path, { workspace_id: ws, ...body }, as);

  async function plugin(id: string, workspaceId = ws): Promise<PluginCatalogItem> {
    const { status, body } = await call('GET', `/catalog?workspace_id=${workspaceId}`);
    expect(status).toBe(200);
    const found = (body.items as PluginCatalogItem[]).find((item) => item.id === id);
    if (!found) throw new Error(`${id} is not in the list`);
    return found;
  }

  /** A channel as a finished connect leaves it. */
  async function connected(provider: string, account: string, username: string): Promise<{ installation: string; integration: string }> {
    const pluginId = provider === 'yahoo' ? 'yahoomail' : provider;
    const installation = String((await one(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, installed_by, settings) VALUES ($1, $2, $3, '{"welcomeEnabled": false}')
       ON CONFLICT (workspace_id, plugin_id, instance_key) DO UPDATE SET status = 'installed', settings = EXCLUDED.settings RETURNING id`, [ws, pluginId, owner])).id);
    const integration = String((await one(
      `INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, external_account_id, username, display_name, status, webhook_verified_at)
       VALUES ($1, $2, $3, $4, $5, $6, 'Sample', 'connected', now()) RETURNING id`,
      [ws, installation, provider, randomUUID(), account, username])).id);
    await seal(installation, `${provider}_bot_token`);
    return { installation, integration };
  }

  async function store(provider: string, address: string, instance = 'default'): Promise<{ installation: string; connection: string }> {
    const installation = String((await one(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, instance_key, installed_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (workspace_id, plugin_id, instance_key) DO UPDATE SET status = 'installed' RETURNING id`, [ws, provider, instance, owner])).id);
    const connection = String((await one(
      `INSERT INTO public.commerce_connections (workspace_id, installation_id, provider_type, store_id, approved_origin, health)
       VALUES ($1, $2, $3, $4, $4, 'connected') RETURNING id`, [ws, installation, provider, address])).id);
    await seal(installation, 'commerce_installation_secret');
    return { installation, connection };
  }

  const jobs = (integration: string) =>
    q(`SELECT job_type, status, last_error FROM public.channel_jobs WHERE integration_id = $1 ORDER BY created_at`, [integration]);
  const syncs = (connection: string) =>
    q(`SELECT job_type, status FROM public.commerce_sync_jobs WHERE connection_id = $1 ORDER BY created_at`, [connection]);
  const statusOf = async (installation: string) =>
    (await one(`SELECT status FROM public.workspace_plugin_installations WHERE id = $1`, [installation])).status;
  const auditOf = async (installation: string) =>
    (await q(`SELECT action FROM public.audit_logs WHERE entity_id::text = $1 ORDER BY created_at`, [installation])).map((row) => row.action);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `plugins_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      DATABASE_MODE: 'postgres-only',
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      PLUGIN_SECRETS_MASTER_KEY: 'a'.repeat(64),
      CHANNELS_WEBHOOK_SIGNING_KEY: 'b'.repeat(64),
      PUBLIC_CHANNELS_BASE_URL: 'https://channels.test.local',
      APP_BASE_URL: 'http://127.0.0.1:5173',
      GOOGLE_OAUTH_CLIENT_ID: 'client', GOOGLE_OAUTH_CLIENT_SECRET: 'secret',
      GOOGLE_GMAIL_OAUTH_REDIRECT_URI: 'https://api.test.local/api/plugins/gmail/oauth/callback', GMAIL_PUBSUB_TOPIC: 'projects/p/topics/t',
    });
    delete process.env.SELF_HOST_BILLING_MODE;
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    await q(`UPDATE public.plugin_platform_state SET enabled = true, marketplace_visible = true, installable = true, maintenance_mode = false, rollout_status = 'public'`);
    plan = String((await one(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
       VALUES ('Everything', 'everything-x', $1, '{}', $2, true, false, false, 10) RETURNING id`,
      [
        JSON.stringify({ USD: { monthly: 900, yearly: 9000 } }),
        JSON.stringify({ telegram: true, instagram: true, whatsapp: true, x: true, gmail: true, yahoomail: false, email_inbox: true, commerce: true }),
      ])).id);
    owner = await person('owner');
    agent = await person('agent');
    ws = await workspace(owner);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent')`, [ws, agent]);

    const { loadConfig } = await import('../../../server/config.js');
    const { pluginsRouter } = await import('../../../server/routes/plugins.js');
    const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
    const config = loadConfig();
    seal = (installationId, key) => storePluginSecret(config, installationId, key, 'a-credential-of-this-test');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => {
      (req as unknown as { serverConfig: unknown }).serverConfig = config;
      next();
    });
    app.use('/api/plugins', pluginsRouter);
    server = await new Promise<Server>((resolve) => {
      const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
    });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 600_000);

  afterAll(async () => {
    await new Promise((resolve) => (server ? server.close(resolve) : resolve(null)));
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('is for the owner and the admins only', async () => {
    expect((await call('GET', `/catalog?workspace_id=${ws}`, undefined, 'nobody')).status).toBe(401);
    expect((await call('GET', `/catalog?workspace_id=${ws}`, undefined, agent)).status).toBe(403);
    for (const action of ['install', 'enable', 'disable', 'uninstall']) {
      expect((await post(`/${action}`, { plugin_id: 'telegram' }, agent)).status, action).toBe(403);
    }
    expect(await q(`SELECT 1 FROM public.workspace_plugin_installations WHERE workspace_id = $1`, [ws])).toEqual([]);
  });

  it('a set-up that was only started is neither on nor off', async () => {
    expect(await plugin('telegram')).toMatchObject({ state: 'available', installed: false, accounts: [], blockedReason: null });
    expect((await post('/disable', { plugin_id: 'telegram' })).status).toBe(409);
    expect((await post('/install', { plugin_id: 'telegram' })).status).toBe(200);
    expect(await plugin('telegram')).toMatchObject({ state: 'setup', installed: true, accounts: [] });
    expect((await post('/enable', { plugin_id: 'telegram' })).body).toEqual({ error: 'not_connected' });
    // The callback address and verify token for Meta exist before anything is connected.
    expect((await post('/install', { plugin_id: 'whatsapp' })).status).toBe(200);
    expect((await call('GET', `/bot/whatsapp/status?workspace_id=${ws}`)).body.integration).toMatchObject({
      webhookUrl: expect.stringMatching(/^https:\/\/channels\.test\.local\/hooks\/whatsapp\//),
      verifyToken: expect.any(String),
    });
    // A store connects from the shop's own site, never from here.
    expect((await post('/install', { plugin_id: 'woocommerce' })).body).toEqual({ error: 'installed_from_store' });
  });

  it('off cancels what was waiting and keeps the rest; on sends nothing late', async () => {
    const { installation, integration } = await connected('telegram', '700', 'sample_bot');
    expect(await plugin('telegram')).toMatchObject({ state: 'active', accounts: [{ label: '@sample_bot', paused: false, problem: null }] });

    const conversation = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata) VALUES ($1, $2, 'open', $3)`, [
      conversation, ws, JSON.stringify({ channel: 'telegram', channel_integration_id: integration, channel_chat_id: '55' }),
    ]);
    // The reply's delivery is queued by the database itself.
    const message = randomUUID();
    await q(`INSERT INTO public.conversation_messages (id, conversation_id, sender_type, sender_id, body) VALUES ($1, $2, 'agent', $3, 'On its way')`, [message, conversation, owner]);
    expect(await jobs(integration)).toEqual([{ job_type: 'telegram_outbound_message', status: 'pending', last_error: null }]);

    expect((await post('/disable', { plugin_id: 'telegram' })).body).toEqual({ ok: true });
    expect(await statusOf(installation)).toBe('disabled');
    expect(await plugin('telegram')).toMatchObject({ state: 'paused', accounts: [{ paused: true }] });
    expect(await jobs(integration)).toEqual([{ job_type: 'telegram_outbound_message', status: 'cancelled', last_error: 'plugin_paused' }]);
    expect((await one(`SELECT metadata FROM public.conversation_messages WHERE id = $1`, [message])).metadata).toMatchObject({
      channel_delivery: 'failed', channel_delivery_error: 'plugin_paused',
    });
    // The bot, its key and its settings are where they were.
    expect(await one(`SELECT status, external_account_id FROM public.channel_integrations WHERE id = $1`, [integration])).toEqual({ status: 'connected', external_account_id: '700' });
    expect(await q(`SELECT secret_key FROM public.plugin_secrets WHERE installation_id = $1`, [installation])).toHaveLength(1);
    expect((await one(`SELECT settings FROM public.workspace_plugin_installations WHERE id = $1`, [installation])).settings).toEqual({ welcomeEnabled: false });

    expect((await post('/enable', { plugin_id: 'telegram' })).status).toBe(200);
    expect(await plugin('telegram')).toMatchObject({ state: 'active' });
    expect(await jobs(integration)).toEqual([{ job_type: 'telegram_outbound_message', status: 'cancelled', last_error: 'plugin_paused' }]);
    expect(await auditOf(installation)).toEqual(['plugin.installed', 'plugin.disabled', 'plugin.enabled']);
  });

  it('a poll loop stops with the switch and one starts again, however often it is pressed', async () => {
    const { integration } = await connected('x', '900', 'sample');
    await q(`INSERT INTO public.channel_jobs (provider, job_type, workspace_id, integration_id, payload) VALUES ('x', 'x_poll_dm_events', $1, $2, '{"self_user_id": "900"}')`, [ws, integration]);
    const live = async () => (await jobs(integration)).filter((job) => job.status === 'pending');
    await post('/disable', { plugin_id: 'x' });
    expect(await live()).toEqual([]);
    await post('/enable', { plugin_id: 'x' });
    await post('/enable', { plugin_id: 'x' });
    expect(await live()).toHaveLength(1);
  });

  it('a store stops syncing with the switch and reads its catalogue again after', async () => {
    const { installation, connection } = await store('woocommerce', 'https://shop.test.local');
    await q(`INSERT INTO public.commerce_sync_jobs (workspace_id, connection_id, job_type) VALUES ($1, $2, 'incremental_sync')`, [ws, connection]);
    expect(await plugin('woocommerce')).toMatchObject({ state: 'active', accounts: [{ connectionId: connection, label: 'shop.test.local' }] });
    await post('/disable', { plugin_id: 'woocommerce' });
    expect(await plugin('woocommerce')).toMatchObject({ state: 'paused' });
    expect(await syncs(connection)).toEqual([]);
    await post('/enable', { plugin_id: 'woocommerce' });
    await post('/enable', { plugin_id: 'woocommerce' });
    expect(await syncs(connection)).toEqual([{ job_type: 'manual_resync', status: 'queued' }]);

    expect((await post('/uninstall', { plugin_id: 'woocommerce' })).status).toBe(200);
    expect(await statusOf(installation)).toBe('uninstalled');
    expect((await one(`SELECT revoked_at IS NOT NULL AS revoked FROM public.commerce_connections WHERE id = $1`, [connection])).revoked).toBe(true);
    expect(await q(`SELECT 1 FROM public.plugin_secrets WHERE installation_id = $1`, [installation])).toEqual([]);
    expect(await plugin('woocommerce')).toMatchObject({ state: 'available', accounts: [], installed: false });
  });

  it('one OpenCart store is switched without the other', async () => {
    const first = await store('opencart', 'https://one.test.local', 'one');
    const second = await store('opencart', 'https://two.test.local', 'two');
    await post('/disable', { plugin_id: 'opencart', connection_id: first.connection });
    expect([await statusOf(first.installation), await statusOf(second.installation)]).toEqual(['disabled', 'installed']);
    // The plugin works while one of its stores does.
    const item = await plugin('opencart');
    expect(item.state).toBe('active');
    expect(item.accounts.map((account) => [account.label, account.paused]).sort()).toEqual([['one.test.local', true], ['two.test.local', false]]);
    expect((await post('/disable', { plugin_id: 'opencart', connection_id: randomUUID() })).status).toBe(409);
  });

  it('never touches another workspace', async () => {
    const stranger = await person('stranger');
    const theirs = await workspace(stranger);
    const mine = await one(`SELECT id FROM public.commerce_connections WHERE workspace_id = $1 AND revoked_at IS NULL LIMIT 1`, [ws]);
    expect((await post('/disable', { plugin_id: 'opencart' }, stranger)).status).toBe(403);
    // Their own workspace, somebody else's store.
    expect((await call('POST', '/disable', { workspace_id: theirs, plugin_id: 'opencart', connection_id: mine.id }, stranger)).status).toBe(409);
    expect((await one(`SELECT count(*)::int AS n FROM public.commerce_connections WHERE workspace_id = $1 AND revoked_at IS NULL`, [ws])).n).toBe(2);
  });

  it('removing a bot asks the worker to take its webhook off, and keeps the settings for the next time', async () => {
    const { id: installation } = await one(`SELECT id FROM public.workspace_plugin_installations WHERE workspace_id = $1 AND plugin_id = 'telegram'`, [ws]);
    const { id: integration } = await one(`SELECT id FROM public.channel_integrations WHERE installation_id = $1`, [installation]);
    expect((await post('/uninstall', { plugin_id: 'telegram' })).status).toBe(200);
    expect(await statusOf(String(installation))).toBe('uninstalled');
    expect((await one(`SELECT status FROM public.channel_integrations WHERE id = $1`, [integration])).status).toBe('disconnected');
    expect((await jobs(String(integration))).filter((job) => job.job_type === 'provider_operation' && job.status === 'pending')).toHaveLength(1);
    expect(await plugin('telegram')).toMatchObject({ state: 'available', installed: false, accounts: [] });
    expect((await post('/install', { plugin_id: 'telegram' })).status).toBe(200);
    expect((await one(`SELECT settings FROM public.workspace_plugin_installations WHERE id = $1`, [installation])).settings).toEqual({ welcomeEnabled: false });
    expect((await auditOf(String(installation))).at(-2)).toBe('plugin.removed');

    // The activity says what each job was for, and shows no content of any.
    const { items } = (await call('GET', `/logs?workspace_id=${ws}&plugin_id=telegram`)).body as { items: Row[] };
    expect(items.map(({ type, operation, status }) => [type, operation, status])).toEqual([
      ['provider_operation', 'disconnect', 'pending'],
      ['telegram_outbound_message', null, 'cancelled'],
    ]);
    expect(JSON.stringify(items)).not.toContain('On its way');
  });

  /** The plan's keys, as the Super Admin saves them. */
  const planHas = async (keys: Row) => {
    await q(`UPDATE public.billing_plans SET entitlements = entitlements || $2::jsonb WHERE id = $1`, [plan, JSON.stringify(keys)]);
    (await import('../../../server/services/billing/planStops.js')).clearPlanStopCache();
  };
  const locks = async (on: boolean) => {
    await q(`INSERT INTO public.billing_settings (edition, locks_enabled) VALUES ('international', $1)
             ON CONFLICT (edition) DO UPDATE SET locks_enabled = EXCLUDED.locks_enabled`, [on]);
    (await import('../../../server/services/billing/locks/state.js')).clearLockStateCache();
    (await import('../../../server/services/billing/planStops.js')).clearPlanStopCache();
  };

  it('a mailbox is closed with the plan that has no Email Inbox, locks or not, and open again with it', async () => {
    const { loadConfig } = await import('../../../server/config.js');
    const { listThreads } = await import('../../../server/services/email/inbox.js');
    const { channelStopReason } = await import('../../../server/services/plugins/pause.js');
    const config = loadConfig();
    await planHas({ yahoomail: true });
    const { integration } = await connected('yahoo', 'team@test.local', 'team@test.local');
    const [thread] = await q(
      `INSERT INTO public.email_threads (workspace_id, integration_id, provider, external_thread_id, subject, last_message_at) VALUES ($1, $2, 'yahoo', 't-1', 'Hello', now()) RETURNING id`,
      [ws, integration]);
    const inbox = () => listThreads(config, ws, {}, 'yahoo').then(({ threads }) => threads.map(({ id }) => id), (err: { code: string }) => err.code);
    expect([(await plugin('yahoomail')).state, await inbox()]).toEqual(['active', [thread.id]]);

    await locks(false);
    await planHas({ email_inbox: false });
    expect(await plugin('yahoomail')).toMatchObject({ state: 'stopped', planKeys: { channel: 'yahoomail', modules: ['email_inbox'] } });
    expect([await channelStopReason(config, ws, 'yahoo'), await inbox()]).toEqual(['plan_locked', 'email_not_connected']);
    // A client that names no mailbox has always had an empty list for "none is open".
    expect((await listThreads(config, ws)).threads).toEqual([]);

    // Its own key alone, while the locks are off, stops nothing: as with a messenger.
    await planHas({ email_inbox: true, yahoomail: false });
    expect([(await plugin('yahoomail')).state, await channelStopReason(config, ws, 'yahoo'), await inbox()]).toEqual(['active', null, [thread.id]]);
  });

  it('a plugin outside the plan cannot be set up, and stops only while the locks are on', async () => {
    await locks(false);
    await planHas({ x: false, instagram: false });
    expect(await plugin('instagram')).toMatchObject({ state: 'locked', blockedReason: 'plan_locked', planKeys: { channel: 'instagram', modules: [] } });
    expect((await post('/install', { plugin_id: 'instagram' })).body).toMatchObject({ reason: 'plan_locked' });
    expect(await plugin('x')).toMatchObject({ state: 'active', blockedReason: 'plan_locked' });
    await locks(true);
    expect(await plugin('x')).toMatchObject({ state: 'stopped', stopped: true });
    // Off and removal stay possible; only going on again asks the plan.
    expect((await post('/disable', { plugin_id: 'x' })).status).toBe(200);
    expect((await post('/enable', { plugin_id: 'x' })).body).toMatchObject({ reason: 'plan_locked' });
    await locks(false);
    await planHas({ x: true, instagram: true });
    expect((await post('/enable', { plugin_id: 'x' })).status).toBe(200);
  });

  it("the platform's own switches come first, and a hidden plugin stays with whoever has it", async () => {
    await q(`UPDATE public.plugin_platform_state SET maintenance_mode = true WHERE plugin_id = 'instagram'`);
    expect(await plugin('instagram')).toMatchObject({ state: 'maintenance', blockedReason: 'maintenance_mode' });
    await q(`UPDATE public.plugin_platform_state SET marketplace_visible = false WHERE plugin_id IN ('instagram', 'x')`);
    const { body } = await call('GET', `/catalog?workspace_id=${ws}`);
    const ids = (body.items as PluginCatalogItem[]).map((item) => item.id);
    expect(ids).not.toContain('instagram');
    expect(ids).toContain('x');
    // An Iranian messenger is not part of this edition at all.
    expect(ids).not.toContain('bale');
    expect((await post('/install', { plugin_id: 'bale' })).body).toMatchObject({ reason: 'not_available_in_edition' });
  });
});

// @vitest-environment node
/**
 * CONNECTING A MESSENGER, END TO END: the panel's requests, Core, the real
 * Channels Worker and back, against providers that answer as Telegram and
 * Meta do (./channelsStack.ts).
 *
 *  - whatever interrupts a connect (a second press, a disconnect, a refusal,
 *    an outage) leaves either the connection that worked or none at all;
 *  - a bot that is let go never reaches the row again, and an address the
 *    owner entered at Meta is entered only once;
 *  - WhatsApp's number is registered with a PIN that is kept nowhere, and a
 *    step still open at Meta is said, not hidden behind "connected";
 *  - an attempt that connected its account is finished by whoever finds it,
 *    never undone, and one nobody finished is settled without being asked;
 *  - the app's list of commands is the one saved last;
 *  - what the provider refuses arrives as a code the panel has words for.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  CORE_SECRET, onProvider, stackConfig, stackDb, startCore,
  type ProviderAnswer, type ProviderCall, type Row,
} from './channelsStack';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'member', isAdmin: false, role: 'owner' }),
  serverConfigOf: (req: { serverConfig: unknown }) => req.serverConfig,
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkChannelAccess: async () => ({ allowed: true }),
  checkModuleAccess: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPlatformEditionOrNull: async () => 'iran',
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isProviderStopped: async () => false,
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));

const { pluginsRouter } = await import('../../../server/routes/plugins.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting: worker } = await import('../../../worker/channels/index.js');
const { botApiFor } = await import('../../../worker/channels/botApi.js');
const { readPluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { telegramDiagnosticsView } = await import('../../../server/services/channels/telegram/setup.js');
const { settleAbandonedOperations } = await import('../../../server/services/channels/operationFailure.js');
const { claimProviderAccount, createIntegration } = await import('../../../server/services/channels/integrations.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const config = stackConfig as unknown as Parameters<typeof readPluginSecret>[0];

let core: Awaited<ReturnType<typeof startCore>>;
const said: string[] = [];

beforeAll(async () => {
  core = await startCore({ '/api/plugins': pluginsRouter, '/internal/channels': internalChannelsRouter });
});
afterAll(() => core.close());
beforeEach(() => {
  stackDb.reset();
  clearPluginPauseCache();
  said.length = 0;
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void said.push(args.map(String).join(' ')));
  }
  worker.configure({
    sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey,
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

/** Lets the Worker go on with its jobs until the panel has its answer. */
async function drive<T>(request: Promise<T>): Promise<T> {
  let answered = false;
  void request.finally(() => (answered = true)).catch(() => undefined);
  while (!answered) {
    await worker.processBatch();
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return request;
}

const ask = (provider: string, action: string, body: Row = {}) =>
  core.call('POST', `/api/plugins/bot/${provider}/${action}`, { workspace_id: WORKSPACE, ...body });
const status = async (provider: string) =>
  (await core.call('GET', `/api/plugins/bot/${provider}/status?workspace_id=${WORKSPACE}`)).body as Row & { integration: Row };
const internal = async (path: string, body: Row) => {
  const response = await fetch(`${core.url}/internal/channels/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-core-internal-secret': CORE_SECRET },
    body: JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json()) as Row };
};

const row = () => stackDb.rows('channel_integrations')[0];
const slots = () => stackDb.rows('plugin_secrets').map((secret) => secret.secret_key).sort();
const secretOf = (slot: string) => readPluginSecret(config, String(row().installation_id), slot);
const operations = (kind: string) => stackDb.rows('channel_provider_operations').filter((operation) => operation.operation === kind);
const until = (condition: () => boolean) => vi.waitFor(() => { if (!condition()) throw new Error('not yet'); }, { timeout: 4000 });

// ── Telegram and Bale ─────────────────────────────────────────────────

const TOKEN = '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const ROTATED = '111111:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';

/** A Bot API that remembers each bot's webhook. `refuse` answers for a method, once per entry. */
function telegramApi() {
  const webhooks = new Map<string, string>();
  const refuse: Record<string, number[]> = {};
  const before: Record<string, () => Promise<unknown>> = {};
  const calls = onProvider(async ({ url, body }) => {
    const [, token, method] = /^\/bot([^/]+)\/(\w+)$/.exec(url.pathname) ?? [];
    await before[method]?.();
    const code = refuse[method]?.shift();
    if (code) return [code, { ok: false, error_code: code, description: 'refused' }];
    switch (method) {
      case 'getMe':
        return { ok: true, result: { id: Number(token.split(':')[0]), username: 'acme_bot', first_name: 'Acme' } };
      case 'setWebhook':
        webhooks.set(token, String(body.url));
        return { ok: true, result: true };
      case 'deleteWebhook':
        webhooks.delete(token);
        return { ok: true, result: true };
      case 'getWebhookInfo':
        return { ok: true, result: { url: webhooks.get(token) ?? '', pending_update_count: 0 } };
      case 'setMyCommands':
      case 'setMyName':
      case 'setMyDescription':
      case 'setMyShortDescription':
        return { ok: true, result: true };
      default:
        throw new Error(`Telegram: unexpected ${method}`);
    }
  });
  return { webhooks, refuse, before, calls };
}

const connectBot = (token = TOKEN) => drive(ask('telegram', 'connect', { bot_token: token }));

describe('a bot', () => {
  it('is connected, and its status holds what the page needs', async () => {
    const telegram = telegramApi();
    expect(await connectBot()).toMatchObject({ status: 200, body: { ok: true, bot: { id: '111111', username: 'acme_bot' }, setupWarning: null } });
    expect(telegram.webhooks.get(TOKEN)).toBe(`https://channels.example.com/hooks/telegram/${row().public_integration_id}`);
    expect(slots()).toEqual(['telegram_bot_token']);

    const page = await status('telegram');
    expect(page).toMatchObject({ installed: true, hasToken: true, connecting: null, signIn: null });
    expect(page.defaults).toEqual(page.settings);
    expect(page.integration).toMatchObject({ status: 'connected', problem: null, verifyToken: null, managesWebhookExternally: false });
    expect(page.integration).not.toHaveProperty('signatureChecked');
    expect(JSON.stringify(page)).not.toContain(TOKEN);
  });

  it('a second press while it is being connected changes nothing', async () => {
    telegramApi();
    const first = ask('telegram', 'connect', { bot_token: TOKEN });
    await until(() => operations('connect').length === 1);
    expect(await ask('telegram', 'connect', { bot_token: ROTATED })).toMatchObject({ status: 409, body: { reason: 'operation_in_flight' } });
    expect((await status('telegram')).connecting).toEqual({ operationId: operations('connect')[0].id });

    expect((await drive(first)).status).toBe(200);
    expect(await secretOf('telegram_bot_token')).toBe(TOKEN);
  });

  it('a disconnect wins over the connect that is still running', async () => {
    const telegram = telegramApi();
    telegram.before.setWebhook = async () => {
      delete telegram.before.setWebhook;
      expect((await ask('telegram', 'disconnect')).status).toBe(200);
    };
    const answer = await connectBot();

    expect(answer.body).toMatchObject({ error: 'connect_failed', reason: 'operation_abandoned' });
    expect(row()).toMatchObject({ status: 'disconnected', external_account_id: null, last_error_code: null });
    expect(slots()).toEqual([]);
    expect([...telegram.webhooks.keys()]).toEqual([]);
  });

  it.each([
    ['the provider refuses the new token', 'getMe', [401], 'invalid_token'],
    ['its address is not accepted', 'setWebhook', [400], 'set_webhook_failed'],
    ['the provider does not answer', 'getMe', [503], 'provider_unreachable'],
  ])('a replacement that fails because %s leaves the connection as it was', async (_why, method, codes, reason) => {
    const telegram = telegramApi();
    await connectBot();
    const before = { ...row(), updated_at: null };

    telegram.refuse[method] = codes;
    // 424, not 502: Cloudflare answers an origin's 502 with a page of its own.
    expect(await connectBot(ROTATED)).toMatchObject({ status: 424, body: { reason } });
    expect(pluginErrorKeyOf(reason)).not.toBeNull();
    expect({ ...row(), updated_at: null }).toEqual(before);
    expect(slots()).toEqual(['telegram_bot_token']);
    expect(await secretOf('telegram_bot_token')).toBe(TOKEN);
    expect((await status('telegram')).integration).toMatchObject({ status: 'connected', problem: null });
  });

  it('gets another address once it is let go, so a late message of it is refused', async () => {
    const telegram = telegramApi();
    await connectBot();
    const old = row().public_integration_id;
    await ask('telegram', 'disconnect');
    await worker.processBatch();
    expect([...telegram.webhooks.keys()]).toEqual([]);
    expect(slots()).toEqual([]);

    await connectBot();
    expect(row().public_integration_id).not.toBe(old);
    const late = await internal('ingest', { provider: 'telegram', public_integration_id: old, update: { update_id: 1 } });
    expect(late).toMatchObject({ status: 404, body: { error: 'unknown_integration' } });
  });

  it('that was let go is not registered again by a repair that waited until then', async () => {
    const telegram = telegramApi();
    const other = '222222:CCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCCC';
    await connectBot();
    // The Worker is busy: the repair, the disconnect and the next bot wait together.
    const repair = ask('telegram', 'reconnect');
    await until(() => operations('webhook_repair').length === 1);
    await ask('telegram', 'disconnect');
    const next = ask('telegram', 'connect', { bot_token: other });
    await until(() => operations('connect').length === 2);

    expect((await drive(next)).status).toBe(200);
    expect(await repair).toMatchObject({ status: 424, body: { reason: 'operation_abandoned' } });
    expect([...telegram.webhooks.keys()]).toEqual([other]);
    expect(row()).toMatchObject({ status: 'connected', external_account_id: '222222', last_error_code: null });
  });

  it('whose disconnect did not reach the database is still connected, and let go with the next press', async () => {
    telegramApi();
    await connectBot();
    stackDb.outages.push({ table: 'channel_integrations', when: (patch) => patch.status === 'disconnected' });
    expect((await ask('telegram', 'disconnect')).status).toBe(500);
    expect(row()).toMatchObject({ status: 'connected', external_account_id: '111111' });
    expect((await ask('telegram', 'disconnect')).status).toBe(200);
    expect(row()).toMatchObject({ status: 'disconnected', external_account_id: null });
  });

  it('an outage at the provider does not leave its webhook behind', async () => {
    const telegram = telegramApi();
    await connectBot();
    telegram.refuse.deleteWebhook = [502, 502];
    await ask('telegram', 'disconnect');
    for (let run = 0; run < 3; run += 1) await worker.processBatch();
    expect([...telegram.webhooks.keys()]).toEqual([]);
    expect(slots()).toEqual([]);
    expect(row()).toMatchObject({ status: 'disconnected', last_error_code: null });
  });

  it('a provider that never answers does not keep the token here', async () => {
    const telegram = telegramApi();
    await connectBot();
    telegram.refuse.deleteWebhook = Array(9).fill(502);
    await ask('telegram', 'disconnect');
    for (let run = 0; run < 6; run += 1) await worker.processBatch();
    expect(slots()).toEqual([]);
    expect(row()).toMatchObject({ status: 'disconnected', last_error_code: 'webhook_delete_failed' });
    expect(operations('disconnect')[0].status).toBe('succeeded');
  });

  it('a connect nobody finished does not block the next one', async () => {
    telegramApi();
    void ask('telegram', 'connect', { bot_token: TOKEN });
    await until(() => stackDb.rows('channel_jobs').length === 1);
    Object.assign(stackDb.rows('channel_jobs')[0], { status: 'failed', updated_at: new Date(Date.now() - 60_000).toISOString() });
    operations('connect')[0].created_at = new Date(Date.now() - 60_000).toISOString();

    expect((await connectBot(ROTATED)).status).toBe(200);
    expect(operations('connect')[0]).toMatchObject({ status: 'failed', error_code: 'operation_abandoned' });
    expect(await secretOf('telegram_bot_token')).toBe(ROTATED);
  });

  it('a connect nobody finished does not keep its page waiting', async () => {
    telegramApi();
    const leave = async (token: string) => {
      const before = operations('connect').length;
      void ask('telegram', 'connect', { bot_token: token });
      await until(() => operations('connect').length > before && stackDb.rows('channel_jobs').length > before);
      return operations('connect').at(-1)!;
    };
    /** Its job ended without a word, a while ago. */
    const abandon = (operation: Row) => {
      for (const job of stackDb.rows('channel_jobs')) Object.assign(job, { status: 'failed', updated_at: new Date(Date.now() - 60_000).toISOString() });
      operation.created_at = new Date(Date.now() - 60_000).toISOString();
    };
    const answerOf = async (operation: Row) =>
      (await core.call('GET', `/api/plugins/operations/${String(operation.id)}?workspace_id=${WORKSPACE}`)).body;

    // The page is opened again: it does not say "connecting" for good.
    const first = await leave(TOKEN);
    expect((await status('telegram')).connecting).toEqual({ operationId: first.id });
    abandon(first);
    expect((await status('telegram')).connecting).toBeNull();
    expect(slots()).toEqual([]);

    // The page that has waited since is told how it ended.
    const second = await leave(ROTATED);
    expect(await answerOf(second)).toMatchObject({ status: 'pending' });
    abandon(second);
    expect(await answerOf(second)).toMatchObject({ status: 'failed', errorCode: 'operation_abandoned' });
  });

  it('is checked and repaired, and not while nothing is connected', async () => {
    const telegram = telegramApi();
    expect(await ask('telegram', 'diagnostics')).toMatchObject({ status: 404, body: { error: 'not_installed' } });
    await core.call('POST', '/api/plugins/install', { workspace_id: WORKSPACE, plugin_id: 'telegram' });
    expect(await ask('telegram', 'diagnostics')).toMatchObject({ status: 409, body: { error: 'not_connected' } });
    expect(await ask('telegram', 'reconnect')).toMatchObject({ status: 409, body: { error: 'not_connected' } });

    await connectBot();
    telegram.webhooks.set(TOKEN, 'https://somewhere.else.example/hook');
    expect((await drive(ask('telegram', 'diagnostics'))).body).toMatchObject({ probeStatus: 'succeeded', webhookMatches: false, polls: false });
    expect((await drive(ask('telegram', 'reconnect'))).body).toMatchObject({ ok: true });
    expect((await drive(ask('telegram', 'diagnostics'))).body).toMatchObject({ webhookMatches: true });

    telegram.refuse.setWebhook = [401];
    const refused = await drive(ask('telegram', 'reconnect'));
    expect(refused).toMatchObject({ status: 424, body: { reason: 'telegram_401' } });
    expect((await status('telegram')).integration).toMatchObject({ status: 'error', problem: 'telegram_401' });
  });
});

// ── An attempt whose end nobody heard of ──────────────────────────────

/** Its job ended without a word, long enough ago. */
function abandon(operation: Row, minutes = 1): void {
  for (const job of stackDb.rows('channel_jobs')) {
    if (job.status !== 'succeeded') job.status = 'failed';
    job.updated_at = new Date(Date.now() - minutes * 60_000).toISOString();
  }
  operation.created_at = new Date(Date.now() - minutes * 60_000).toISOString();
}

describe('an attempt that connected its account', () => {
  const connected = (telegram: ReturnType<typeof telegramApi>) => {
    expect(row()).toMatchObject({ status: 'connected', external_account_id: '111111', last_error_code: null });
    expect(slots()).toEqual(['telegram_bot_token']);
    expect([...telegram.webhooks.keys()]).toEqual([TOKEN]);
  };

  it.each([
    ['its last write is not answered', { table: 'channel_integrations', when: (patch: Row) => patch.status === 'connected', written: true }],
    ['the attempt cannot be closed', { table: 'channel_provider_operations', when: (patch: Row) => patch.status === 'succeeded' }],
  ])('is finished although %s', async (_why, outage) => {
    const telegram = telegramApi();
    stackDb.outages.push(outage);
    expect(await connectBot()).toMatchObject({ status: 200, body: { ok: true, bot: { id: '111111' } } });
    expect(stackDb.outages).toEqual([]);
    connected(telegram);
    expect(operations('connect')).toMatchObject([{ status: 'succeeded' }]);
  });

  it.each([
    ['by its own page', async () => void (await status('telegram'))],
    ['by the next attempt', async () => void (await connectBot())],
    ['by the timer', async () => expect(await settleAbandonedOperations(config)).toBe(1)],
  ])('is finished %s although Core died before it could', async (_whom, comes) => {
    const telegram = telegramApi();
    await connectBot();
    await until(() => operations('profile_sync').length === 1);
    // As it was in the instant after the row was written.
    const [attempt] = operations('connect');
    Object.assign(attempt, { status: 'running', result: null });
    stackDb.rows('plugin_secrets').push({ ...stackDb.rows('plugin_secrets')[0], id: 'staged', secret_key: 'telegram_bot_token_pending' });
    abandon(attempt, 11);
    await comes();
    connected(telegram);
    expect(attempt).toMatchObject({ status: 'succeeded', result: { bot: { id: '111111', username: 'acme_bot' } } });
  });

  it('claims nothing more once it is over: another run of its job was quicker', async () => {
    const telegram = telegramApi();
    telegram.before.getMe = async () => {
      delete telegram.before.getMe;
      await internal('operation-result', { operation_id: operations('connect')[0].id, status: 'failed', error_code: 'provider_unreachable' });
    };
    expect(await connectBot()).toMatchObject({ status: 424, body: { reason: 'provider_unreachable' } });
    expect(row()).toMatchObject({ status: 'error', external_account_id: null });
    expect([...telegram.webhooks.keys()]).toEqual([]);
  });

  it('is not finished once it was disconnected', async () => {
    telegramApi();
    await connectBot();
    const [attempt] = operations('connect');
    await ask('telegram', 'disconnect');
    Object.assign(attempt, { status: 'running', result: null });
    abandon(attempt, 11);
    await settleAbandonedOperations(config);
    expect(row()).toMatchObject({ status: 'disconnected', external_account_id: null });
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'operation_abandoned' });
  });
});

describe('what nobody finished', () => {
  it('is settled by the timer: the account is free again, and no credential is left', async () => {
    telegramApi();
    void ask('telegram', 'connect', { bot_token: TOKEN });
    await until(() => stackDb.rows('channel_jobs').length === 1);
    row().external_account_id = '111111';
    const [attempt] = operations('connect');

    abandon(attempt, 5);
    expect(await settleAbandonedOperations(config)).toBe(0);
    abandon(attempt, 11);
    expect(await settleAbandonedOperations(config)).toBe(1);
    expect(attempt).toMatchObject({ status: 'failed', error_code: 'operation_abandoned' });
    expect(row()).toMatchObject({ status: 'error', external_account_id: null, last_error_code: 'operation_abandoned' });
    expect(slots()).toEqual([]);
  });

  it('is left alone while a worker may still get to it', async () => {
    telegramApi();
    void ask('telegram', 'connect', { bot_token: TOKEN });
    await until(() => stackDb.rows('channel_jobs').length === 1);
    operations('connect')[0].created_at = new Date(Date.now() - 60 * 60_000).toISOString();
    expect(await settleAbandonedOperations(config)).toBe(0);
    expect((await status('telegram')).connecting).not.toBeNull();
  });

  it('is not settled once its page has ended it and the next attempt has begun', async () => {
    telegramApi();
    for (const provider of ['bale', 'telegram']) {
      void ask(provider, 'connect', { bot_token: TOKEN });
      await until(() => stackDb.rows('channel_jobs').some((job) => job.provider === provider));
    }
    const [first, second] = operations('connect');
    abandon(first, 12);
    abandon(second, 11);
    // While the timer is at the first one, the second one's page ends it; the token staged now is the next attempt's.
    stackDb.outages.push({
      table: 'channel_provider_operations',
      when: (patch) => {
        if (patch.status === 'failed') second.status = 'failed';
        return false;
      },
    });
    expect(await settleAbandonedOperations(config)).toBe(1);
    expect(slots()).toEqual(['telegram_bot_token_pending']);
  });

  it('is said on the page that finds it, in the same answer', async () => {
    telegramApi();
    void ask('telegram', 'connect', { bot_token: TOKEN });
    await until(() => stackDb.rows('channel_jobs').length === 1);
    abandon(operations('connect')[0]);
    expect(await status('telegram')).toMatchObject({ connecting: null, integration: { status: 'error', lastErrorCode: 'operation_abandoned' } });
  });
});

describe('the switch of a messenger', () => {
  const installation = () => stackDb.rows('workspace_plugin_installations')[0];
  const audited = () => stackDb.rows('audit_logs').map((line) => line.action);
  const flip = (action: 'enable' | 'disable') => core.call('POST', `/api/plugins/${action}`, { workspace_id: WORKSPACE, plugin_id: 'telegram' });

  it('is turned on by connecting, and only then', async () => {
    const telegram = telegramApi();
    await connectBot();
    expect(installation().status).toBe('installed');
    expect(audited()).toEqual(['plugin.installed']);

    await flip('disable');
    telegram.refuse.getMe = [401];
    expect((await connectBot(ROTATED)).status).toBe(424);
    expect(installation().status).toBe('disabled');
    expect((await connectBot(ROTATED)).status).toBe(200);
    expect(installation().status).toBe('installed');
    expect(audited()).toEqual(['plugin.installed', 'plugin.disabled', 'plugin.enabled']);
  });

  it('turned off while its token is being replaced stays off', async () => {
    const telegram = telegramApi();
    await connectBot();
    telegram.before.setWebhook = async () => {
      delete telegram.before.setWebhook;
      expect((await flip('disable')).status).toBe(200);
    };
    expect((await connectBot(ROTATED)).status).toBe(200);
    expect(installation().status).toBe('disabled');
    expect(await secretOf('telegram_bot_token')).toBe(ROTATED);
  });
});

it('a new token leaves the times of the connection alone; another connection starts with none', async () => {
  telegramApi();
  await connectBot();
  const since = '2026-01-01T00:00:00.000Z';
  Object.assign(row(), { last_inbound_at: since, last_outbound_at: since, metadata: { ...(row().metadata as Row), connected_at: since } });
  await connectBot(ROTATED);
  expect(row()).toMatchObject({ last_inbound_at: since, last_outbound_at: since, metadata: { connected_at: since } });

  await ask('telegram', 'disconnect');
  await connectBot();
  expect(row()).toMatchObject({ last_inbound_at: null, last_outbound_at: null });
  expect((row().metadata as Row).connected_at).not.toBe(since);
});

describe('whose account it is', () => {
  const X_ID = '1555666777888999111';
  const rounded = String(Number(X_ID));
  const holder = async (provider: string, external_account_id: string | null) => {
    const id = randomUUID();
    await stackDb.client().from('channel_integrations').insert({
      id, installation_id: id, workspace_id: randomUUID(), provider, public_integration_id: id, status: 'connected', external_account_id,
    });
    return stackDb.rows('channel_integrations').find((one) => one.id === id) as Parameters<typeof claimProviderAccount>[1] & Row;
  };

  it('is known by the rounded id of an old connection too', async () => {
    const old = await holder('x', rounded);
    const other = await holder('x', null);
    await expect(claimProviderAccount(config, other, X_ID)).rejects.toThrow(/already connected/);
    // Its own workspace signs in again: the exact id takes the rounded one's place.
    await claimProviderAccount(config, old, X_ID);
    expect(old.external_account_id).toBe(X_ID);
    await expect(claimProviderAccount(config, other, X_ID)).rejects.toThrow(/already connected/);
  });

  it('is not confused with a neighbour where ids are short', async () => {
    await holder('telegram', '111111');
    const other = await holder('telegram', null);
    expect(await claimProviderAccount(config, other, '111112')).toBe('claimed');
  });
});

it('two requests that begin a set-up at once share one row', async () => {
  const input = { workspaceId: WORKSPACE, installationId: randomUUID(), provider: 'whatsapp' };
  const [one, two] = await Promise.all([createIntegration(config, input), createIntegration(config, input)]);
  expect(one).toEqual(two);
  expect(stackDb.rows('channel_integrations')).toHaveLength(1);
});

// ── The profile and the list of commands ──────────────────────────────

describe('the list of commands of a bot', () => {
  const save = (faq: string) =>
    core.call('PUT', '/api/plugins/settings', { workspace_id: WORKSPACE, plugin_id: 'telegram', settings: { commandLocales: { en: { faq } } } });
  /** What Telegram was told, in order. */
  function sent(telegram: ReturnType<typeof telegramApi>) {
    return telegram.calls.filter(({ url }) => url.pathname.endsWith('/setMyCommands'))
      .map(({ body }) => (body.commands as Array<{ command: string; description: string }>).find(({ command }) => command === 'faq')?.description);
  }
  const settle = () => drive(until(() => operations('profile_sync').every(({ status: state }) => state === 'succeeded')));
  /** Core looks every two seconds whether the change before is through: here at once. */
  beforeEach(() => {
    const real = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((run: () => void, ms?: number, ...args: unknown[]) =>
      real(run, ms === 2_000 ? 5 : ms, ...(args as []))) as typeof setTimeout);
  });

  it('is sent once the bot is connected, by the names it has here', async () => {
    const telegram = telegramApi();
    await core.call('POST', '/api/plugins/install', { workspace_id: WORKSPACE, plugin_id: 'telegram' });
    expect((await save('Prices')).status).toBe(200);
    expect(sent(telegram)).toEqual([]);
    await connectBot();
    await until(() => operations('profile_sync').length === 1);
    await settle();
    expect(sent(telegram)).toEqual(['Prices']);
  });

  it('is the last one saved, however quickly', async () => {
    const telegram = telegramApi();
    await connectBot();
    await until(() => operations('profile_sync').length === 1);
    for (const label of ['One', 'Two', 'Three']) expect((await save(label)).status).toBe(200);
    await drive(until(() => sent(telegram).at(-1) === 'Three'));
    await settle();
    // Those who came while one was under way waited together.
    expect(sent(telegram).length).toBeLessThanOrEqual(3);
  });

  it('does not stand in the way of a name saved right after it', async () => {
    const telegram = telegramApi();
    await connectBot();
    await until(() => operations('profile_sync').length === 1);
    expect((await drive(ask('telegram', 'profile', { name: 'Acme support' }))).status).toBe(200);
    expect(telegram.calls.find(({ url }) => url.pathname.endsWith('/setMyName'))?.body).toMatchObject({ name: 'Acme support' });
    // The branding publishes the saved list beside it: the same one.
    expect(new Set(sent(telegram)).size).toBe(1);
  });

  it('and an emptied description is emptied there too', async () => {
    const telegram = telegramApi();
    await connectBot();
    await until(() => operations('profile_sync').length === 1);
    await settle();
    expect((await drive(ask('telegram', 'profile', { short_description: '', description: '' }))).status).toBe(200);
    const told = (method: string) => telegram.calls.filter(({ url }) => url.pathname.endsWith(`/${method}`)).map(({ body }) => body);
    expect(told('setMyShortDescription')).toMatchObject([{ short_description: '' }]);
    expect(told('setMyDescription')).toMatchObject([{ description: '' }]);
    expect(told('setMyName')).toEqual([]);
  });
});

// ── WhatsApp and Instagram ────────────────────────────────────────────

const NUMBER = '100200300400';
const BUSINESS = '500600700800';
const PIN = '739154';
const ACCESS = `EAAG${'x'.repeat(60)}`;
const metaError = (code: number, message = 'refused'): ProviderAnswer => [400, { error: { code, message } }];

const whatsapp = { phone_number_id: NUMBER, business_account_id: BUSINESS, access_token: ACCESS };
const connectNumber = (more: Row = {}) => drive(ask('whatsapp', 'connect', { ...whatsapp, ...more }));

/** Meta as WhatsApp's connect sees it. Each answer can be replaced by path. */
function whatsappApi(number: Row = { platform_type: 'CLOUD_API' }) {
  const answers: Record<string, () => ProviderAnswer> = {
    [`GET ${NUMBER}`]: () => ({ display_phone_number: '+1 631-555-0100', verified_name: 'Acme', code_verification_status: 'VERIFIED', ...number }),
    [`POST ${NUMBER}/register`]: () => {
      number.platform_type = 'CLOUD_API';
      return { success: true };
    },
    [`POST ${BUSINESS}/subscribed_apps`]: () => ({ success: true }),
    [`GET ${BUSINESS}/subscribed_apps`]: () => ({ data: [{ whatsapp_business_api_data: { id: '1' } }] }),
  };
  const calls = onProvider((call) => {
    const answer = answers[nameOf(call)];
    if (!answer) throw new Error(`Meta: unexpected ${nameOf(call)}`);
    return answer();
  });
  return { answers, calls, names: () => calls.map(nameOf) };
}
/** `POST 100200300400/register`: without the version every call names. */
const nameOf = ({ method, url }: ProviderCall) => `${method} ${url.pathname.replace(/^\/v\d+\.0\//, '')}`;

describe('a WhatsApp number', () => {
  it.each([
    ['the account it belongs to is missing', { business_account_id: undefined }],
    ['the account is no number', { business_account_id: 'acme-inc' }],
    ['the PIN is not six digits', { pin: '12345' }],
  ])('is not tried when %s', async (_why, change) => {
    const meta = whatsappApi();
    expect(await ask('whatsapp', 'connect', { ...whatsapp, ...change })).toMatchObject({ status: 400, body: { error: 'invalid_credentials' } });
    expect(meta.calls).toEqual([]);
    expect(stackDb.writes).toEqual([]);
  });

  it('that is registered is connected without a PIN, and its account subscribed', async () => {
    const meta = whatsappApi();
    expect(await connectNumber()).toMatchObject({ status: 200, body: { ok: true, bot: { username: '+1 631-555-0100' }, setupWarning: null } });
    expect(meta.names()).not.toContain(`POST ${NUMBER}/register`);
    expect(meta.names()).toContain(`POST ${BUSINESS}/subscribed_apps`);
    // One version for every call, and the token never in an address.
    expect(new Set(meta.calls.map(({ url }) => url.pathname.split('/')[1])).size).toBe(1);
    expect(meta.calls.every(({ token, url }) => token === ACCESS && !url.href.includes(ACCESS))).toBe(true);
  });

  it('that is not registered asks for a PIN', async () => {
    whatsappApi({ platform_type: 'NOT_APPLICABLE' });
    expect(await connectNumber()).toMatchObject({ status: 424, body: { reason: 'number_not_registered' } });
    expect((await status('whatsapp')).integration).toMatchObject({ status: 'error', lastErrorCode: 'number_not_registered' });
    expect(slots()).toEqual([]);
  });

  it('is registered with the PIN, which is kept nowhere', async () => {
    const meta = whatsappApi({ platform_type: 'NOT_APPLICABLE' });
    const answer = await connectNumber({ pin: PIN });
    expect(answer.status).toBe(200);
    expect(meta.calls.find((call) => nameOf(call) === `POST ${NUMBER}/register`)?.body).toEqual({ messaging_product: 'whatsapp', pin: PIN });

    // Encrypted while the connect ran, and gone with it. In no job, operation, audit row, answer or log line.
    expect(stackDb.writes.filter(({ row: secret }) => secret.secret_key === 'whatsapp_register_pin')).toHaveLength(1);
    expect(slots()).toEqual(['whatsapp_bot_token']);
    expect(stackDb.writes.map(({ table }) => table)).toEqual(expect.arrayContaining(['channel_jobs', 'channel_provider_operations', 'plugin_secrets']));
    const written = JSON.stringify([stackDb.writes.map(({ table, row: { id: _id, ...values } }) => [table, values]), answer.body, await status('whatsapp'), said]);
    expect(written).not.toContain(PIN);
    expect(await secretOf('whatsapp_bot_token')).not.toContain(PIN);
  });

  it.each([
    [133005, 'registration_pin_invalid'],
    [133016, 'registration_rate_limited'],
    [133006, 'number_not_verified'],
    [100, 'registration_failed'],
  ])('that Meta does not register (%i) says why, and the PIN is gone', async (code, reason) => {
    const meta = whatsappApi({ platform_type: 'ON_PREMISE' });
    // Meta's own words can repeat what was sent.
    meta.answers[`POST ${NUMBER}/register`] = () => metaError(code, `Two step verification PIN ${PIN} mismatch`);
    const answer = await connectNumber({ pin: PIN });
    expect(answer).toMatchObject({ status: 424, body: { reason } });
    expect(slots()).toEqual([]);
    expect(JSON.stringify([answer.body, operations('connect'), row(), said])).not.toContain(PIN);
  });

  it('works although Meta did not subscribe its account, and says that this is open until a repair', async () => {
    const meta = whatsappApi();
    const subscribe = meta.answers[`POST ${BUSINESS}/subscribed_apps`];
    meta.answers[`POST ${BUSINESS}/subscribed_apps`] = () => metaError(200);
    expect(await connectNumber()).toMatchObject({ status: 200, body: { ok: true, setupWarning: 'account_not_subscribed' } });
    // The callback address comes first: without it nothing arrives either way.
    expect((await status('whatsapp')).integration.problem).toBe('webhook_not_confirmed');

    const confirmed = await internal('webhook-verified', { provider: 'whatsapp', public_integration_id: row().public_integration_id });
    expect(confirmed.body).toMatchObject({ confirmed: true });
    expect((await status('whatsapp')).integration.problem).toBe('account_not_subscribed');

    await drive(ask('whatsapp', 'reconnect'));
    expect((await status('whatsapp')).integration.problem).toBe('account_not_subscribed');
    meta.answers[`POST ${BUSINESS}/subscribed_apps`] = subscribe;
    expect((await drive(ask('whatsapp', 'reconnect'))).body).toMatchObject({ ok: true });
    expect((await status('whatsapp')).integration.problem).toBeNull();
  });

  it('keeps the address its owner entered at Meta, through a disconnect too', async () => {
    whatsappApi();
    await connectNumber();
    await internal('webhook-verified', { provider: 'whatsapp', public_integration_id: row().public_integration_id });
    const { webhookUrl, verifyToken } = (await status('whatsapp')).integration;
    expect([webhookUrl, verifyToken]).toEqual([expect.stringContaining('/hooks/whatsapp/'), expect.any(String)]);

    await ask('whatsapp', 'disconnect');
    await worker.processBatch();
    expect(slots()).toEqual([]);
    await connectNumber();
    expect((await status('whatsapp')).integration).toMatchObject({ webhookUrl, verifyToken, problem: null });
  });

  it('that is another one has its address confirmed anew: what Meta confirmed was the former’s', async () => {
    const OTHER = '999888777666';
    const meta = whatsappApi();
    meta.answers[`GET ${OTHER}`] = meta.answers[`GET ${NUMBER}`];
    await connectNumber();
    const confirm = () => internal('webhook-verified', { provider: 'whatsapp', public_integration_id: row().public_integration_id });
    await confirm();
    const former = (await status('whatsapp')).integration;
    expect(former.problem).toBeNull();
    await ask('whatsapp', 'disconnect');
    await worker.processBatch();

    expect((await connectNumber({ phone_number_id: OTHER })).status).toBe(200);
    expect((await status('whatsapp')).integration).toMatchObject({ problem: 'webhook_not_confirmed', webhookVerifiedAt: null, lastInboundAt: null });
    await confirm();
    expect((await status('whatsapp')).integration.problem).toBeNull();

    // Entered at Meta before the next one is connected, it counts for that one.
    await ask('whatsapp', 'disconnect');
    await worker.processBatch();
    await confirm();
    expect((await connectNumber()).status).toBe(200);
    expect((await status('whatsapp')).integration).toMatchObject({ problem: null, webhookVerifiedAt: expect.any(String) });
  });

  it('is checked at Meta: registered, subscribed, and whether its messages are signed', async () => {
    const meta = whatsappApi();
    await connectNumber({ app_secret: 'shhh-app-secret' });
    const page = await status('whatsapp');
    expect(page.integration.signatureChecked).toBe(true);
    expect(JSON.stringify(page)).not.toContain('shhh-app-secret');
    expect((await drive(ask('whatsapp', 'diagnostics'))).body).toMatchObject({
      connected: true, managesWebhookExternally: true, probeStatus: 'succeeded', numberRegistered: true, accountSubscribed: true, webhookVerifiedAt: null,
    });

    meta.answers[`GET ${BUSINESS}/subscribed_apps`] = () => ({ data: [] });
    expect((await drive(ask('whatsapp', 'diagnostics'))).body).toMatchObject({ accountSubscribed: false });
    expect((await status('whatsapp')).integration.problem).toBe('webhook_not_confirmed');
    meta.answers[`GET ${NUMBER}`] = () => metaError(190);
    expect((await drive(ask('whatsapp', 'diagnostics'))).body).toMatchObject({ probeStatus: 'failed', probeError: 'whatsapp_190' });
    // Not only in the answer to the button: the plugin is no longer said to work.
    expect((await status('whatsapp')).integration).toMatchObject({ status: 'connected', problem: 'credential_rejected' });
    expect((await drive(ask('whatsapp', 'reconnect'))).body).toMatchObject({ reason: 'whatsapp_190' });
    expect((await status('whatsapp')).integration).toMatchObject({ status: 'error', problem: 'whatsapp_190' });
  });

  it('without an App secret says so, unless the platform has one', async () => {
    whatsappApi();
    await connectNumber();
    expect((await status('whatsapp')).integration.signatureChecked).toBe(false);
    vi.stubEnv('META_APP_SECRET', 'platform-secret');
    expect((await status('whatsapp')).integration.signatureChecked).toBe(true);
  });
});

const ACCOUNT = '17841400000000001';
const PAGE = '222333444555';

/** Meta as Instagram sees it: what the token is decides who may be asked to send. */
function instagramApi(me: ProviderAnswer) {
  const calls = onProvider((call) => {
    const name = nameOf(call);
    if (name === `GET ${ACCOUNT}`) return { username: 'acme', name: 'Acme' };
    if (name === 'GET me') return me;
    if (name.endsWith('/subscribed_apps')) return { success: true };
    if (name.endsWith('/messages')) return { message_id: `mid.${calls.length}` };
    throw new Error(`Meta: unexpected ${name}`);
  });
  return calls;
}
const connectInstagram = (access_token: string) => drive(ask('instagram', 'connect', { ig_account_id: ACCOUNT, access_token }));
const sendOnInstagram = (access_token: string, text: string) =>
  botApiFor('instagram').sendMessage({ token: JSON.stringify({ ig_account_id: ACCOUNT, access_token }), apiRoot: '' }, { chatId: '42', text });

describe('an Instagram account', () => {
  it.each([
    ['of the Page', { id: PAGE, name: 'Acme', instagram_business_account: { id: ACCOUNT } } as ProviderAnswer, PAGE],
    ['of a person or a system user', metaError(100), ACCOUNT],
  ])('with the token %s is subscribed and written from the right account', async (whose, me, sender) => {
    const token = `EAAB${whose.replace(/ /g, '').padEnd(40, 'x')}`;
    const calls = instagramApi(me);
    expect(await connectInstagram(token)).toMatchObject({ status: 200, body: { ok: true, bot: { username: 'acme' } } });
    const subscribed = calls.find((call) => nameOf(call).endsWith('/subscribed_apps'));
    expect(nameOf(subscribed!)).toBe(`POST ${sender}/subscribed_apps`);
    expect(subscribed!.url.searchParams.get('subscribed_fields')).toBe('messages,messaging_postbacks');
    await sendOnInstagram(token, 'Hello');
    expect(nameOf(calls.at(-1)!)).toBe(`POST ${sender}/messages`);
  });

  it('refuses the token of another Page, and one of Instagram Login', async () => {
    instagramApi({ id: PAGE, name: 'Other', instagram_business_account: { id: '17841499999999999' } });
    expect((await connectInstagram(`EAAB${'other'.padEnd(40, 'x')}`)).body.reason).toBe('invalid_credentials');
    expect((await connectInstagram(`IGAA${'y'.repeat(40)}`)).body.reason).toBe('instagram_login_token');
  });

  it('gets a long text in parts of at most 1,000 bytes, in order, with nothing lost', async () => {
    const calls = instagramApi(metaError(100));
    const words = Array.from({ length: 400 }, (_, index) => `سلام${index}`);
    await sendOnInstagram(`EAAB${'long'.padEnd(40, 'x')}`, words.join(' '));
    const parts = calls.filter((call) => nameOf(call).endsWith('/messages')).map(({ body }) => (body.message as Row).text as string);
    expect(parts.length).toBeGreaterThan(3);
    expect(Math.max(...parts.map((part) => Buffer.byteLength(part)))).toBeLessThanOrEqual(1000);
    expect(parts.join(' ').split(' ')).toEqual(words);
  });

  it('gives its customers their names, and a worker from before the names is asked again', async () => {
    const db = stackDb.client();
    await db.from('contacts').insert({ id: 'c-1', workspace_id: WORKSPACE, name: null, metadata: { channel_user_id: '900', channel_first_name: null } });
    const answer = async (result: Row) => {
      const { data } = await db.from('channel_provider_operations').insert({
        workspace_id: WORKSPACE, provider: 'instagram', operation: 'avatar_fetch', status: 'running', request: { contact_id: 'c-1' },
      }).select().single();
      expect((await internal('operation-result', { operation_id: (data as Row).id, status: 'succeeded', result })).status).toBe(200);
      return stackDb.rows('contacts')[0];
    };
    // Not with the next message either: after a while. So is a customer Instagram said nothing of.
    for (const said of [{}, { name: null, username: null }]) {
      await db.from('contacts').update({ metadata: { channel_user_id: '900', channel_first_name: null } }).eq('id', 'c-1');
      const before = await answer({ no_photo: true, ...said });
      expect(before.name).toBeNull();
      expect(before.metadata).not.toHaveProperty('channel_profile_at');
      expect(Date.now() - Date.parse(String((before.metadata as Row).channel_profile_failed_at))).toBeLessThan(60_000);
    }
    expect(await answer({ no_photo: true, name: 'Sara', username: 'sara.k' })).toMatchObject({
      name: 'Sara', metadata: { channel_username: 'sara.k', channel_profile_at: expect.any(String) },
    });
  });
});

// ── X: nothing calls us, so there is no address to compare ────────────

it('a check of X speaks of no address', async () => {
  const [installation_id, public_integration_id] = [randomUUID(), 'pub'];
  const db = stackDb.client();
  await db.from('channel_integrations').insert({ installation_id, public_integration_id, workspace_id: WORKSPACE, provider: 'x', status: 'connected' });
  await db.from('plugin_secrets').insert({ installation_id, secret_key: 'x_bot_token' });
  expect(await telegramDiagnosticsView(config, installation_id, null)).toMatchObject({
    connected: true, polls: true, managesWebhookExternally: false, webhookMatches: false, probeStatus: 'unavailable',
  });
});

// ── What a sender is told ─────────────────────────────────────────────

describe('what the provider refuses while the channel is connected', () => {
  const job = (job_type: string, payload: Row, max_attempts = 1) =>
    stackDb.client().from('channel_jobs').insert({
      provider: 'whatsapp', job_type, workspace_id: WORKSPACE, integration_id: row().id, payload, max_attempts,
    });

  beforeEach(() => {
    const meta = whatsappApi();
    meta.answers[`POST ${NUMBER}/messages`] = () => refusal();
    refusal = () => metaError(190);
    return connectNumber().then(() => internal('webhook-verified', { provider: 'whatsapp', public_integration_id: row().public_integration_id }));
  });
  let refusal: () => ProviderAnswer;

  async function message(): Promise<Row> {
    await stackDb.client().from('conversation_messages').insert({ conversation_id: randomUUID(), metadata: {} });
    return stackDb.rows('conversation_messages').at(-1)!;
  }

  it('a reply carries Meta’s own code, and a withdrawn token shows on the page until one goes out', async () => {
    const lost = await message();
    await job('whatsapp_outbound_message', { chat_id: '4915550001', text: 'Hi', message_id: lost.id });
    await worker.processBatch();
    expect(lost.metadata).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'whatsapp_190' });
    expect((await status('whatsapp')).integration.problem).toBe('credential_rejected');

    refusal = () => ({ messages: [{ id: 'wamid.1' }] });
    const sent = await message();
    await job('whatsapp_outbound_message', { chat_id: '4915550001', text: 'Hi again', message_id: sent.id });
    await worker.processBatch();
    expect(sent.metadata).toMatchObject({ channel_delivery: 'sent' });
    expect((await status('whatsapp')).integration.problem).toBeNull();
  });

  it('one customer who cannot be reached is no problem of the connection', async () => {
    refusal = () => metaError(131047);
    const lost = await message();
    await job('whatsapp_outbound_message', { chat_id: '4915550001', text: 'Hi', message_id: lost.id });
    await worker.processBatch();
    expect(lost.metadata).toMatchObject({ channel_delivery_error: 'whatsapp_131047' });
    expect(pluginErrorKeyOf('whatsapp_131047')).toBe('delivery_failed');
    expect((await status('whatsapp')).integration.problem).toBeNull();
  });

  it('a reply given up after its last try keeps the last reason', async () => {
    refusal = () => [500, { error: { code: 131016, message: 'Service unavailable' } }];
    const lost = await message();
    await job('whatsapp_outbound_message', { chat_id: '4915550001', text: 'Hi', message_id: lost.id }, 2);
    await worker.processBatch();
    expect(lost.metadata).toEqual({});
    await worker.processBatch();
    expect(lost.metadata).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'whatsapp_131016' });
  });

  it('a refused menu shows on the page too, although it has no message of its own', async () => {
    await job('provider_outbound_action', { actions: [{ kind: 'send_message', chat_id: '4915550001', text: 'Menu' }] });
    await worker.processBatch();
    expect((await status('whatsapp')).integration.problem).toBe('credential_rejected');
  });
});

// ── Settings ──────────────────────────────────────────────────────────

describe('a messenger’s settings', () => {
  const save = (plugin_id: string, settings: unknown) =>
    core.call('PUT', '/api/plugins/settings', { workspace_id: WORKSPACE, plugin_id, settings } as Row);
  type Settings = {
    locales: Record<string, Row>; commandLocales: Record<string, Row>; menu: Row; profile: Row; handlingMode: string;
  };

  it('keep every text, language, label and switch that was not part of the save', async () => {
    await core.call('POST', '/api/plugins/install', { workspace_id: WORKSPACE, plugin_id: 'instagram' });
    await save('instagram', { locales: { fa: { welcome: 'خوش آمدید', back: 'برگشت' } }, menu: { faqEnabled: false }, profile: { name: 'Acme' } });
    await save('instagram', { locales: { tr: { welcome: 'Hoş geldiniz' } }, commandLocales: { fa: { faq: 'پرسش‌ها' } }, menu: { guidesEnabled: false } });
    const answer = await save('instagram', { locales: { fa: { back: 'بازگشت به منو' } }, handlingMode: 'ai_first', unknown: { a: 1 } });

    const saved = answer.body.settings as Settings;
    const { defaults, settings } = (await status('instagram')) as unknown as { defaults: Settings; settings: Settings };
    expect(settings).toEqual(saved);
    expect(saved.locales.fa).toEqual({ ...defaults.locales.fa, welcome: 'خوش آمدید', back: 'بازگشت به منو' });
    expect(saved.locales.tr).toEqual({ ...defaults.locales.tr, welcome: 'Hoş geldiniz' });
    expect(saved.locales.en).toEqual(defaults.locales.en);
    expect(saved.commandLocales.fa).toEqual({ ...defaults.commandLocales.fa, faq: 'پرسش‌ها' });
    expect(saved.menu).toEqual({ ...defaults.menu, faqEnabled: false, guidesEnabled: false });
    expect(saved.profile).toEqual({ ...defaults.profile, name: 'Acme' });
    expect(saved.handlingMode).toBe('ai_first');
    expect(saved).not.toHaveProperty('unknown');
  });

  it('are refused in a code: no settings, a plugin without any, and one that is not installed', async () => {
    expect(await save('telegram', 'texts')).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await save('gmail', {})).toMatchObject({ status: 400, body: { error: 'invalid_request' } });
    expect(await save('telegram', {})).toMatchObject({ status: 404, body: { error: 'not_installed' } });
  });
});

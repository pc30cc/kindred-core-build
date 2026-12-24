// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * Disconnecting a channel ends it at the provider too, and connecting it
 * again always works.
 *
 *   - the disconnect uses the credential of a channel that is already marked
 *     disconnected, and destroys it only once the provider's side is done (or
 *     cannot be done);
 *   - a connect asked for before that is over finishes the disconnect first,
 *     in whatever order the worker takes the two, so the old bot never keeps
 *     posting to the channel of the new one;
 *   - a reconnect that fails leaves the channel disconnected.
 *
 * Runs the real Core router, setup and operations services and worker against
 * the in-memory channels database, with a scripted provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';
import { TelegramApiError } from '../../../channels/providers/telegram/client.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));

const provider = vi.hoisted(() => ({
  webhooks: new Map<string, string>(),
  calls: [] as string[],
  sent: [] as string[],
  /** Errors for the next calls of a method, in order. */
  failures: {} as Record<string, Error[]>,
  onSetWebhook: null as null | (() => void),
}));
vi.mock('../../../worker/channels/botApi.js', async (importOriginal) => {
  const step = (method: string, credential: any) => {
    provider.calls.push(`${method} ${credential.token.split(':')[0]}`);
    const failure = provider.failures[method]?.shift();
    if (failure) throw failure;
  };
  return {
    ...(await importOriginal<object>()),
    botApiFor: () => ({
      getMe: async (credential: any) => {
        step('getMe', credential);
        return { id: credential.token.split(':')[0], username: 'bot', firstName: 'Bot' };
      },
      setWebhook: async (credential: any, url: string) => {
        step('setWebhook', credential);
        provider.webhooks.set(credential.token, url);
        provider.onSetWebhook?.();
      },
      getWebhookInfo: async (credential: any) => ({ url: provider.webhooks.get(credential.token) ?? '', pending_update_count: 0 }),
      deleteWebhook: async (credential: any) => {
        step('deleteWebhook', credential);
        provider.webhooks.delete(credential.token);
      },
      sendChatAction: async () => undefined,
      sendMessage: async (_credential: any, input: any) => { provider.sent.push(input.text); return { message_id: 1 }; },
    }),
  };
});

const setup = await import('../../../server/services/channels/telegram/setup.js');
const { readPluginSecret, TELEGRAM_BOT_TOKEN_KEY, TELEGRAM_BOT_TOKEN_PENDING_KEY } = await import('../../../server/services/plugins/secrets.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const TOKEN_A = '111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TOKEN_B = '222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const INSTALLATION = 'inst-1';
const unreachable = () => new TelegramApiError('Telegram transport failure', 0, null, null, true);

describe('disconnecting a channel and connecting it again', () => {
  let core: RunningCore;

  beforeAll(async () => { core = await startCore(internalChannelsRouter); });
  afterAll(async () => { await core.close(); });
  beforeEach(() => {
    db.reset();
    Object.assign(provider, { calls: [], sent: [], failures: {}, onSetWebhook: null });
    provider.webhooks.clear();
    db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: INSTALLATION });
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  const live = () => db.integration(INTEGRATION_ID) as any;
  const liveToken = () => readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY);
  const connect = (token: string) => setup.requestTelegramConnect(config, live(), token);
  const disconnect = () => setup.requestTelegramDisconnect(config, INSTALLATION);
  /** Runs the queue, retries included. */
  async function runWorker(rounds = 1) {
    for (let round = 0; round < rounds; round += 1) {
      for (const job of db.jobs) if (job.status === 'pending') job.available_at = new Date(0).toISOString();
      await __channelsWorkerTesting.processBatch();
    }
  }
  async function connected(token = TOKEN_A) {
    await connect(token);
    await runWorker();
    expect(live()).toMatchObject({ status: 'connected', external_account_id: token.split(':')[0] });
    provider.calls = [];
  }
  const openOperations = () => db.operations.filter((row) => row.status === 'pending' || row.status === 'running');

  it('a disconnect removes the webhook at the provider, then the credential', async () => {
    await connected();
    const { operation } = await disconnect();
    await expect(liveToken()).resolves.toBe(TOKEN_A);
    await runWorker();
    expect(provider.webhooks.size).toBe(0);
    await expect(liveToken()).resolves.toBeNull();
    expect(live()).toMatchObject({ status: 'disconnected', external_account_id: null, last_error_code: null });
    expect(db.operations.find((row) => row.id === operation!.id)?.result).toMatchObject({ webhook_removed: true, webhook_error: null });
  });

  it.each([TOKEN_A, TOKEN_B])('a disconnected channel is connected again (%s)', async (token) => {
    await connected();
    await disconnect();
    await runWorker();
    await connected(token);
    expect([...provider.webhooks.keys()]).toEqual([token]);
    await expect(liveToken()).resolves.toBe(token);
    expect(openOperations()).toEqual([]);
  });

  it.each([
    [TOKEN_A, 'the disconnect first'], [TOKEN_A, 'the connect first'],
    [TOKEN_B, 'the disconnect first'], [TOKEN_B, 'the connect first'],
  ])('a connect asked for before the disconnect was carried out ends connected (%s, the worker takes %s)', async (token, order) => {
    await connected();
    await disconnect();
    await connect(token);
    if (order === 'the connect first') db.jobs.reverse();
    await runWorker();
    expect(live()).toMatchObject({ status: 'connected', external_account_id: token.split(':')[0], last_error_code: null });
    expect([...provider.webhooks.keys()]).toEqual([token]);
    await expect(liveToken()).resolves.toBe(token);
    expect(openOperations()).toEqual([]);
  });

  it('a connect waits for the old bot to be let go of', async () => {
    await connected();
    await disconnect();
    await connect(TOKEN_B);
    db.jobs.reverse();
    provider.failures.deleteWebhook = [unreachable(), unreachable()];
    await runWorker();
    // Still the old bot's webhook, so the new one is not connected beside it.
    expect(provider.calls).not.toContain('setWebhook 222');
    expect(live()).toMatchObject({ status: 'disconnected', external_account_id: null });

    await runWorker();
    expect(provider.webhooks.size).toBe(0);
    await expect(liveToken()).resolves.toBeNull();
    await connected(TOKEN_B);
    expect([...provider.webhooks.keys()]).toEqual([TOKEN_B]);
  });

  it('a disconnect still open when the channel is connected again leaves the new connection alone', async () => {
    await connected();
    const { operation } = await disconnect();
    Object.assign(live(), { status: 'connected', external_account_id: '111' });
    await runWorker();
    expect(provider.webhooks.has(TOKEN_A)).toBe(true);
    await expect(liveToken()).resolves.toBe(TOKEN_A);
    expect(live()).toMatchObject({ status: 'connected', last_error_code: null });
    expect(openOperations().map((row) => row.id)).not.toContain(operation!.id);
  });

  it('a second disconnect does not take the credential the first one needs', async () => {
    await connected();
    const first = await disconnect();
    const second = await disconnect();
    expect(second.operation?.id).toBe(first.operation?.id);
    await expect(liveToken()).resolves.toBe(TOKEN_A);
    await runWorker();
    expect(provider.webhooks.size).toBe(0);
    await expect(liveToken()).resolves.toBeNull();
  });

  it('a provider that cannot be reached for a moment is asked again', async () => {
    await connected();
    provider.failures.deleteWebhook = [unreachable()];
    await disconnect();
    await runWorker();
    await expect(liveToken()).resolves.toBe(TOKEN_A);
    await runWorker();
    expect(provider.webhooks.size).toBe(0);
    await expect(liveToken()).resolves.toBeNull();
    expect(live()).toMatchObject({ status: 'disconnected', last_error_code: null });
  });

  it.each([
    ['it cannot be reached at all', () => Array.from({ length: 5 }, unreachable)],
    ['it refuses the token', () => [new TelegramApiError('Unauthorized', 401, 401, null, false)]],
  ])('the credential goes even when the webhook cannot be removed (%s)', async (_why, failures) => {
    await connected();
    provider.failures.deleteWebhook = failures();
    await disconnect();
    await runWorker(5);
    await expect(liveToken()).resolves.toBeNull();
    expect(live()).toMatchObject({ status: 'disconnected', last_error_code: 'webhook_delete_failed' });
    expect(openOperations()).toEqual([]);
  });

  it('a reconnect takes in what the provider delivers as soon as its webhook is set', async () => {
    await connected();
    await disconnect();
    await runWorker();
    const seen: string[] = [];
    provider.onSetWebhook = () => { seen.push(live().status); };
    await connected(TOKEN_B);
    // Core refuses the messages of a disconnected channel for good.
    expect(seen).toEqual(['pending']);
  });

  it.each(['getMe', 'setWebhook'])('a reconnect that fails at %s leaves the channel disconnected, and the next one works', async (method) => {
    await connected();
    await disconnect();
    await runWorker();
    provider.failures[method] = [new TelegramApiError('Unauthorized', 401, 401, null, false)];
    await connect(TOKEN_B);
    await runWorker();
    expect(live()).toMatchObject({ status: 'disconnected', external_account_id: null });
    expect(live().last_error_code).toBeTruthy();
    await expect(readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_PENDING_KEY)).resolves.toBeNull();
    await connected(TOKEN_B);
  });

  it('a disconnected channel still sends nothing', async () => {
    await connected();
    await disconnect();
    const { error } = await db.client().from('channel_jobs').insert({
      provider: 'telegram', job_type: 'telegram_outbound_message', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID,
      payload: { chat_id: 7, text: 'hello' },
    });
    expect(error).toBeNull();
    db.jobs.reverse();
    await runWorker();
    expect(provider.sent).toEqual([]);
    expect(db.jobs.find((job) => job.job_type === 'telegram_outbound_message')?.last_error).toContain('integration disconnected');
  });
});

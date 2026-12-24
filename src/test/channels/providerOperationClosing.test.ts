// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * A provider operation always ends, and only its own request touches the
 * credential it staged.
 *
 * One operation of a kind may be open per integration (the partial unique
 * index), so one that nothing can finish any more would refuse every later
 * one: no more connects, no more incoming files. Therefore:
 *   - a job that ends as failed closes its operation, whatever made it fail;
 *   - an operation whose job could not be queued is closed at once;
 *   - an open one with no job left to finish it makes way for the next request;
 *   - a second Connect while the first is open is refused before it writes
 *     anything: the staged credential stays the first one's.
 *
 * Runs the real Core router, operations service and worker against the
 * in-memory channels database, with a scripted provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));

const media = vi.hoisted(() => ({ recorded: [] as any[] }));
vi.mock('../../../server/services/channels/telegram/mediaIngest.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordMediaOutcomes: async (_config: unknown, messageId: string, outcomes: unknown) => {
    media.recorded.push({ messageId, outcomes });
  },
}));

const provider = vi.hoisted(() => ({ tokens: [] as string[], webhooks: new Map<string, string>() }));
vi.mock('../../../worker/channels/botApi.js', () => ({
  botApiFor: () => ({
    getMe: async (credential: any) => {
      provider.tokens.push(credential.token);
      return { id: Number(credential.token.split(':')[0]), username: 'bot', firstName: 'Bot' };
    },
    setWebhook: async (credential: any, url: string) => { provider.webhooks.set(credential.token, url); },
    getWebhookInfo: async (credential: any) => ({ url: provider.webhooks.get(credential.token) ?? '', pending_update_count: 0 }),
    deleteWebhook: async (credential: any) => { provider.webhooks.delete(credential.token); },
    setMyCommands: async () => undefined,
  }),
}));

const setup = await import('../../../server/services/channels/telegram/setup.js');
const operations = await import('../../../server/services/channels/operations.js');
const { readPluginSecret, deletePluginSecret, TELEGRAM_BOT_TOKEN_KEY, TELEGRAM_BOT_TOKEN_PENDING_KEY } =
  await import('../../../server/services/plugins/secrets.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const TOKEN_A = '111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA';
const TOKEN_B = '222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB';
const INSTALLATION = 'inst-1';
const MESSAGE_ID = '1b4e28ba-2d11-4ab3-9c5e-0f6a1e2b3c4d';

describe('provider operations always end', () => {
  let core: RunningCore;
  let integration: any;

  beforeAll(async () => { core = await startCore(internalChannelsRouter); });
  afterAll(async () => { await core.close(); });
  beforeEach(() => {
    db.reset();
    media.recorded = [];
    provider.tokens = [];
    provider.webhooks.clear();
    integration = db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: INSTALLATION });
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  const live = () => db.integration(INTEGRATION_ID) as any;
  const operation = (id: string) => db.operations.find((row) => row.id === id);
  const connect = (token: string) => setup.requestTelegramConnect(config, live(), token);
  const runWorker = () => __channelsWorkerTesting.processBatch();
  async function connected() {
    await connect(TOKEN_A);
    await runWorker();
    expect(live().status).toBe('connected');
  }
  /** Moves everything about an operation back in time. */
  function age(id: string, minutes: number) {
    const then = new Date(Date.now() - minutes * 60_000).toISOString();
    operation(id).created_at = then;
    for (const job of db.jobs.filter((row) => row.payload.operation_id === id)) job.updated_at = then;
  }

  it('a second Connect while the first is open is refused and leaves the first one\'s credential alone', async () => {
    const first = await connect(TOKEN_A);
    await expect(connect(TOKEN_B)).rejects.toBeInstanceOf(operations.InFlightOperationError);
    await expect(readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_PENDING_KEY)).resolves.toBe(TOKEN_A);

    await runWorker();
    expect(operation(first.id)).toMatchObject({ status: 'succeeded' });
    expect(live()).toMatchObject({ status: 'connected', external_account_id: '111' });
    await expect(readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY)).resolves.toBe(TOKEN_A);
  });

  it('a connect whose job fails is closed as failed, and the next Connect goes through', async () => {
    const first = await connect(TOKEN_A);
    await deletePluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_PENDING_KEY);
    await runWorker();
    expect(db.jobs[0]).toMatchObject({ status: 'failed' });
    expect(operation(first.id)).toMatchObject({ status: 'failed' });
    expect(operation(first.id).error_message).toContain('credential missing');
    expect(live().status).toBe('error');

    await connect(TOKEN_B);
    await runWorker();
    expect(live()).toMatchObject({ status: 'connected', external_account_id: '222' });
  });

  it.each(['webhook_repair', 'profile_sync'] as const)('a %s whose job fails is closed as failed', async (kind) => {
    await connected();
    const request = kind === 'webhook_repair'
      ? await setup.requestTelegramWebhookRepair(config, INSTALLATION)
      : await setup.requestTelegramProfileSync(config, INSTALLATION, { commands: [] });
    await deletePluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY);
    await runWorker();
    expect(operation(request.id)).toMatchObject({ status: 'failed' });
  });

  it('a file fetch whose job fails says so on the message, and the next file is fetched', async () => {
    await connected();
    const fetchFile = (fileId: string) => operations.requestProviderOperation(config, {
      provider: 'telegram', operation: 'media_fetch', workspaceId: WORKSPACE_ID, integrationId: INTEGRATION_ID, installationId: null,
      request: { message_id: MESSAGE_ID, attachments: [{ file_id: fileId, kind: 'photo' }] },
    });
    const request = await fetchFile('file-1');
    await deletePluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY);
    await runWorker();
    expect(operation(request.id)).toMatchObject({ status: 'failed' });
    expect(media.recorded).toEqual([
      { messageId: MESSAGE_ID, outcomes: [expect.objectContaining({ fileId: 'file-1', kind: 'photo', status: 'failed' })] },
    ]);
    await expect(fetchFile('file-2')).resolves.toMatchObject({ status: 'pending' });
  });

  it('an operation whose job cannot be queued is closed at once, its credential with it', async () => {
    db.failNextInsert = 'channel_jobs';
    await expect(connect(TOKEN_A)).rejects.toThrow(/enqueue failed/);
    expect(db.operations.map((row) => row.status)).toEqual(['failed']);
    await expect(readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_PENDING_KEY)).resolves.toBeNull();
    await expect(connect(TOKEN_A)).resolves.toMatchObject({ status: 'pending' });
  });

  it('a credential that cannot be stored closes the operation, and no job is queued', async () => {
    await expect(setup.requestTelegramConnect({ ...config, pluginSecretsMasterKey: undefined } as any, live(), TOKEN_A))
      .rejects.toMatchObject({ code: 'credential_store_failed' });
    expect(db.operations.map((row) => row.status)).toEqual(['failed']);
    expect(db.jobs).toEqual([]);
  });

  it('an open operation with no job left to finish it makes way for the next request', async () => {
    const first = await connect(TOKEN_A);
    // The job ended, and its worker could not tell Core.
    Object.assign(db.jobs[0], { status: 'failed' });
    operation(first.id).status = 'running';
    // Its report may still be on the way.
    await expect(connect(TOKEN_B)).rejects.toBeInstanceOf(operations.InFlightOperationError);

    age(first.id, 2);
    await connect(TOKEN_B);
    expect(operation(first.id)).toMatchObject({ status: 'failed', error_code: 'operation_abandoned' });
    await runWorker();
    expect(live()).toMatchObject({ status: 'connected', external_account_id: '222' });
  });

  it('an old operation still waiting for the worker keeps its place', async () => {
    const first = await connect(TOKEN_A);
    age(first.id, 24 * 60);
    await expect(connect(TOKEN_B)).rejects.toBeInstanceOf(operations.InFlightOperationError);
    await runWorker();
    expect(operation(first.id)).toMatchObject({ status: 'succeeded' });
  });

  it('a claim left by an attempt that never finished is released when the next one fails', async () => {
    const first = await connect(TOKEN_A);
    Object.assign(db.jobs[0], { status: 'failed' });
    age(first.id, 2);
    live().external_account_id = '111';

    await connect(TOKEN_B);
    await deletePluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_PENDING_KEY);
    await runWorker();
    expect(live()).toMatchObject({ status: 'error', external_account_id: null });
  });

  it.each([true, false])('a channel disconnected while its connect waited stays disconnected (it worked before: %s)', async (worked) => {
    if (worked) await connected();
    const request = await connect(TOKEN_A);
    await setup.requestTelegramDisconnect(config, INSTALLATION);
    await runWorker();
    expect(db.operations.every((row) => row.status !== 'pending' && row.status !== 'running')).toBe(true);
    expect(operation(request.id)).toMatchObject({ status: 'failed' });
    expect(live()).toMatchObject({ status: 'disconnected', external_account_id: null });
    await expect(readPluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY)).resolves.toBeNull();
  });

  it('a channel disconnected while its repair waited stays disconnected', async () => {
    await connected();
    const request = await setup.requestTelegramWebhookRepair(config, INSTALLATION);
    await setup.requestTelegramDisconnect(config, INSTALLATION);
    await deletePluginSecret(config, INSTALLATION, TELEGRAM_BOT_TOKEN_KEY);
    await runWorker();
    expect(operation(request.id).status).toBe('failed');
    expect(live()).toMatchObject({ status: 'disconnected', external_account_id: null });
  });

  it.each([true, false])('a repair that ends after a disconnect leaves the channel disconnected (repaired: %s)', async (repaired) => {
    await connected();
    const request = await setup.requestTelegramWebhookRepair(config, INSTALLATION);
    await setup.requestTelegramDisconnect(config, INSTALLATION);
    await setup.applyWebhookRepairResult(config, operation(request.id) as any, { repaired, webhookUrl: 'https://channels.example.test/hook' });
    expect(live()).toMatchObject({ status: 'disconnected', last_error_code: null });
    expect(operation(request.id).status).toBe(repaired ? 'succeeded' : 'failed');
  });

  it('the job of an operation that has ended does nothing at the provider', async () => {
    const first = await connect(TOKEN_A);
    await operations.completeOperation(config, first.id, { status: 'failed', errorCode: 'operation_abandoned' });
    await runWorker();
    expect(provider.tokens).toEqual([]);
    expect(db.jobs[0]).toMatchObject({ status: 'succeeded' });
  });
});

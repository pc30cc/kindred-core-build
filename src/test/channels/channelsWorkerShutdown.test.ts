// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider test double is intentionally untyped. */
/**
 * Told to stop, the channels worker finishes the job it is on, hands the rest
 * of its batch back at once and without spending their attempts, claims
 * nothing more, and lets the process exit (services/jobs/processShutdown.ts).
 * It used to go on until it was killed: the batch then waited out its lease,
 * and a reply cut off between the send and its mark was sent again.
 *
 * Signals are never sent here: the drains are run directly.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
// Read when the worker's module loads. The heartbeat's table is not part of this
// database, and an idle worker waits a minute, longer than any test.
vi.hoisted(() => {
  process.env.CHANNELS_WORKER_HEARTBEAT = 'off';
  process.env.CHANNELS_POLL_INTERVAL_MS = '60000';
});
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));
vi.mock('../../../server/db/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  dataClientFor: () => db.client(),
}));

const provider = vi.hoisted(() => ({ sent: [] as string[], onSend: null as null | (() => Promise<unknown>) }));
vi.mock('../../../worker/channels/botApi.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botApiFor: () => ({
    sendChatAction: async () => undefined,
    sendMessage: async (_credential: any, input: any) => {
      provider.sent.push(input.text);
      await provider.onSend?.();
      return { message_id: provider.sent.length };
    },
  }),
}));

const { storePluginSecret, TELEGRAM_BOT_TOKEN_KEY } = await import('../../../server/services/plugins/secrets.js');
const { runShutdownDrains } = await import('../../../server/services/jobs/processShutdown.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting, startChannelsWorker } = await import('../../../worker/channels/index.js');

const until = async (ready: () => boolean) => {
  for (let i = 0; i < 400 && !ready(); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
  expect(ready()).toBe(true);
};

describe('the channels worker told to stop', () => {
  let core: RunningCore;

  beforeAll(async () => {
    core = await startCore(internalChannelsRouter);
    vi.stubEnv('SUPABASE_URL', 'http://db');
    vi.stubEnv('SUPABASE_SERVICE_ROLE_KEY', 'k');
    vi.stubEnv('CORE_INTERNAL_BASE_URL', core.url);
    vi.stubEnv('CORE_INTERNAL_SECRET', CORE_SECRET);
    vi.stubEnv('PLUGIN_SECRETS_MASTER_KEY', MASTER_KEY);
  });
  afterAll(async () => {
    await runShutdownDrains(1_000);
    vi.unstubAllEnvs();
    await core.close();
  });
  beforeEach(async () => {
    db.reset();
    Object.assign(provider, { sent: [], onSend: null });
    db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', status: 'connected' });
    await storePluginSecret(config, 'inst-1', TELEGRAM_BOT_TOKEN_KEY, '111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  const reply = (text: string) => db.client().from('channel_jobs').insert({
    provider: 'telegram', job_type: 'telegram_outbound_message', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID, payload: { chat_id: '7', text },
  });

  it('finishes the job it is on and hands the rest back as they were', async () => {
    for (const text of ['one', 'two', 'three']) await reply(text);
    let finish = () => {};
    provider.onSend = () => new Promise<void>((resolve) => { finish = resolve; });
    startChannelsWorker();
    await until(() => provider.sent.length === 1);

    const drained = runShutdownDrains(10_000);
    // At once, not after the job it is on: that one may outlast the process.
    await until(() => db.jobs.filter((job) => job.status === 'pending').length === 2);
    for (const job of db.jobs.filter((row) => row.status === 'pending')) {
      expect(job).toMatchObject({ attempt_count: 0, claim_token: null });
      expect(Date.parse(String(job.available_at))).toBeLessThanOrEqual(Date.now());
    }
    finish();
    await expect(drained).resolves.toEqual({ timedOut: false });
    expect(provider.sent).toEqual(['one']);
    expect(db.jobs.map((job) => job.status).sort()).toEqual(['pending', 'pending', 'succeeded']);
  }, 15_000);

  it('does not sit out its wait for work first', async () => {
    startChannelsWorker();
    await until(() => __channelsWorkerTesting.isCoreAuthReady());
    await new Promise((resolve) => setTimeout(resolve, 100));
    await expect(runShutdownDrains(10_000)).resolves.toEqual({ timedOut: false });
  }, 15_000);

  it('hands back what it was claiming when it was told', async () => {
    await reply('one');
    const client = db.client() as any;
    const claiming = Object.assign(Object.create(client), {
      from: client.from.bind(client),
      rpc: async (fn: string, args: unknown) => {
        const answer = await client.rpc(fn, args);
        if (fn === 'claim_channel_jobs') void __channelsWorkerTesting.stop();
        return answer;
      },
    });
    __channelsWorkerTesting.configure({ sb: claiming, coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
    await __channelsWorkerTesting.processBatch();
    expect(provider.sent).toEqual([]);
    expect(db.jobs[0]).toMatchObject({ status: 'pending', attempt_count: 0, claim_token: null });
  });
});

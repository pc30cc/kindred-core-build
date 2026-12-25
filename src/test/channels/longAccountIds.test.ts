// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * A provider account id is text, whatever its length.
 *
 * X and Instagram ids have 17 to 19 digits, more than a JavaScript number
 * holds: read as one, 1234567890123456789 becomes 1234567890123456800. The id
 * is stored exactly as the provider wrote it, because three things compare it:
 *   - the X poll, which drops the account's own messages by it;
 *   - a token replacement, which is only for the same account;
 *   - the one-workspace-per-account rule.
 *
 * Runs the real Core router and the real worker against the in-memory
 * channels database, with a scripted provider.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));

const inbound = vi.hoisted(() => ({ processed: [] as any[] }));
vi.mock('../../../server/services/channels/inboundProcessing.js', () => ({
  processInboundMessage: async (_config: unknown, message: any) => {
    inbound.processed.push(message);
    return { status: 'processed' };
  },
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isProviderStopped: async () => false,
}));

const X_ID = '1234567890123456789';
const IG_ID = '17841405822304915';
const provider = vi.hoisted(() => ({ accountId: '' as string, dms: [] as any[] }));
vi.mock('../../../worker/channels/botApi.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botApiFor: () => ({
    getMe: async () => ({ id: provider.accountId, username: 'shop', firstName: 'Shop' }),
  }),
}));
vi.mock('../../../channels/providers/x/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // The client answers oldest first.
  pollDmEvents: async () => ({ events: [...provider.dms].reverse(), pages: 1, complete: true }),
}));

const setup = await import('../../../server/services/channels/telegram/setup.js');
const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { botProvider } = await import('../../../shared/channels/botProviders.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { xEventIdAt } = await import('../../../shared/channels/xDmEvent.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const xCredential = (accessToken: string) =>
  JSON.stringify({ api_key: 'key-0123456789', api_secret: 'secret-0123456789', access_token: accessToken, access_token_secret: 'token-secret-0123' });
const igCredential = JSON.stringify({ ig_account_id: IG_ID, access_token: 'EAAtoken1234567890123456789' });

const idOf = (n: string) => String(BigInt(xEventIdAt(Date.now() + 1000)) + BigInt(n));
const dm = (n: string, senderId: string, text: string) => ({
  id: idOf(n), text, senderId, eventType: 'MessageCreate', createdAt: '2026-12-01T10:00:00.000Z',
  dmConversationId: 'dm-1', senderUsername: null, mediaUrls: [],
});

describe('a provider account id longer than a JavaScript number holds', () => {
  let core: RunningCore;

  beforeAll(async () => { core = await startCore(internalChannelsRouter); });
  afterAll(async () => { await core.close(); });
  beforeEach(() => {
    db.reset();
    inbound.processed = [];
    provider.accountId = X_ID;
    provider.dms = [];
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  const integrationOf = (channel: string, extra: Record<string, unknown> = {}) => db.newIntegration({
    id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', provider: channel, ...extra,
  }) as any;

  async function connect(integration: any, credential: string) {
    const operation = await setup.requestTelegramConnect(config, integration, credential);
    await __channelsWorkerTesting.processBatch();
    return db.operations.find((row) => row.id === operation.id);
  }

  it('is stored exactly, and the X poll drops the account\'s own messages', async () => {
    const integration = integrationOf('x');
    expect(await connect(integration, xCredential('user-token'))).toMatchObject({ status: 'succeeded' });
    expect(db.integration(integration.id)!.external_account_id).toBe(X_ID);
    expect(db.jobs.find((job) => job.job_type === 'x_poll_dm_events')!.payload)
      .toEqual({ self_user_id: X_ID, since: expect.stringMatching(/^\d+$/) });

    provider.dms = [dm('2', X_ID, 'our own reply'), dm('1', '42', 'a customer question')];
    await __channelsWorkerTesting.processBatch();
    expect(inbound.processed).toHaveLength(1);
    expect(inbound.processed[0]).toMatchObject({ text: 'a customer question' });
  });

  it.each([
    ['x', X_ID, () => xCredential('another-token')],
    ['instagram', IG_ID, () => igCredential],
  ])('%s: replacing the token of the same account is accepted', async (channel, accountId, credential) => {
    provider.accountId = accountId;
    const integration = integrationOf(channel);
    expect(await connect(integration, credential())).toMatchObject({ status: 'succeeded' });
    expect(await connect(db.integration(integration.id), credential())).toMatchObject({ status: 'succeeded', error_code: null });
    expect(db.integration(integration.id)!.external_account_id).toBe(accountId);
  });

  it.each([
    ['x', X_ID, () => xCredential('another-token')],
    ['instagram', IG_ID, () => igCredential],
  ])('%s: a token replacement puts right an id an earlier build stored rounded', async (channel, accountId, credential) => {
    provider.accountId = accountId;
    const integration = integrationOf(channel);
    await connect(integration, credential());
    db.integration(integration.id)!.external_account_id = String(Number(accountId));
    expect(await connect(db.integration(integration.id), credential())).toMatchObject({ status: 'succeeded' });
    expect(db.integration(integration.id)!.external_account_id).toBe(accountId);
  });

  it('a running X poll seeded with the rounded id goes on with the exact one', async () => {
    const integration = integrationOf('x');
    await connect(integration, xCredential(`${X_ID}-abcdefghijklmnop`));
    db.integration(integration.id)!.external_account_id = String(Number(X_ID));
    db.jobs.find((job) => job.job_type === 'x_poll_dm_events')!.payload = { self_user_id: String(Number(X_ID)) };

    provider.dms = [dm('2', X_ID, 'our own reply'), dm('1', '42', 'a customer question')];
    await __channelsWorkerTesting.processBatch();
    expect(inbound.processed.map((message) => message.text)).toEqual(['a customer question']);
    expect(db.jobs.filter((job) => job.job_type === 'x_poll_dm_events' && job.status === 'pending').map((job) => job.payload))
      .toEqual([{ self_user_id: X_ID, since: provider.dms[0].id }]);
    expect(db.integration(integration.id)!.external_account_id).toBe(X_ID);
  });

  it('a credential the poll cannot read does not end the loop', async () => {
    const integration = integrationOf('x');
    await connect(integration, xCredential(`${X_ID}-abcdefghijklmnop`));
    await storePluginSecret(config, 'inst-1', botProvider('x').secretKeys.live, 'not a credential envelope');
    await __channelsWorkerTesting.processBatch();
    expect(db.jobs.filter((job) => job.job_type === 'x_poll_dm_events' && job.status === 'pending').map((job) => job.payload))
      .toEqual([{ self_user_id: X_ID, since: expect.stringMatching(/^\d+$/), failures: 1 }]);
  });

  it('a connect that reports no account id is refused', async () => {
    provider.accountId = '';
    const integration = integrationOf('x');
    expect(await connect(integration, xCredential('user-token'))).toMatchObject({ status: 'failed' });
    expect(db.integration(integration.id)!.status).not.toBe('connected');
  });
});

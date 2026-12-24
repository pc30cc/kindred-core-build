// @vitest-environment node
/**
 * A Yahoo mailbox whose grant Yahoo no longer honours is shown as needing a
 * reconnect, and its poll loop ends there. It used to stay `connected` with
 * nothing coming in, and asked Yahoo again every 75 seconds for good.
 *
 * Runs the real worker, Yahoo token client and Core router; Yahoo's token
 * endpoint and IMAP are doubles.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));
vi.mock('../../../channels/mail/yahoo/client.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../channels/mail/yahoo/client.js')>()),
  pollYahooInbox: async () => ({ messages: [], lastUid: null, spam: null }),
}));

const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');
const { createYahooAdapter } = await import('../../../channels/mail/yahoo/client.js');
const { YAHOO_REFRESH_TOKEN_KEY } = await import('../../../shared/channels/yahooKeys.js');

const REFUSED = { error: 'invalid_grant', error_description: 'Token has been revoked' };
const answer = { status: 200, body: {} as object, before: async () => {} };
const realFetch = globalThis.fetch;

describe('a Yahoo grant that was taken back', () => {
  let core: RunningCore;

  beforeAll(async () => {
    core = await startCore(internalChannelsRouter);
    vi.stubEnv('YAHOO_OAUTH_CLIENT_ID', 'client');
    vi.stubEnv('YAHOO_OAUTH_CLIENT_SECRET', 'secret');
    vi.stubEnv('YAHOO_OAUTH_REDIRECT_URI', 'https://api.example.test/callback');
    vi.stubGlobal('fetch', async (input: string | URL | Request, init?: RequestInit) => {
      if (!String(input).includes('login.yahoo.com')) return realFetch(input, init);
      await answer.before();
      return new Response(JSON.stringify(answer.body), { status: answer.status, headers: { 'content-type': 'application/json' } });
    });
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    await core.close();
  });

  beforeEach(async () => {
    db.reset();
    Object.assign(answer, { status: 200, body: { access_token: 'access', expires_in: 3600 }, before: async () => {} });
    db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', provider: 'yahoo', status: 'connected' });
    await storePluginSecret(config, 'inst-1', YAHOO_REFRESH_TOKEN_KEY, 'refresh-1');
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
    await db.client().from('channel_jobs').insert({
      provider: 'yahoo', job_type: 'yahoo_poll_inbox', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID,
      payload: { email_address: 'box@example.com', since_uid: 5 },
    });
  });

  const mailbox = () => db.integration(INTEGRATION_ID);
  const waiting = () => db.jobs.filter((job) => job.job_type === 'yahoo_poll_inbox' && job.status === 'pending');

  it.each([
    [400, REFUSED],
    [401, REFUSED],
    [400, { error: 'INVALID_REFRESH_TOKEN', error_description: 'Invalid refresh token' }],
  ])('is shown on the mailbox, and nothing polls it any more (%i %o)', async (status, body) => {
    Object.assign(answer, { status, body });
    await __channelsWorkerTesting.processBatch();
    expect(mailbox()).toMatchObject({ status: 'error', last_error_code: 'yahoo_token_revoked' });
    expect(mailbox()?.last_error_at).toBeTruthy();
    expect(waiting()).toEqual([]);
  });

  it.each([
    [500, {}],
    [429, {}],
    [400, { error: 'temporarily_unavailable' }],
    [401, { error: 'invalid_client' }],
  ])('any other failure keeps the mailbox connected and the loop going (%i %o)', async (status, body) => {
    Object.assign(answer, { status, body });
    await __channelsWorkerTesting.processBatch();
    expect(mailbox()).toMatchObject({ status: 'connected' });
    expect(waiting()).toHaveLength(1);
  });

  it('is not said of a mailbox connected again meanwhile', async () => {
    Object.assign(answer, {
      status: 400,
      body: REFUSED,
      before: () => storePluginSecret(config, 'inst-1', YAHOO_REFRESH_TOKEN_KEY, 'refresh-2'),
    });
    await __channelsWorkerTesting.processBatch();
    expect(mailbox()).toMatchObject({ status: 'connected' });
    expect(waiting()).toHaveLength(1);
  });

  it('goes on polling while Core cannot take the news', async () => {
    Object.assign(answer, { status: 400, body: REFUSED });
    // A Core from before the route, seen by the worker as a missing one.
    const older = await startCore((await import('express')).default.Router()
      .post('/yahoo/grant-revoked', (_req, res) => { res.status(404).json({ error: 'Not found' }); })
      .use(internalChannelsRouter));
    try {
      __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: older.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
      await __channelsWorkerTesting.processBatch();
      expect(mailbox()).toMatchObject({ status: 'connected' });
      expect(waiting()).toHaveLength(1);
    } finally {
      await older.close();
    }
  });

  it('leaves a disconnected mailbox disconnected', async () => {
    Object.assign(answer, {
      status: 400,
      body: REFUSED,
      before: async () => { Object.assign(mailbox()!, { status: 'disconnected' }); },
    });
    await __channelsWorkerTesting.processBatch();
    expect(mailbox()).toMatchObject({ status: 'disconnected' });
    expect(waiting()).toEqual([]);
  });

  it('is named by the token client', async () => {
    Object.assign(answer, { status: 400, body: REFUSED });
    const adapter = createYahooAdapter({ clientId: 'client', clientSecret: 'secret', redirectUri: 'https://api.example.test/callback' });
    await expect(adapter.refreshAccessToken('refresh-1')).rejects.toMatchObject({ code: 'yahoo_token_revoked' });
  });
});

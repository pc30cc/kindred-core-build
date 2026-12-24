// @vitest-environment node
/**
 * A YAHOO MAILBOX, END TO END: the sign-in, Core, the real Channels Worker and
 * back (./channelsStack.ts). Yahoo's sign-in answers as its documentation
 * says; its IMAP and SMTP are doubles.
 *
 *  - an access Yahoo took back is said once and asked for no more, until the
 *    owner signs in again or switches it on;
 *  - an outage that passes is nobody's to know, one that lasts is a remark,
 *    and the mailbox goes on working;
 *  - whatever happens the reading goes on from the same mark;
 *  - each mailbox keeps its own emails, however often they are exchanged.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, stackConfig, stackDb, startCore, type Row } from './channelsStack';

const OWNER = 'member-owner';
const stop = vi.hoisted(() => ({ plan: false }));
const yahoo = vi.hoisted(() => ({
  /** What the next looks answer; the last one stays. */
  looks: [] as Array<Error | { lastUid: number }>,
  asked: [] as Array<{ address: string; sinceUid: number | null }>,
  sent: 0,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: stackDb.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireUser: async () => OWNER,
  authorizeWorkspaceAccess: async () => ({ userId: OWNER, isAdmin: false, role: 'owner' }),
  serverConfigOf: (req: { serverConfig: unknown }) => req.serverConfig,
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  checkChannelAccess: async () => ({ allowed: true }),
  checkModuleAccess: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isProviderStopped: async () => stop.plan,
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));
vi.mock('../../../channels/mail/yahoo/client.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  pollYahooInbox: async (address: string, _token: string, { sinceUid = null }: { sinceUid?: number | null }) => {
    yahoo.asked.push({ address, sinceUid });
    const look = yahoo.looks.length > 1 ? yahoo.looks.shift()! : yahoo.looks[0];
    if (look instanceof Error) throw look;
    return { messages: [], lastUid: look?.lastUid ?? sinceUid, spam: null };
  },
  sendViaYahooSmtp: async () => void (yahoo.sent += 1),
}));

vi.stubEnv('YAHOO_OAUTH_CLIENT_ID', 'client');
vi.stubEnv('YAHOO_OAUTH_CLIENT_SECRET', 'secret');
vi.stubEnv('YAHOO_OAUTH_REDIRECT_URI', 'https://api.example.com/api/plugins/yahoo/oauth/callback');

const { pluginsRouter } = await import('../../../server/routes/plugins.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting: worker } = await import('../../../worker/channels/index.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const A = 'support@test.local';
const B = 'sales@test.local';

/** Yahoo's sign-in: the code is the address, a refresh token works until it is in `withdrawn`. */
const withdrawn = new Set<string>();
let answering = 200;
function startYahoo(): void {
  const local = globalThis.fetch;
  const answer = (status: number, body: Row) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return local(input, init);
    if (url.hostname !== 'api.login.yahoo.com') throw new Error(`unexpected host ${url.hostname}`);
    if (answering !== 200) return answer(answering, { error: 'server_error' });
    if (url.pathname.endsWith('/userinfo')) {
      return answer(200, { email: String(new Headers(init.headers).get('authorization')).replace('Bearer access of ', '') });
    }
    const form = new URLSearchParams(String(init.body));
    const refresh = form.get('refresh_token');
    const code = form.get('code');
    if ((refresh && withdrawn.has(refresh)) || code === 'spent') return answer(400, { error: 'invalid_grant' });
    const address = refresh ? refresh.split(' ')[0] : code!;
    return answer(200, { access_token: `access of ${address}`, expires_in: 3600, ...(refresh ? {} : { refresh_token: `${address} ${stackDb.writes.length}` }) });
  });
}

let core: Awaited<ReturnType<typeof startCore>>;
beforeAll(async () => {
  core = await startCore({ '/api/plugins': pluginsRouter, '/internal/channels': internalChannelsRouter });
});
afterAll(() => core.close());
beforeEach(() => {
  stackDb.reset();
  stackDb.tables.platform_domains = [{ id: '1', app_base_url: 'https://app.example.com' }];
  stackDb.tables.workspaces = [{ id: WORKSPACE, slug: 'acme' }];
  clearPluginPauseCache();
  withdrawn.clear();
  answering = 200;
  stop.plan = false;
  Object.assign(yahoo, { looks: [{ lastUid: 10 }], asked: [], sent: 0 });
  for (const level of ['log', 'info', 'warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
  startYahoo();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const post = (path: string, body: Row = {}) => core.call('POST', `/api/plugins/${path}`, { workspace_id: WORKSPACE, ...body });
async function startSignIn(): Promise<string> {
  const { body } = await post('yahoo/oauth/start', { return_to: 'plugins' });
  return new URL(String(body.url)).searchParams.get('state')!;
}
const signIn = async (address: string) => post('yahoo/oauth/complete', { code: address, state: await startSignIn() });

const rows = () => stackDb.rows('channel_integrations');
const rowOf = (address: string) => rows().find((row) => row.username === address)!;
const waiting = () => stackDb.rows('channel_jobs').filter((job) => job.job_type === 'yahoo_poll_inbox' && job.status === 'pending');
const refreshTokenOf = (address: string) => `${address} `;
/** Yahoo takes back every access it gave for the address. */
const withdraw = (address: string) => {
  for (let write = 0; write < 400; write += 1) withdrawn.add(refreshTokenOf(address) + write);
};
const look = () => worker.processBatch();
const inMinutes = (job: Row) => (Date.parse(String(job.available_at)) - Date.now()) / 60_000;

describe('the access', () => {
  it('that Yahoo took back is said, and asked for no more until the owner signs in again', async () => {
    expect((await signIn(A)).status).toBe(200);
    await look();
    expect(waiting()).toMatchObject([{ payload: { email_address: A, since_uid: 10 } }]);

    withdraw(A);
    await look();
    expect(rowOf(A)).toMatchObject({ status: 'error', last_error_code: 'yahoo_token_revoked', external_account_id: A });
    expect(waiting()).toEqual([]);

    withdrawn.clear();
    expect((await signIn(A)).status).toBe(200);
    expect(rows()).toHaveLength(1);
    expect(rowOf(A)).toMatchObject({ status: 'connected', last_error_code: null });
    // From where it stopped: what came meanwhile is read.
    expect(waiting()).toMatchObject([{ payload: { email_address: A, since_uid: 10 } }]);
  });

  it('is tried once more when the mailbox is switched off and on', async () => {
    await signIn(A);
    await look();
    withdraw(A);
    await look();
    withdrawn.clear();
    await post('disable', { plugin_id: 'yahoomail' });
    expect((await post('enable', { plugin_id: 'yahoomail' })).status).toBe(200);
    expect(waiting()).toHaveLength(1);
    await look();
    expect(rowOf(A)).toMatchObject({ status: 'connected', last_error_code: null });
  });

  it('that is gone fails a reply at once, with its reason', async () => {
    await signIn(A);
    for (const job of waiting()) job.status = 'cancelled';
    withdraw(A);
    const message = { id: '22222222-2222-4222-8222-222222222222', delivery_status: 'queued', delivery_error: null };
    stackDb.tables.email_messages = [message];
    await stackDb.client().from('channel_jobs').insert({
      provider: 'yahoo', job_type: 'yahoo_outbound_message', workspace_id: WORKSPACE, integration_id: rowOf(A).id, max_attempts: 3,
      payload: { email_message_id: message.id, from_email: A, to: ['customer@test.local'], subject: 'Hello', text_body: 'Hi' },
    });
    await look();
    expect(stackDb.rows('email_messages')[0]).toMatchObject({ delivery_status: 'failed', delivery_error: expect.stringMatching(/^yahoo_token_revoked/) });
    expect(rowOf(A)).toMatchObject({ status: 'error', last_error_code: 'yahoo_token_revoked' });
    expect(yahoo.sent).toBe(0);
  });

  it('is not mistaken for gone when the code of a sign-in is spent', async () => {
    const answer = await post('yahoo/oauth/complete', { code: 'spent', state: await startSignIn() });
    expect(answer).toMatchObject({ status: 401, body: { error: 'yahoo_invalid_state' } });
    expect(rows()).toEqual([]);
  });
});

describe('an outage', () => {
  it('that passes is nobody’s to know; one that lasts is a remark, and is over with the first good look', async () => {
    await signIn(A);
    await look();
    yahoo.looks = [new Error('connection reset')];
    // Less and less often, and at least every ten minutes.
    for (const [index, minutes] of [1.25, 2.5, 5, 10, 10].entries()) {
      const run = index + 1;
      await look();
      expect(inMinutes(waiting()[0])).toBeCloseTo(minutes, 1);
      expect(rowOf(A)).toMatchObject({ status: 'connected', last_error_code: run < 4 ? null : 'yahoo_poll_failed' });
      expect(waiting()).toMatchObject([{ payload: { since_uid: 10, failures: run } }]);
    }

    yahoo.looks = [{ lastUid: 12 }];
    await look();
    expect(rowOf(A)).toMatchObject({ status: 'connected', last_error_code: null });
    expect(waiting()[0].payload).toEqual({ email_address: A, since_uid: 12, uid_validity: null, spam_since_uid: null, spam_uid_validity: null });
  });

  it('of Yahoo’s sign-in is one as well', async () => {
    await signIn(A);
    answering = 503;
    await look();
    expect(rowOf(A)).toMatchObject({ status: 'connected', last_error_code: null });
    expect(waiting()).toMatchObject([{ payload: { failures: 1 } }]);
  });

  it('of our own Core keeps the job until it is back, however long', async () => {
    await signIn(A);
    worker.configure({ sb: stackDb.client(), coreBaseUrl: 'http://127.0.0.1:1', coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
    for (let run = 0; run < 12; run += 1) await look();
    expect(waiting()).toHaveLength(1);
    worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
    await look();
    expect(waiting()).toMatchObject([{ payload: { since_uid: 10 } }]);
  });
});

it('is looked at every ten minutes while the plan does not have it, so that it goes on where it stopped', async () => {
  await signIn(A);
  stop.plan = true;
  await look();
  expect(waiting()).toHaveLength(1);
  expect(inMinutes(waiting()[0])).toBeCloseTo(10, 0);
});

describe('another mailbox', () => {
  it('has a row of its own, so the first one’s emails do not show in it and are there when it is back', async () => {
    await signIn(A);
    await look();
    await post('yahoo/disconnect');
    expect(rowOf(A)).toMatchObject({ status: 'disconnected', external_account_id: null });

    await signIn(B);
    expect(rows()).toHaveLength(2);
    // The new one is read from its own newest mail, not from the other one's mark.
    expect(waiting()).toMatchObject([{ integration_id: rowOf(B).id, payload: { email_address: B, since_uid: null } }]);
    expect((await core.call('GET', `/api/plugins/yahoo/connection?workspace_id=${WORKSPACE}`)).body.connection).toMatchObject({ connected: true, emailAddress: B });

    const [a, b] = [rowOf(A).id, rowOf(B).id];
    await post('yahoo/disconnect');
    await signIn(A.toUpperCase().replace('TEST.LOCAL', 'test.local'));
    expect(rows().map((row) => row.id).sort()).toEqual([a, b].sort());
    expect(rows().find((row) => row.id === a)).toMatchObject({ status: 'connected' });
  });

  it('signed in while the first is connected takes its place', async () => {
    await signIn(A);
    await signIn(B);
    expect(rowOf(A)).toMatchObject({ status: 'disconnected', external_account_id: null });
    expect(rowOf(B)).toMatchObject({ status: 'connected', external_account_id: B });
    expect(waiting()).toMatchObject([{ integration_id: rowOf(B).id }]);
    // One credential, and it is the new one's.
    expect(stackDb.rows('plugin_secrets')).toHaveLength(1);
    await look();
    expect(yahoo.asked).toEqual([{ address: B, sinceUid: null }]);
  });

  it('may have the address in the same step in which this one is let go, so a disconnect that is cut short never keeps it', async () => {
    await signIn(A);
    await signIn(B);
    await post('yahoo/disconnect');
    expect(rows()).toMatchObject([{ status: 'disconnected' }, { status: 'disconnected' }]);
    expect(stackDb.writes.filter(({ table, row }) => table === 'channel_integrations' && row.status === 'disconnected' && row.external_account_id)).toEqual([]);
  });

  it('that another workspace holds leaves the connected one as it is', async () => {
    await signIn(A);
    await stackDb.client().from('channel_integrations').insert({
      workspace_id: 'other', installation_id: 'other', provider: 'yahoo', public_integration_id: 'p', status: 'connected', external_account_id: B, username: B,
    });
    expect((await signIn(B)).body.error).toBe('yahoo_account_already_connected');
    expect(rowOf(A)).toMatchObject({ status: 'connected', external_account_id: A });
    expect(waiting()).toMatchObject([{ integration_id: rowOf(A).id }]);
  });
});

it('a consent that comes back late or twice returns to the workspace it was started in', async () => {
  const state = await startSignIn();
  const backTo = async () => {
    const response = await fetch(`${core.url}/api/plugins/yahoo/oauth/callback?code=${A}&state=${state}`, { redirect: 'manual' });
    return response.headers.get('location');
  };
  expect(await backTo()).toBe(`https://app.example.com/acme/plugins/yahoomail?${new URLSearchParams({ mail_oauth: 'yahoo', state, code: A })}`);
  await post('yahoo/oauth/complete', { code: A, state });
  expect(await backTo()).toBe('https://app.example.com/acme/plugins/yahoomail?yahoo=error&reason=yahoo_invalid_state');
  stackDb.rows('channel_oauth_states')[0].consumed_at = null;
  stackDb.rows('channel_oauth_states')[0].expires_at = new Date(Date.now() - 1000).toISOString();
  expect(await backTo()).toBe('https://app.example.com/acme/plugins/yahoomail?yahoo=error&reason=yahoo_invalid_state');
});

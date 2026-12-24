// @vitest-environment node
/**
 * X, END TO END: the sign-in on X's own page, Core, the real Channels Worker
 * and back, against a double that answers as X's documentation says
 * (./channelsStack.ts has the rest).
 *
 *  - a sign-in is finished by the member who started it, in the browser that
 *    came back from X, once;
 *  - of the token pair only the newest is ever used, however many ask at once;
 *  - nothing from before the connect is read, and nothing twice;
 *  - what X refuses is said on the plugin's page until it is over, and slows
 *    the reading down instead of repeating it.
 */
import { createHash } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, stackConfig, stackDb, startCore, type Row } from './channelsStack';
import { parseXCredential, serializeXCredential, type XOAuth2Credential } from '../../../shared/channels/xCredential';
import { botProvider } from '../../../shared/channels/botProviders';
import { xEventIdAt } from '../../../shared/channels/xDmEvent';

const OWNER = 'member-owner';
const session = vi.hoisted(() => ({ userId: 'member-owner' }));
const arrived = vi.hoisted(() => ({ texts: [] as Array<string | null>, refuse: [] as string[] }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: stackDb.client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireUser: async () => session.userId,
  authorizeWorkspaceAccess: async () => ({ userId: session.userId, isAdmin: false, role: 'owner' }),
  authorizeWorkspaceAccessFor: async () => ({ userId: session.userId, isAdmin: false, role: 'owner' }),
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
  isProviderStopped: async () => false,
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));
vi.mock('../../../server/services/channels/inboundProcessing.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  processInboundMessage: async (_config: unknown, message: { text: string | null }) => {
    if (message.text && arrived.refuse.includes(message.text)) throw new Error('database is busy');
    arrived.texts.push(message.text);
    return { status: 'processed' };
  },
}));

const { pluginsRouter } = await import('../../../server/routes/plugins.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting: worker } = await import('../../../worker/channels/index.js');
const { continueXPolling } = await import('../../../server/services/channels/x/polling.js');
const { HAND_OVER_MS } = await import('../../../worker/channels/xPoll.js');
const { freshXCredential } = await import('../../../worker/channels/xAccessToken.js');
const { readPluginSecret, storePluginSecret, secretSlot } = await import('../../../server/services/plugins/secrets.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const LIVE = botProvider('x').secretKeys.live;
const APP = { client_id: 'the-client-id-of-the-owner', client_secret: 'the-client-secret-of-the-owner' };
const SCOPES = 'tweet.read users.read dm.read dm.write media offline.access';
const config = stackConfig as unknown as Parameters<typeof readPluginSecret>[0];

// ── X, as its documentation describes it ──────────────────────────────

type XCall = { method: string; path: string; query: URLSearchParams; authorization: string; body: string | FormData | null };
type XAnswer = { status?: number; body: unknown; headers?: Record<string, string> };

const x = {
  calls: [] as XCall[],
  pairs: 0,
  access: '',
  refresh: '',
  scope: SCOPES,
  /** Newest first, as X answers. */
  events: [] as Row[],
  /** Answers instead of the usual one, by path; an entry is used until it is taken out. */
  instead: {} as Record<string, XAnswer>,
};

const problem = (status: number, type = 'about:blank', headers: Record<string, string> = {}): XAnswer => ({
  status, headers, body: { title: 'Refused', detail: 'Refused.', type: type === 'about:blank' ? type : `https://api.x.com/2/problems/${type}` },
});

function answerOf(call: XCall): XAnswer {
  if (x.instead[call.path]) return x.instead[call.path];
  if (call.path === '/2/oauth2/token') {
    const form = new URLSearchParams(String(call.body));
    if (call.authorization !== `Basic ${Buffer.from(`${APP.client_id}:${APP.client_secret}`).toString('base64')}`) {
      return { status: 401, body: { error: 'unauthorized_client', error_description: 'Missing valid authorization header' } };
    }
    // A refresh token works once: the answer carries the next one.
    if (form.get('grant_type') === 'refresh_token' && form.get('refresh_token') !== x.refresh) {
      return { status: 400, body: { error: 'invalid_request', error_description: 'Value passed for the token was invalid.' } };
    }
    x.pairs += 1;
    x.access = `access-token-number-${x.pairs}`;
    x.refresh = `refresh-token-number-${x.pairs}`;
    return { body: { token_type: 'bearer', expires_in: 7200, access_token: x.access, refresh_token: x.refresh, scope: x.scope } };
  }
  if (call.authorization !== `Bearer ${x.access}` && !call.authorization.startsWith('OAuth ')) return problem(401);
  if (call.path === '/2/users/me') return { body: { data: { id: '1555666777888999000', username: 'acme', name: 'Acme' } } };
  if (call.path === '/2/dm_events') {
    const from = Number(call.query.get('pagination_token') ?? 0);
    const to = from + Number(call.query.get('max_results'));
    return {
      body: {
        ...(x.events.length ? { data: x.events.slice(from, to) } : {}),
        includes: { users: [{ id: '777', username: 'customer' }] },
        meta: { result_count: x.events.length, ...(to < x.events.length ? { next_token: String(to) } : {}) },
      },
    };
  }
  if (/^\/2\/dm_conversations\/[\w-]+\/messages$/.test(call.path)) return { status: 201, body: { data: { dm_conversation_id: '1-2', dm_event_id: '900' } } };
  if (call.path === '/2/media/upload') return { body: { data: { id: '4242', media_key: '3_4242' } } };
  throw new Error(`X: unexpected ${call.method} ${call.path}`);
}

function startX(): void {
  const local = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.hostname === '127.0.0.1') return local(input, init);
    // A literal address needs no name server, which a test must not ask.
    if (url.hostname === '93.184.216.34') {
      return new Response(new Uint8Array([1, 2, 3]), { status: x.instead[url.pathname]?.status, headers: { 'content-type': 'image/png' } });
    }
    if (url.hostname !== 'api.x.com') throw new Error(`unexpected host ${url.hostname}`);
    const call: XCall = {
      method: init.method ?? 'GET',
      path: url.pathname,
      query: url.searchParams,
      authorization: new Headers(init.headers).get('authorization') ?? '',
      body: (init.body as string | FormData | undefined) ?? null,
    };
    x.calls.push(call);
    const { status = 200, body, headers } = answerOf(call);
    return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });
  });
}

const callsTo = (path: string | RegExp) => x.calls.filter((call) => (typeof path === 'string' ? call.path === path : path.test(call.path)));

// ── the panel, the browser and the Worker ─────────────────────────────

let core: Awaited<ReturnType<typeof startCore>>;
const said: string[] = [];

beforeAll(async () => {
  core = await startCore({ '/api/plugins': pluginsRouter, '/internal/channels': internalChannelsRouter });
});
afterAll(() => core.close());
beforeEach(() => {
  stackDb.reset();
  stackDb.tables.platform_domains = [{ id: '1', api_base_url: 'https://api.example.com', app_base_url: 'https://app.example.com' }];
  stackDb.tables.workspaces = [{ id: WORKSPACE, slug: 'acme' }];
  Object.assign(x, { calls: [], pairs: 0, access: '', refresh: '', scope: SCOPES, events: [], instead: {} });
  Object.assign(arrived, { texts: [], refuse: [] });
  session.userId = OWNER;
  said.length = 0;
  for (const level of ['log', 'info', 'warn', 'error'] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => void said.push(args.map(String).join(' ')));
  }
  worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
  startX();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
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

const start = (body: Row = APP) => core.call('POST', '/api/plugins/x/oauth/start', { workspace_id: WORKSPACE, ...body });
const consentOf = (answer: { body: Row }) => new URL(String(answer.body.url)).searchParams;
/** X sends the browser back: where it lands in the panel. */
async function comeBack(query: Record<string, string>): Promise<URL> {
  const response = await fetch(`${core.url}/api/plugins/x/oauth/callback?${new URLSearchParams(query)}`, { redirect: 'manual' });
  return new URL(String(response.headers.get('location')));
}
const complete = (landed: URL) =>
  core.call('POST', '/api/plugins/x/oauth/complete', { state: landed.searchParams.get('state'), code: landed.searchParams.get('code') });
async function signIn(body: Row = APP) {
  const consent = consentOf(await start(body));
  return drive(complete(await comeBack({ state: String(consent.get('state')), code: 'one-time-code' })));
}

const row = () => stackDb.rows('channel_integrations')[0];
const slots = () => stackDb.rows('plugin_secrets').map((secret) => secret.secret_key).sort();
const slot = () => secretSlot(config, String(row().installation_id), LIVE);
const kept = async () => parseXCredential(String(await readPluginSecret(config, slot().installationId, LIVE))) as XOAuth2Credential;
const keep = async (patch: Partial<XOAuth2Credential>) =>
  storePluginSecret(config, slot().installationId, LIVE, serializeXCredential({ ...(await kept()), ...patch }));
const view = async () => (await core.call('GET', `/api/plugins/bot/x/status?workspace_id=${WORKSPACE}`)).body as Row & { integration: Row };
const problemShown = async () => (await view()).integration.problem;
const waiting = () => stackDb.rows('channel_jobs').filter((job) => job.job_type === 'x_poll_dm_events' && job.status === 'pending');
const waitsFor = () => Math.round((Date.parse(String(waiting()[0].available_at)) - Date.now()) / 1000);

let lastEventAt = 0;
/** A message at X, made now or `at` another time. */
function message(text: string, options: { at?: number; from?: string } = {}): Row {
  lastEventAt = Math.max(lastEventAt + 1, Date.now());
  const at = options.at ?? lastEventAt;
  return {
    id: xEventIdAt(at), event_type: 'MessageCreate', text, sender_id: options.from ?? '777',
    dm_conversation_id: '777-1555666777888999000', created_at: new Date(at).toISOString(),
  };
}

// ── signing in ────────────────────────────────────────────────────────

describe('signing in on X\'s own page', () => {
  it('connects the account that signed in, and keeps its tokens where nobody reads them', async () => {
    await core.call('POST', '/api/plugins/install', { workspace_id: WORKSPACE, plugin_id: 'x' });
    expect((await view()).signIn).toEqual({ callbackUrl: 'https://api.example.com/api/plugins/x/oauth/callback', clientId: null });

    const consent = consentOf(await start());
    expect(consent.get('redirect_uri')).toBe('https://api.example.com/api/plugins/x/oauth/callback');
    expect(consent.get('scope')?.split(' ').sort()).toEqual(SCOPES.split(' ').sort());

    const landed = await comeBack({ state: String(consent.get('state')), code: 'one-time-code' });
    expect(landed.pathname).toBe('/acme/plugins/x');
    expect(landed.searchParams.get('mail_oauth')).toBe('x');
    const exchange = new URLSearchParams(String(callsTo('/2/oauth2/token')[0].body));
    expect(exchange.get('code')).toBe('one-time-code');
    expect(createHash('sha256').update(String(exchange.get('code_verifier'))).digest('base64url')).toBe(consent.get('code_challenge'));

    const answer = await drive(complete(landed));
    expect(answer).toMatchObject({ status: 200, body: { ok: true, workspace_id: WORKSPACE, bot: { id: '1555666777888999000', username: 'acme' } } });
    expect(await view()).toMatchObject({ integration: { status: 'connected', problem: null }, signIn: { clientId: APP.client_id } });
    expect(slots()).toEqual([LIVE]);
    expect((await kept()).accessToken).toBe('access-token-number-1');

    const everywhere = JSON.stringify([stackDb.writes, answer.body, landed.href, said]);
    for (const secret of ['access-token-number', 'refresh-token-number', APP.client_secret]) expect(everywhere).not.toContain(secret);
  });

  it('is finished only by the member who started it, and only once', async () => {
    const consent = consentOf(await start());
    const landed = await comeBack({ state: String(consent.get('state')), code: 'one-time-code' });

    session.userId = 'another-member';
    expect(await complete(landed)).toMatchObject({ status: 400, body: { error: 'x_sign_in_expired' } });
    session.userId = OWNER;
    // Whoever has only the address X was given has nothing to finish it with.
    expect((await comeBack({ state: String(consent.get('state')), code: 'another-code' })).searchParams.get('reason')).toBe('x_sign_in_expired');

    expect((await drive(complete(landed))).status).toBe(200);
    expect(await complete(landed)).toMatchObject({ status: 400, body: { error: 'x_sign_in_expired' } });
    expect(callsTo('/2/oauth2/token')).toHaveLength(1);
  });

  it('ends after a quarter of an hour', async () => {
    const consent = consentOf(await start());
    const landed = await comeBack({ state: String(consent.get('state')), code: 'one-time-code' });
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 16 * 60_000 });
    expect(await complete(landed)).toMatchObject({ status: 400, body: { error: 'x_sign_in_expired' } });
    expect((await comeBack({ state: String(consent.get('state')), code: 'late' })).searchParams.get('reason')).toBe('x_sign_in_expired');
  });

  it('ended by a newer one, still comes back to the workspace it was started in', async () => {
    const first = String(consentOf(await start()).get('state'));
    await start({});
    const landed = await comeBack({ state: first, error: 'access_denied' });
    expect(landed.pathname + landed.search).toBe('/acme/plugins/x?x=error&reason=x_sign_in_expired');
    expect((await comeBack({ state: 'not-one-of-ours', code: 'c' })).pathname).toBe('/app/plugins/x');
  });

  it.each([
    ['the owner declined', { error: 'access_denied' }, () => undefined, 'x_access_denied'],
    ['a permission was not given', { code: 'c' }, () => void (x.scope = 'tweet.read users.read offline.access'), 'x_dm_permission_missing'],
    ['the app is not known at X', { code: 'c' }, () => void (x.instead['/2/oauth2/token'] = { status: 401, body: { error: 'invalid_client' } }), 'x_app_rejected'],
    ['X did not answer', { code: 'c' }, () => void (x.instead['/2/oauth2/token'] = { status: 503, body: {} }), 'provider_unreachable'],
  ])('says so where it began: %s', async (_name, query, happens, reason) => {
    const consent = consentOf(await start());
    happens();
    const landed = await comeBack({ state: String(consent.get('state')), ...query } as Record<string, string>);
    expect(landed.pathname).toBe('/acme/plugins/x');
    expect(Object.fromEntries(landed.searchParams)).toEqual({ x: 'error', reason });
    expect(stackDb.rows('channel_integrations')).toEqual([]);
  });

  it('asks for the app\'s keys once, and again after X refused them', async () => {
    expect(await start({})).toMatchObject({ status: 400, body: { error: 'invalid_credentials' } });
    expect((await start({ client_id: APP.client_id })).status).toBe(400);
    const consent = consentOf(await start({ ...APP, client_secret: 'not-the-secret' }));
    expect((await comeBack({ state: String(consent.get('state')), code: 'c' })).searchParams.get('reason')).toBe('x_app_rejected');
    expect((await start({})).status).toBe(400);

    await signIn();
    expect(consentOf(await start({})).get('client_id')).toBe(APP.client_id);
  });

  it('keeps the app for the next try, and not a moment longer', async () => {
    x.instead['/2/users/me'] = { status: 503, body: {} };
    expect((await signIn()).status).toBe(424);
    expect(slots()).toEqual(['x_sign_in']);
    expect((await view()).signIn).toMatchObject({ clientId: APP.client_id });
    // What is kept can finish nothing any more.
    const left = String(await readPluginSecret(config, slot().installationId, 'x_sign_in'));
    for (const secret of ['access-token-number', 'refresh-token-number']) expect(left).not.toContain(secret);

    x.instead = {};
    expect((await signIn({})).status).toBe(200);
    expect(slots()).toEqual([LIVE]);

    // Begun again, not finished, and the account let go: nothing stays.
    await start({});
    expect(slots()).toEqual([LIVE, 'x_sign_in']);
    expect((await core.call('POST', '/api/plugins/bot/x/disconnect', { workspace_id: WORKSPACE })).status).toBe(200);
    await worker.processBatch();
    expect(slots()).toEqual([]);
  });
});

// ── the token pair ────────────────────────────────────────────────────

describe('the access token', () => {
  const renewals = () => callsTo('/2/oauth2/token').filter((call) => String(call.body).includes('refresh_token='));

  it('is renewed once, however many need it at the same time', async () => {
    await signIn();
    await keep({ expiresAt: Date.now() + 60_000 });
    vi.useFakeTimers({ toFake: ['setTimeout'], shouldAdvanceTime: true, advanceTimeDelta: 100 });
    x.calls.length = 0;
    const all = await Promise.all([1, 2, 3, 4].map(() => freshXCredential(slot())));
    expect(renewals()).toHaveLength(1);
    // Those who came second go on with the old token while it lasts.
    for (const raw of all) expect(['access-token-number-1', 'access-token-number-2']).toContain(parseXCredential(raw).accessToken);
    expect(await kept()).toMatchObject({ accessToken: 'access-token-number-2', refreshToken: 'refresh-token-number-2' });

    await keep({ expiresAt: Date.now() - 1 });
    const late = await Promise.all([1, 2, 3, 4].map(() => freshXCredential(slot())));
    expect(new Set(late.map((raw) => parseXCredential(raw).accessToken))).toEqual(new Set(['access-token-number-3']));
    expect(renewals()).toHaveLength(2);
  });

  it('is renewed when X ends it before its time, and the message still goes out', async () => {
    await signIn();
    x.access = 'ended-on-the-other-side';
    stackDb.tables.channel_jobs = [];
    await stackDb.client().from('channel_jobs').insert({
      provider: 'x', job_type: 'x_outbound_message', workspace_id: WORKSPACE, integration_id: row().id, payload: { chat_id: '1-2', text: 'Hello' }, max_attempts: 8,
    });
    await worker.processBatch();
    expect(callsTo('/2/dm_conversations/1-2/messages').map((call) => call.authorization)).toEqual([
      'Bearer access-token-number-1', 'Bearer access-token-number-2',
    ]);
    expect(stackDb.rows('channel_jobs')[0].status).toBe('succeeded');
  });

  it('gives way to a sign-in that happens while X renews it', async () => {
    await signIn();
    await keep({ expiresAt: 0 });
    const renewing = freshXCredential(slot());
    await vi.waitFor(() => expect(renewals()).toHaveLength(1));
    const signedInAgain = serializeXCredential({ ...(await kept()), accessToken: 'of-the-new-sign-in', refreshToken: 'r', expiresAt: Date.now() + 7_200_000, renewingUntil: undefined });
    await storePluginSecret(config, slot().installationId, LIVE, signedInAgain);
    expect(['of-the-new-sign-in', 'access-token-number-2']).toContain(parseXCredential(await renewing).accessToken);
  });

  it('survives an outage of X with its refresh token', async () => {
    await signIn();
    await keep({ expiresAt: 0 });
    x.instead['/2/oauth2/token'] = { status: 503, body: {} };
    await worker.processBatch();
    expect(await kept()).toMatchObject({ refreshToken: 'refresh-token-number-1' });
    expect(await problemShown()).toBeNull();
    x.instead = {};
    await worker.processBatch();
    expect(await kept()).toMatchObject({ accessToken: 'access-token-number-2' });
  });

  it('withdrawn at X: said, looked for only six times an hour, and over with the next sign-in', async () => {
    await signIn();
    x.events = [message('before the trouble')];
    await worker.processBatch();
    x.access = x.refresh = 'withdrawn';
    await worker.processBatch();
    expect(await problemShown()).toBe('x_access_withdrawn');
    expect(waitsFor()).toBeGreaterThan(9 * 60);

    // What was written meanwhile is read once the access is back.
    x.events = [message('meanwhile'), ...x.events];
    expect((await signIn({})).status).toBe(200);
    await worker.processBatch();
    expect(await problemShown()).toBeNull();
    // The look that was waiting runs beside the new loop's first one: Core
    // drops what comes twice by its id.
    expect([...new Set(arrived.texts)]).toEqual(['before the trouble', 'meanwhile']);
    expect(arrived.texts.filter((text) => text === 'before the trouble')).toHaveLength(1);
  });
});

// ── reading ───────────────────────────────────────────────────────────

describe('reading messages', () => {
  it('takes over what comes after the connect, oldest first and each once', async () => {
    x.events = [message('long before', { at: Date.now() - 60_000 })];
    await signIn();
    await worker.processBatch();
    expect(arrived.texts).toEqual([]);

    x.events = [message('second'), message('our own', { from: '1555666777888999000' }), message('first'), ...x.events];
    x.events.sort((a, b) => (BigInt(String(a.id)) > BigInt(String(b.id)) ? -1 : 1));
    await worker.processBatch();
    await worker.processBatch();
    expect(arrived.texts).toEqual(['second', 'first']);
    expect(row().last_inbound_at).not.toBeNull();
    expect(waiting()).toHaveLength(1);
    expect(waitsFor()).toBeGreaterThanOrEqual(64);
  });

  it('fetches the rest when more came than one look asks for, and only then', async () => {
    await signIn();
    await worker.processBatch();
    x.calls.length = 0;
    await worker.processBatch();
    expect(callsTo('/2/dm_events')).toHaveLength(1);

    x.events = Array.from({ length: 25 }, (_, n) => message(`message ${n + 1}`)).reverse();
    x.calls.length = 0;
    await worker.processBatch();
    expect(callsTo('/2/dm_events')).toHaveLength(2);
    expect(arrived.texts).toEqual(Array.from({ length: 25 }, (_, n) => `message ${n + 1}`));
    // X answers 15 requests in 15 minutes: two of them are paid for with time.
    expect(waitsFor()).toBeGreaterThan(125);
  });

  it('reads all that was written while nobody could read, in one look', async () => {
    await signIn();
    await worker.processBatch();
    x.events = Array.from({ length: 400 }, (_, n) => message(`message ${n + 1}`)).reverse();
    await worker.processBatch();
    expect(arrived.texts).toEqual(Array.from({ length: 400 }, (_, n) => `message ${n + 1}`));
  });

  it('loses nothing where a loop from before `since` was kept goes on', async () => {
    await signIn();
    await worker.processBatch();
    x.events = Array.from({ length: 25 }, (_, n) => message(`message ${n + 1}`)).reverse();
    // The look as the former Core queued it.
    delete (waiting()[0].payload as Row).since;
    await worker.processBatch();
    expect(arrived.texts).toEqual(Array.from({ length: 25 }, (_, n) => `message ${n + 1}`));
    expect((waiting()[0].payload as Row).since).toBe(x.events[0].id);

    // A look of the former Worker, which reports no `since`, does not make the next one forget it.
    const { x_read_until: readUntil } = row().metadata as Row;
    stackDb.tables.channel_jobs = stackDb.rows('channel_jobs').filter((job) => job.status !== 'pending');
    await continueXPolling(config, {
      workspaceId: WORKSPACE, integrationId: String(row().id), selfUserId: '1555666777888999000',
      since: null, received: false, errorCode: null, failures: 0, delayMs: 0, oldKeys: false,
    });
    expect((waiting()[0].payload as Row).since).toBe(readUntil);
  });

  it('leaves the rest to the next look when handing over takes long, and loses nothing', async () => {
    await signIn();
    await worker.processBatch();
    x.events = [message('first'), message('second'), message('third')].reverse();
    const now = Date.now();
    let looks = 0;
    // The clock after the reading, then after the first message, then far on.
    vi.spyOn(Date, 'now').mockImplementation(() => now + (arrived.texts.length ? HAND_OVER_MS + 1_000 : looks++));
    await worker.processBatch();
    vi.mocked(Date.now).mockRestore();
    expect(arrived.texts).toEqual(['first']);
    await worker.processBatch();
    expect(arrived.texts).toEqual(['first', 'second', 'third']);
  });

  it('accepts an answer with messages and errors side by side', async () => {
    await signIn();
    await worker.processBatch();
    x.instead['/2/dm_events'] = {
      body: { data: [message('hello')], errors: [{ title: 'Not Found Error', type: 'https://api.x.com/2/problems/resource-not-found' }], meta: { result_count: 1 } },
    };
    await worker.processBatch();
    expect(arrived.texts).toEqual(['hello']);
    expect(await problemShown()).toBeNull();
  });

  it('reads again what Core could not take, without holding up the rest', async () => {
    await signIn();
    await worker.processBatch();
    x.events = [message('one'), message('two')].reverse();
    arrived.refuse = ['one'];
    await worker.processBatch();
    expect(arrived.texts).toEqual(['two']);
    arrived.refuse = [];
    await worker.processBatch();
    expect(arrived.texts).toEqual(['two', 'one', 'two']); // Core drops the second one by its id
    arrived.texts = [];
    await worker.processBatch();
    expect(arrived.texts).toEqual([]);
  });

  it('never goes back: not when a look from before is over last either', async () => {
    await signIn();
    const [{ payload }] = waiting();
    x.events = [message('hello')];
    await worker.processBatch();
    // The same look once more: its worker died before it could say that it was done.
    await stackDb.client().from('channel_jobs').insert({
      provider: 'x', job_type: 'x_poll_dm_events', workspace_id: WORKSPACE, integration_id: row().id, payload, max_attempts: 8,
    });
    x.instead['/2/dm_events'] = { status: 503, body: 'down' };
    await worker.processBatch();
    expect((row().metadata as Row).x_read_until).toBe(x.events[0].id);
  });

  it.each([
    [402, problem(402, 'credits-depleted'), 'x_credits_exhausted', 10 * 60],
    [403, problem(403), 'x_dm_permission_missing', 10 * 60],
  ])('a refused look (%i) is shown, waits, and is over with the next good one', async (_status, answer, shown, seconds) => {
    await signIn();
    await worker.processBatch();
    x.instead['/2/dm_events'] = answer;
    await worker.processBatch();
    expect(await problemShown()).toBe(shown);
    expect(waitsFor()).toBeGreaterThan(seconds - 5);
    expect(waitsFor()).toBeLessThanOrEqual(seconds);

    x.instead = {};
    x.events = [message('after it')];
    await worker.processBatch();
    expect(await problemShown()).toBeNull();
    expect(arrived.texts).toEqual(['after it']);
    expect(waitsFor()).toBeLessThanOrEqual(65);
  });

  it.each([
    ['an outage of X', { status: 503, body: 'down' }, 'x_poll_failed', 4 * 65],
    ['X’s limit on looks', problem(429, 'about:blank', { 'retry-after': '420' }), 'rate_limited', 420],
  ])('%s is waited for, and shown only when it lasts', async (_trouble, answer, shown, seconds) => {
    await signIn();
    x.instead['/2/dm_events'] = answer;
    await worker.processBatch();
    await worker.processBatch();
    expect(await problemShown()).toBeNull();
    await worker.processBatch();
    expect(await problemShown()).toBe(shown);
    expect(waitsFor()).toBeGreaterThan(seconds - 5);
    expect(waitsFor()).toBeLessThanOrEqual(seconds);
  });

  it('stops while X is switched off, begins with the present when it is on again, and ends with the connection', async () => {
    await signIn();
    await worker.processBatch();
    const toggle = (action: string) => core.call('POST', `/api/plugins/${action}`, { workspace_id: WORKSPACE, plugin_id: 'x' });
    expect((await toggle('disable')).status).toBe(200);
    x.calls.length = 0;
    await worker.processBatch();
    expect(x.calls).toEqual([]);

    x.events = [message('during the pause')];
    lastEventAt = Date.now() + 5;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await toggle('enable')).status).toBe(200);
    x.events = [message('after it', { at: Date.now() + 50 }), ...x.events];
    await worker.processBatch();
    expect(arrived.texts).toEqual(['after it']);

    expect((await toggle('uninstall')).status).toBe(200);
    await worker.processBatch();
    x.calls.length = 0;
    await worker.processBatch();
    expect(x.calls).toEqual([]);
    expect(slots()).toEqual([]);
  });

  it('signed in again while it is off is on again, and begins with the present', async () => {
    await signIn();
    await worker.processBatch();
    const toggle = (action: string) => core.call('POST', `/api/plugins/${action}`, { workspace_id: WORKSPACE, plugin_id: 'x' });
    await toggle('disable');
    // A repair of the connection does not start the reading of an account that is off.
    await drive(core.call('POST', '/api/plugins/bot/x/reconnect', { workspace_id: WORKSPACE }));
    expect(waiting()).toEqual([]);

    x.events = [message('during the pause')];
    lastEventAt = Date.now() + 5;
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect((await signIn({})).status).toBe(200);
    expect(stackDb.rows('workspace_plugin_installations')[0].status).toBe('installed');
    x.events = [message('after it', { at: Date.now() + 50 }), ...x.events];
    await worker.processBatch();
    expect(arrived.texts).toEqual(['after it']);
  });

  it('goes on with the four old keys, and asks for a sign-in', async () => {
    await signIn();
    await worker.processBatch();
    await storePluginSecret(config, slot().installationId, LIVE, JSON.stringify({
      api_key: 'consumer-key', api_secret: 'consumer-secret', access_token: '1555666777888999000-token', access_token_secret: 'token-secret',
    }));
    // As their loop left it: without a mark of how far it had read.
    for (const job of waiting()) job.payload = { self_user_id: '1555666777888999000' };
    x.events = [message('still arrives')];
    await worker.processBatch();
    expect(callsTo('/2/dm_events').at(-1)?.authorization).toMatch(/^OAuth .*oauth_consumer_key="consumer-key"/);
    expect(arrived.texts).toEqual(['still arrives']);
    expect(await problemShown()).toBe('x_keys_retiring');

    expect((await signIn()).status).toBe(200);
    expect(await problemShown()).toBeNull();
  });
});

// ── answering ─────────────────────────────────────────────────────────

describe('answering', () => {
  const SEND = /^\/2\/dm_conversations\/777-1555666777888999000\/messages$/;
  const MESSAGE = '22222222-2222-4222-8222-222222222222';
  /** Queues one reply as Core does, and lets the Worker send it. */
  async function send(payload: Row, media = false) {
    stackDb.tables.conversation_messages = [{ id: MESSAGE, conversation_id: 'c1', metadata: {} }];
    stackDb.tables.channel_jobs = [];
    await stackDb.client().from('channel_jobs').insert({
      provider: 'x', job_type: media ? 'x_outbound_media' : 'x_outbound_message', workspace_id: WORKSPACE, integration_id: row().id,
      payload: { chat_id: '777-1555666777888999000', message_id: MESSAGE, ...payload }, max_attempts: 8,
    });
    await worker.processBatch();
    return stackDb.rows('channel_jobs')[0];
  }
  const sent = () => callsTo(SEND).map((call) => JSON.parse(String(call.body)) as Row);
  const delivery = () => (stackDb.rows('conversation_messages')[0].metadata as Row).channel_delivery;

  beforeEach(async () => {
    await signIn();
    x.calls.length = 0;
  });

  it('a text, whole up to X\'s own limit and in parts beyond it', async () => {
    expect((await send({ text: 'a'.repeat(9_000) })).status).toBe('succeeded');
    expect(sent()).toEqual([{ text: 'a'.repeat(9_000) }]);
    expect(delivery()).toBe('sent');
    x.calls.length = 0;
    await send({ text: `${'a'.repeat(9_000)}\n\n${'b'.repeat(9_000)}` });
    expect(sent()).toEqual([{ text: 'a'.repeat(9_000) }, { text: 'b'.repeat(9_000) }]);
  });

  it('waits as long as X asks when its limit is reached, and does not give the message up', async () => {
    x.instead['/2/dm_conversations/777-1555666777888999000/messages'] = problem(429, 'about:blank', { 'x-rate-limit-reset': String(Math.floor(Date.now() / 1000) + 600) });
    const job = await send({ text: 'Hello' });
    expect(job.status).toBe('pending');
    const wait = (Date.parse(String(job.available_at)) - Date.now()) / 1000;
    expect(wait).toBeGreaterThan(590);
    expect(wait).toBeLessThanOrEqual(602);
    expect(delivery()).toBeUndefined();
  });

  it('replies that wait for the same moment leave in the order they were written', async () => {
    const reset = Math.floor(Date.now() / 1000) + 600;
    x.instead['/2/dm_conversations/777-1555666777888999000/messages'] = problem(429, 'about:blank', { 'x-rate-limit-reset': String(reset) });
    const waits: unknown[] = [];
    vi.useFakeTimers({ toFake: ['Date'] });
    // The queue goes by the moment, then by when they were written.
    for (const written of [1_900, 5_100]) {
      vi.setSystemTime((reset - 500) * 1_000 + written);
      waits.push((await send({ text: 'Hello' })).available_at);
    }
    expect(waits[1]).toBe(waits[0]);
  });

  it('tells what stops every message from what stops this one', async () => {
    const path = '/2/dm_conversations/777-1555666777888999000/messages';
    x.instead[path] = problem(403, 'dm-recipient-not-accepting');
    expect((await send({ text: 'Hello' })).status).toBe('failed');
    expect(delivery()).toBe('failed');
    expect((stackDb.rows('conversation_messages').at(-1)!.metadata as Row).channel_delivery_error).toBe('x_recipient_refused');
    expect(await problemShown()).toBeNull();

    x.instead[path] = problem(402, 'credits-depleted');
    expect((await send({ text: 'Hello' })).status).toBe('failed');
    expect(await problemShown()).toBe('x_credits_exhausted');
  });

  it('a picture as a picture, everything else as a link', async () => {
    const url = 'http://93.184.216.34/file';
    await send({ text: 'Look', attachments: [{ kind: 'photo', url }] }, true);
    const form = callsTo('/2/media/upload')[0].body as FormData;
    expect(form.get('media_category')).toBe('dm_image');
    expect((form.get('media') as Blob).type).toBe('image/png');
    expect(sent()).toEqual([{ text: 'Look', attachments: [{ media_id: '4242' }] }]);

    x.calls.length = 0;
    await send({ attachments: [{ kind: 'document', url }] }, true);
    x.instead['/2/media/upload'] = problem(403, 'missing-scopes');
    await send({ attachments: [{ kind: 'photo', url }] }, true);
    expect(sent()).toEqual([{ text: url }, { text: url }]);
  });

  it.each([
    ['X where X cannot take it just now', '/2/media/upload', problem(429, 'about:blank', { 'retry-after': '60' })],
    ['our own server while it restarts', '/file', problem(503)],
  ])('a picture waits for %s, instead of becoming a link', async (_, path, answer) => {
    x.instead[path] = answer;
    const job = await send({ attachments: [{ kind: 'photo', url: 'http://93.184.216.34/file' }] }, true);
    expect(sent()).toEqual([]);
    expect(job.status).toBe('pending');
    x.instead = {};
    await worker.processBatch();
    expect(sent()).toEqual([{ attachments: [{ media_id: '4242' }] }]);
  });

  it('a picture that was uploaded is not sent again as a link when its message is refused', async () => {
    x.instead['/2/dm_conversations/777-1555666777888999000/messages'] = problem(500);
    const job = await send({ attachments: [{ kind: 'photo', url: 'http://93.184.216.34/file' }] }, true);
    expect(sent()).toEqual([{ attachments: [{ media_id: '4242' }] }]);
    expect(job.status).toBe('pending');
  });

  it('with the four old keys too', async () => {
    await storePluginSecret(config, slot().installationId, LIVE, JSON.stringify({
      api_key: 'consumer-key', api_secret: 'consumer-secret', access_token: '1555666777888999000-token', access_token_secret: 'token-secret',
    }));
    expect((await send({ text: 'Hello' })).status).toBe('succeeded');
    await send({ attachments: [{ kind: 'photo', url: 'http://93.184.216.34/file' }] }, true);
    expect(sent()).toEqual([{ text: 'Hello' }, { attachments: [{ media_id: '4242' }] }]);
    for (const call of x.calls) expect(call.authorization).toMatch(/^OAuth /);
  });
});

// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * The direct messages of a connected X account. X does not push: the worker
 * reads the newest page every minute, newest first, and Core stores what is
 * new.
 *
 *   - a connection starts with the messages that arrive from then on;
 *   - messages are stored in the order they were written;
 *   - a page goes on to the older ones until it meets what was read before,
 *     so an hour nobody could read leaves no gap;
 *   - a sender X cannot describe, or a message Core refuses, holds nothing
 *     else back.
 *
 * Runs the real worker and the real Core router over an in-memory database;
 * X's API and the storing of a message are doubles.
 */
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb.js';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  /** The messages stored, by the text and in the order they came. */
  stored: [] as string[],
  known: new Set<string>(),
  /** Every message Core was asked to store. */
  asked: [] as string[],
  refused: new Map<string, number>(),
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => fakeServiceClient(state.db),
  getAnonClient: () => fakeServiceClient(state.db),
}));
vi.mock('../../../server/services/channels/inboundProcessing.js', () => ({
  processInboundMessage: async (_config: unknown, message: { providerEventId: string; text: string }) => {
    if (state.known.has(message.providerEventId)) return { status: 'duplicate' };
    state.known.add(message.providerEventId);
    state.stored.push(message.text);
    return { status: 'processed' };
  },
}));
vi.mock('../../../server/services/billing/planStops.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  isProviderStopped: async () => false,
}));

const { findBotProvider } = await import('../../../shared/channels/botProviders.js');
const setup = await import('../../../server/services/channels/telegram/setup.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { xEventIdAt } = await import('../../../shared/channels/xDmEvent.js');
const { pollDmEvents } = await import('../../../channels/providers/x/client.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const SECRET = 'internal-secret-value';
const WS = '5b3c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e70';
const INTEGRATION = '0d2c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e7f';
const ACCOUNT = '1001';
const config = {
  coreInternalSecret: SECRET,
  channelsWebhookSigningKey: 'a'.repeat(64),
  pluginSecretsMasterKey: Buffer.alloc(32, 7).toString('base64'),
  publicChannelsBaseUrl: 'https://channels.example.com',
} as any;
const credential = JSON.stringify({ api_key: 'key-0123456789', api_secret: 'secret-0123456789', access_token: 'user-token-1', access_token_secret: 'token-secret-0123' });

/** X: its messages by id, and what it answers a page with instead. */
const x = {
  dms: [] as Array<{ id: string; text: string; created_at: string; sender_id: string }>,
  asked: [] as Array<string | null>,
  refusals: new Map<number, number>(),
  partialErrors: null as unknown,
};
function write(text: string, at: number | Date, sender = '42') {
  // The id holds the time; the ones of one moment tell each other apart in its last digits.
  x.dms.push({ id: String(BigInt(xEventIdAt(new Date(at).getTime())) + BigInt(x.dms.length)), text, created_at: new Date(at).toISOString(), sender_id: sender });
}

const realFetch = globalThis.fetch;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
async function fetchX(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input));
  if (url.hostname !== 'api.x.com') return realFetch(input, init);
  if (url.pathname === '/2/users/me') return json({ data: { id: ACCOUNT, username: 'shop', name: 'Shop' } });
  expect(url.pathname).toBe('/2/dm_events');
  const token = url.searchParams.get('pagination_token');
  x.asked.push(token);
  const from = Number(token ?? 0);
  const size = Number(url.searchParams.get('max_results'));
  const refusal = x.refusals.get(x.asked.length - 1);
  if (refusal) return json({ title: 'refused' }, refusal);
  const newestFirst = [...x.dms].reverse();
  const data = newestFirst.slice(from, from + size).map((dm) => ({ ...dm, event_type: 'MessageCreate', dm_conversation_id: `${dm.sender_id}-${ACCOUNT}` }));
  return json({
    ...(data.length ? { data } : {}),
    ...(x.partialErrors ? { errors: x.partialErrors } : {}),
    meta: { result_count: data.length, ...(from + size < newestFirst.length ? { next_token: String(from + size) } : {}) },
  });
}

let core: { url: string; close: () => Promise<void> };
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { (req as any).serverConfig = config; next(); });
  app.post('/internal/channels/process-inbound', (req, res, next) => {
    const text = String(req.body?.update?.message?.text ?? '');
    state.asked.push(text);
    const status = state.refused.get(text);
    if (status) return void res.status(status).json({ error: 'processing_failed' });
    next();
  });
  app.use('/internal/channels', internalChannelsRouter);
  core = await new Promise((resolve) => {
    const server = app.listen(0, () => resolve({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      close: () => new Promise<void>((done) => server.close(() => done())),
    }));
  });
});
afterAll(() => core.close());

const startWorker = () => __channelsWorkerTesting.configure({
  sb: fakeServiceClient(state.db), coreBaseUrl: core.url, coreSecret: SECRET, masterKey: config.pluginSecretsMasterKey,
});

beforeEach(async () => {
  state.db = createFakeServiceDb();
  Object.assign(state, { stored: [], asked: [], known: new Set(), refused: new Map() });
  Object.assign(x, { dms: [], asked: [], refusals: new Map(), partialErrors: null });
  state.db.tables.channel_integrations = [{
    id: INTEGRATION, workspace_id: WS, installation_id: 'inst-1', provider: 'x', status: 'pending', external_account_id: null,
    public_integration_id: 'pub-1',
  }];
  // The columns' defaults.
  state.db.beforeInsert = (table, row) => {
    if (table === 'channel_jobs') Object.assign(row, { status: 'pending', attempt_count: 0 });
    if (table === 'channel_provider_operations') Object.assign(row, { status: 'pending' });
  };
  state.db.rpc = (fn, args) => {
    if (fn === 'claim_channel_jobs') {
      const claimed = jobs().filter((job) => job.status === 'pending' && job.job_type === turn);
      for (const job of claimed) Object.assign(job, { status: 'running', claim_token: 'token', attempt_count: 1 });
      return { data: structuredClone(claimed), error: null };
    }
    if (fn === 'claim_channel_provider_account') {
      state.db.tables.channel_integrations[0].external_account_id = args._external_account_id;
      return { data: 'claimed', error: null };
    }
    if (fn === 'release_channel_provider_account') state.db.tables.channel_integrations[0].external_account_id = null;
    return { data: null, error: null };
  };
  // The fake returns every column of a row it copies: the live credential is put in place here.
  await storePluginSecret(config, 'inst-1', findBotProvider('x')!.secretKeys.live, credential);
  vi.stubGlobal('fetch', fetchX);
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  startWorker();
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const jobs = () => (state.db.tables.channel_jobs ??= []) as any[];
const waiting = () => jobs().filter((job) => job.job_type === 'x_poll_dm_events' && job.status === 'pending');
/** The kind of job whose turn it is. */
let turn = '';
async function run(jobType: string) {
  turn = jobType;
  await __channelsWorkerTesting.processBatch();
}
/** One run of the poll that is waiting; the next one waits after it. */
async function poll() {
  expect(waiting()).toHaveLength(1);
  x.asked = [];
  await run('x_poll_dm_events');
  expect(waiting()).toHaveLength(1);
}
async function connect() {
  const integration = state.db.tables.channel_integrations[0];
  await setup.requestTelegramConnect(config, integration as any, credential);
  await run('provider_operation');
  expect(integration.status).toBe('connected');
  expect(waiting()).toHaveLength(1);
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
/** After this very millisecond: a message of the connection's own would count as from before it. */
const soon = (n: number) => Date.now() + 1 + n * 1000;
const many = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `message ${from + i}`);

describe('the messages of a connected X account', () => {
  it('start with the connection: older ones stay on X', async () => {
    write('three weeks old', Date.now() - 21 * DAY);
    write('an hour old', Date.now() - 60 * MINUTE);
    await connect();
    await poll();
    expect(state.asked).toEqual([]);

    write('a new question', soon(1));
    await poll();
    await poll();
    expect(state.stored).toEqual(['a new question']);
  });

  it('are stored in the order they were written', async () => {
    await connect();
    for (const [n, text] of ['first', 'second', 'third'].entries()) write(text, soon(n));
    // Written within one second: the ids tell them apart.
    write('fourth', soon(5));
    x.dms.push({ ...x.dms[3], id: String(BigInt(x.dms[3].id) + 1n), text: 'fifth' });
    write('our own answer', soon(6), ACCOUNT);
    await poll();
    expect(state.stored).toEqual(['first', 'second', 'third', 'fourth', 'fifth']);
  });

  it('are read although X cannot describe one of their senders', async () => {
    await connect();
    write('hello', soon(1));
    x.partialErrors = [{ resource_type: 'user', parameter: 'sender_id', title: 'Forbidden', detail: 'User has been suspended.' }];
    await poll();
    expect(state.stored).toEqual(['hello']);
  });

  it('an answer that is only an error is one', async () => {
    x.partialErrors = [{ title: 'Unauthorized', message: 'no access' }];
    await expect(pollDmEvents(credential, null)).rejects.toThrow(/dm_events failed \[200\]: no access/);
  });

  it('one that Core refuses holds back no other, and is asked for again', async () => {
    await connect();
    for (const [n, text] of ['first', 'second', 'third'].entries()) write(text, soon(n));
    state.refused.set('second', 500);
    await poll();
    expect(state.stored).toEqual(['first', 'third']);
    state.refused.clear();
    await poll();
    expect(state.stored).toEqual(['first', 'third', 'second']);
  });

  it('a Core that is away is not asked for the rest', async () => {
    await connect();
    for (const [n, text] of ['first', 'second', 'third'].entries()) write(text, soon(n));
    state.refused.set('first', 503);
    await poll();
    expect(state.asked).toEqual(['first']);
    // Back, and the worker has seen it.
    state.refused.clear();
    startWorker();
    await poll();
    expect(state.stored).toEqual(['first', 'second', 'third']);
  });
});

describe('more messages than one page', () => {
  beforeEach(async () => {
    await connect();
    write('read before', soon(0));
    await poll();
    expect(x.asked).toHaveLength(1);
    state.stored = [];
  });
  const arrive = (from: number, to: number) => { for (const text of many(from, to)) write(text, soon(from)); };

  it('are all read, back to the one read before', async () => {
    arrive(1, 130);
    await poll();
    expect(state.stored).toEqual(many(1, 130));
    // Few at a time, for X bills each; more when all of them were new.
    expect(x.asked).toEqual([null, '10', '40']);
    // And the next time, one page is enough.
    arrive(131, 132);
    await poll();
    expect(x.asked).toEqual([null]);
    expect(state.stored).toEqual(many(1, 132));
  });

  it('a page X does not give now is read the next time', async () => {
    arrive(1, 80);
    x.refusals.set(1, 429);
    await poll();
    expect(state.stored).toEqual([]);
    x.refusals.clear();
    await poll();
    expect(state.stored).toEqual(many(1, 80));
    await poll();
    expect(x.asked).toEqual([null]);
  });

  it('one the refused message is on is read again', async () => {
    arrive(1, 80);
    state.refused.set('message 5', 500);
    await poll();
    state.refused.clear();
    await poll();
    expect(x.asked).toEqual([null, '10', '40']);
    expect(state.stored).toEqual([...many(1, 4), ...many(6, 80), 'message 5']);
  });

  it('are read from as many pages a time as X\'s limit allows', async () => {
    arrive(1, 1300);
    await poll();
    expect(x.asked).toHaveLength(14);
    expect(state.stored).toEqual(many(61, 1300));
    await poll();
    expect(x.asked).toHaveLength(1);
  });
});

describe('connecting again', () => {
  it('with new keys, goes on where the reading was', async () => {
    await connect();
    write('read', soon(0));
    await poll();
    // The old keys stopped working before this one came.
    write('missed', soon(1));
    vi.useFakeTimers({ toFake: ['Date'], now: soon(60) });
    try {
      await connect();
    } finally {
      vi.useRealTimers();
    }
    await poll();
    expect(state.stored).toEqual(['read', 'missed']);
  });

  it('after a disconnect, starts from then', async () => {
    await connect();
    await poll();
    // The loop ends with the connection.
    for (const job of waiting()) job.status = 'failed';
    Object.assign(state.db.tables.channel_integrations[0], { status: 'pending', external_account_id: null });
    write('while disconnected', soon(1));
    vi.useFakeTimers({ toFake: ['Date'], now: soon(60) });
    try {
      await connect();
    } finally {
      vi.useRealTimers();
    }
    write('after', soon(61));
    await poll();
    expect(state.stored).toEqual(['after']);
  });
});

describe('a poll queued before it knew where it was', () => {
  it('reads the newest page once more, and goes on from there', async () => {
    await connect();
    for (const text of many(1, 60)) write(text, Date.now() - MINUTE);
    waiting()[0].payload = { self_user_id: ACCOUNT };
    await poll();
    expect(x.asked).toEqual([null]);
    expect(state.stored).toEqual(many(11, 60));
    expect(waiting()[0].payload).toMatchObject({ self_user_id: ACCOUNT, since: x.dms.at(-1)!.id });
  });
});

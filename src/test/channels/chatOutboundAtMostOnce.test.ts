// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database, Core and provider test doubles are intentionally untyped. */
/**
 * A chat reply (Telegram, Bale, WhatsApp, Instagram, X) reaches the customer
 * once, whatever happens to the report to Core afterwards:
 *
 *   - a 'sent' report Core does not take (a deploy's 503 counts as a
 *     deployment problem, a 500 as a plain failure) is retried on its own;
 *     the message is not sent again;
 *   - a message Core no longer has (its conversation was deleted) ends the
 *     job: it is not requeued for free every 30 s, resending each time;
 *   - a media reply whose second file failed resumes at that file;
 *     (what a caption cannot hold: longRepliesWorker.test.ts, longReplyOnce.test.ts);
 *   - a provider operation that no longer exists fails, it is not requeued;
 *   - a deployment problem hands the rest of the claimed batch back at once;
 *   - a plugin switched off or removed meanwhile: nothing is sent, and the
 *     message says which of the two it was.
 */
import type { AddressInfo } from 'node:net';
import express from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_INTERNAL_SERVICE_NAME, INTERNAL_CHANNEL_ROUTES } from '../../../shared/channels/internalRoutes.js';

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({}),
  getAnonClient: () => ({}),
}));
vi.mock('../../../server/lib/pluginCrypto.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  // X's keys: the one credential the worker itself reads.
  decryptPluginSecret: () => JSON.stringify({ api_key: 'k', api_secret: 's', access_token: '1-t', access_token_secret: 'ts' }),
}));

const provider = vi.hoisted(() => ({
  texts: [] as Array<Record<string, any>>,
  media: [] as Array<Record<string, any>>,
  mediaFailures: [] as Array<boolean | Error>,
  textFailures: [] as Array<boolean | Error>,
  nextId: 100,
}));
vi.mock('../../../worker/channels/botApi.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botApiFor: () => ({
    sendChatAction: async () => undefined,
    sendMessage: async (_token: unknown, input: Record<string, any>) => {
      const failure = provider.textFailures.shift();
      if (failure) throw failure instanceof Error ? failure : new Error('provider hiccup');
      provider.texts.push(input);
      return { message_id: ++provider.nextId };
    },
    sendMedia: async (_token: unknown, input: Record<string, any>) => {
      const failure = provider.mediaFailures.shift();
      if (failure) throw failure instanceof Error ? failure : new Error('provider hiccup');
      provider.media.push(input);
      return { message_id: ++provider.nextId };
    },
  }),
}));

const { __channelsWorkerTesting, OUTBOUND_SENT, OUTBOUND_MEDIA_NEXT, pollCheckpoint, isTransientCoreFailure, MAX_IDLE_POLL_MS } =
  await import('../../../worker/channels/index.js');
const { deliveryFailureReason } = await import('../../../shared/channels/deliveryFailure.js');
const { TelegramApiError } = await import('../../../channels/providers/telegram/client.js');

const SECRET = 'internal-secret-value';
const INTEGRATION_ID = '0d2c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e7f';
const WORKSPACE_ID = '5b3c6f0e-8a4b-4c9d-9e1f-2a3b4c5d6e70';
const MESSAGE_ID = '1b4e28ba-2d11-4ab3-9c5e-0f6a1e2b3c4d';

/** Core's answers to /outbound-result and /operations, queued per test. */
const core = {
  calls: [] as Array<{ path: string; body: any }>,
  results: [] as Array<{ status: number; body: unknown }>,
  operationStatus: 404,
};

function startCore(): Promise<{ url: string; close: () => Promise<void> }> {
  const app = express();
  app.use(express.json());
  app.get('/internal/channels/ready', (_req, res) => {
    res.json({ ok: true, service: CORE_INTERNAL_SERVICE_NAME, build: 'test', routes: INTERNAL_CHANNEL_ROUTES });
  });
  app.get('/internal/channels/auth-diagnostic', (_req, res) => {
    res.json({ service: CORE_INTERNAL_SERVICE_NAME, build: 'test', routes: INTERNAL_CHANNEL_ROUTES });
  });
  app.get(/^\/internal\/channels\/operations\/.+/, (req, res) => {
    core.calls.push({ path: req.path, body: null });
    res.status(core.operationStatus).json({ error: 'unknown_operation' });
  });
  app.post('/internal/channels/outbound-result', (req, res) => {
    core.calls.push({ path: req.path, body: req.body });
    const next = core.results.shift() ?? { status: 200, body: { ok: true } };
    res.status(next.status).json(next.body);
  });
  // Any other route: a Core without it (server/index.ts answers this way).
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });
  return new Promise((resolve) => {
    const server = app.listen(0, () => {
      const { port } = server.address() as AddressInfo;
      resolve({ url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

type JobRow = Record<string, any>;

/** What the worker's last look at the plugin's switch answers. */
const plugin = { answer: { data: { status: 'installed' }, error: null } as { data: { status: string } | null; error: { message: string } | null } };
/** The account the job is for, and whether its credential is still kept. */
const account = { integration: { installation_id: 'inst', status: 'connected' } as { installation_id: string; status: string } | null, credential: true };

/** channel_jobs as the worker sees it: claims, fenced updates, and the credential reads. */
function fakeDb() {
  const jobs = new Map<string, JobRow>();
  let tokens = 0;
  const builder = (table: string) => {
    const state: { op: string; values?: any; filters: Array<[string, unknown]>; returning: boolean } = { op: 'select', filters: [], returning: false };
    const run = async (single: boolean) => {
      if (table === 'channel_integrations') return { data: account.integration, error: null };
      if (table === 'workspace_plugin_installations') return plugin.answer;
      if (table === 'plugin_secrets') return { data: account.credential ? { algorithm: 'aes', nonce: 'n', ciphertext: 'c', auth_tag: 't' } : null, error: null };
      if (table !== 'channel_jobs' || state.op !== 'update') return { data: single ? null : [], error: null };
      const matched = [...jobs.values()].filter((row) => state.filters.every(([col, value]) => row[col] === value));
      for (const row of matched) Object.assign(row, structuredClone(state.values));
      return { data: state.returning ? matched.map((row) => ({ id: row.id })) : null, error: null };
    };
    const b: any = {
      select() { if (state.op === 'select') return b; state.returning = true; return b; },
      update(values: any) { state.op = 'update'; state.values = values; return b; },
      insert() { state.op = 'insert'; return b; },
      upsert() { state.op = 'upsert'; return b; },
      eq(col: string, value: unknown) { state.filters.push([col, value]); return b; },
      maybeSingle: () => run(true),
      then: (resolve: (v: unknown) => void, reject: (e: unknown) => void) => run(false).then(resolve, reject),
    };
    return b;
  };
  return {
    jobs,
    add(row: JobRow) {
      jobs.set(row.id, { status: 'pending', attempt_count: 0, max_attempts: 8, claim_token: null, ...row });
    },
    client: {
      rpc: async (fn: string) => {
        if (fn !== 'claim_channel_jobs') return { data: [], error: null };
        const claimed = [...jobs.values()].filter((row) => row.status === 'pending');
        for (const row of claimed) Object.assign(row, { status: 'running', attempt_count: row.attempt_count + 1, claim_token: `token-${++tokens}` });
        return { data: claimed.map((row) => structuredClone(row)), error: null };
      },
      from: (table: string) => builder(table),
    },
  };
}

function textJob(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    provider: 'telegram',
    job_type: 'telegram_outbound_message',
    workspace_id: WORKSPACE_ID,
    integration_id: INTEGRATION_ID,
    payload: { chat_id: 42, text: 'Your order ships today.', message_id: MESSAGE_ID, ...extra },
  };
}

function mediaJob(id: string) {
  return {
    id,
    provider: 'whatsapp',
    job_type: 'whatsapp_outbound_media',
    workspace_id: WORKSPACE_ID,
    integration_id: INTEGRATION_ID,
    payload: {
      chat_id: '15550001111',
      text: 'Photos of your order',
      message_id: MESSAGE_ID,
      attachments: [
        { url: 'https://cdn.example.test/a.jpg', kind: 'photo' },
        { url: 'https://cdn.example.test/b.jpg', kind: 'photo' },
        { url: 'https://cdn.example.test/c.jpg', kind: 'photo' },
      ],
    },
  };
}

const reports = () => core.calls.filter((c) => c.path === '/internal/channels/outbound-result').map((c) => c.body);

describe('chat replies reach the customer once', () => {
  let server: { url: string; close: () => Promise<void> };
  let db: ReturnType<typeof fakeDb>;

  beforeAll(async () => {
    server = await startCore();
  });
  afterAll(async () => {
    await server.close();
  });
  beforeEach(() => {
    db = fakeDb();
    core.calls = [];
    core.results = [];
    core.operationStatus = 404;
    provider.texts = [];
    provider.media = [];
    provider.mediaFailures = [];
    provider.textFailures = [];
    provider.nextId = 100;
    plugin.answer = { data: { status: 'installed' }, error: null };
    Object.assign(account, { integration: { installation_id: 'inst', status: 'connected' }, credential: true });
    __channelsWorkerTesting.configure({ sb: db.client, coreBaseUrl: server.url, coreSecret: SECRET });
  });

  it('sends, records the send on the job, and reports it', async () => {
    db.add(textJob('job-1'));
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
    expect(reports()).toEqual([expect.objectContaining({ message_id: MESSAGE_ID, outcome: 'sent', external_message_id: 101 })]);
    expect(db.jobs.get('job-1')).toMatchObject({ status: 'succeeded' });
    expect(db.jobs.get('job-1')!.payload[OUTBOUND_SENT]).toBeTruthy();
  });

  it('hands a long reply to the provider’s client whole: cutting it is the client’s work', async () => {
    const text = 'word '.repeat(2000).trim();
    db.add(textJob('job-long', { text }));
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toEqual([expect.objectContaining({ text })]);
  });

  it('a report Core does not take (500) is retried without sending again', async () => {
    db.add(textJob('job-2'));
    core.results = [{ status: 500, body: { error: 'outbound_result_failed' } }];
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
    expect(db.jobs.get('job-2')).toMatchObject({ status: 'pending' });

    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
    expect(reports().map((r) => r.outcome)).toEqual(['sent', 'sent']);
    // The retry reports the id the first run got from the provider.
    expect(reports()[1].external_message_id).toBe(101);
    expect(db.jobs.get('job-2')).toMatchObject({ status: 'succeeded' });
  });

  it('a deploy (503 on the report) requeues the job for free, and the retry only reports', async () => {
    db.add(textJob('job-3'));
    core.results = [{ status: 503, body: { error: 'not_ready' } }];
    await __channelsWorkerTesting.processBatch();
    expect(db.jobs.get('job-3')).toMatchObject({ status: 'pending', attempt_count: 0 });

    // The worker re-checks Core before claiming again.
    __channelsWorkerTesting.configure({ sb: db.client, coreBaseUrl: server.url, coreSecret: SECRET });
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
    expect(db.jobs.get('job-3')).toMatchObject({ status: 'succeeded' });
  });

  it('a message Core no longer has ends the job instead of resending it forever', async () => {
    db.add(textJob('job-4'));
    core.results = [{ status: 404, body: { error: 'unknown_message' } }];
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
    expect(db.jobs.get('job-4')).toMatchObject({ status: 'succeeded' });
    // And nothing is left to run again.
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
  });

  it('a job whose earlier run already sent it only reports', async () => {
    db.add(textJob('job-5', { [OUTBOUND_SENT]: new Date().toISOString(), outbound_external_message_id: 77 }));
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(0);
    expect(reports()).toEqual([expect.objectContaining({ outcome: 'sent', external_message_id: 77 })]);
  });

  it('a media reply whose second file failed resumes at that file', async () => {
    db.add(mediaJob('job-6'));
    provider.mediaFailures = [false, true];
    await __channelsWorkerTesting.processBatch();
    expect(provider.media.map((m) => m.url)).toEqual(['https://cdn.example.test/a.jpg']);
    expect(db.jobs.get('job-6')).toMatchObject({ status: 'pending' });
    expect(db.jobs.get('job-6')!.payload[OUTBOUND_MEDIA_NEXT]).toBe(1);
    expect(reports()).toEqual([]);

    await __channelsWorkerTesting.processBatch();
    expect(provider.media.map((m) => m.url)).toEqual([
      'https://cdn.example.test/a.jpg',
      'https://cdn.example.test/b.jpg',
      'https://cdn.example.test/c.jpg',
    ]);
    // The caption went with the first file only, once.
    expect(provider.media.filter((m) => m.caption)).toHaveLength(1);
    expect(reports()).toEqual([expect.objectContaining({ outcome: 'sent', external_message_id: provider.nextId })]);
    expect(db.jobs.get('job-6')).toMatchObject({ status: 'succeeded' });
  });

  describe('a reply that will not go out says why', () => {
    const codeOf = async (job: JobRow) => {
      db.add({ ...job, max_attempts: 1 });
      await __channelsWorkerTesting.processBatch();
      expect(db.jobs.get(job.id)).toMatchObject({ status: 'failed' });
      const codes = new Set(reports().map((r) => (r.outcome === 'failed' ? r.error_code : r.outcome)));
      expect(codes.size).toBe(1);
      const code = String([...codes][0]);
      // And what the operator reads of it.
      return [code, deliveryFailureReason({ channel_delivery: 'failed', channel_delivery_error: code })];
    };
    /** As the clients throw it: Meta's number, or X's reason, is the code (channels/providers). */
    const refused = (message: string, status: number, reason: string | null = null) => new TelegramApiError(message, status, null, null, false, reason);

    it('the channel was disconnected', async () => {
      account.integration = { installation_id: 'inst', status: 'disconnected' };
      expect(await codeOf(textJob('job-20'))).toEqual(['not_connected', 'disconnected']);
      expect(provider.texts).toEqual([]);
    });

    it.each([
      ['telegram', refused('Forbidden: bot was blocked by the user', 403), ['telegram_403', 'blocked']],
      ['whatsapp', refused('Re-engagement message', 400, 'whatsapp_131047'), ['whatsapp_131047', 'window']],
      ['instagram', refused('(#10) This message is sent outside of allowed window.', 400, 'instagram_10'), ['instagram_window_closed', 'window']],
      ['instagram', refused("(#551) This person isn't available right now.", 400, 'instagram_551'), ['instagram_551', 'blocked']],
      ['instagram', refused('Error validating access token', 400, 'instagram_190'), ['instagram_190', 'disconnected']],
      ['x', refused('X dm failed [403]: You do not have permission to DM one or more participants.', 403, 'x_recipient_refused'), ['x_recipient_refused', 'blocked']],
      ['telegram', refused('Bad Request: message is too long', 400), ['telegram_400', 'other']],
      ['telegram', new Error('socket hang up'), ['telegram_retries_exhausted', 'other']],
    ])('%s: %s', async (channel, failure, code) => {
      provider.textFailures = [failure];
      expect(await codeOf({ ...textJob('job-21'), provider: channel, job_type: `${channel}_outbound_message` })).toEqual(code);
    });

    it('the file was not taken; one whose files went and whose text did not is another matter', async () => {
      provider.mediaFailures = [false, refused('Unsupported media', 400)];
      expect(await codeOf(mediaJob('job-22'))).toEqual(['whatsapp_file', 'file']);

      core.calls = [];
      provider.textFailures = [new Error('hiccup')];
      const { payload, ...job } = mediaJob('job-23');
      const allOut = { [OUTBOUND_MEDIA_NEXT]: payload.attachments.length, outbound_text_left: 'the rest of the text' };
      expect(await codeOf({ ...job, payload: { ...payload, ...allOut } })).toEqual(['whatsapp_retries_exhausted', 'other']);
    });
  });

  it('switched off since it was queued: a reply and a file are refused, a screen is dropped, and none is tried again', async () => {
    plugin.answer = { data: { status: 'disabled' }, error: null };
    db.add(textJob('job-10'));
    db.add(mediaJob('job-11'));
    db.add({
      id: 'job-12', provider: 'telegram', job_type: 'provider_outbound_action', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID,
      payload: { actions: [{ kind: 'send_message', chatId: '42', text: 'Menu' }] },
    });
    await __channelsWorkerTesting.processBatch();
    expect([provider.texts, provider.media]).toEqual([[], []]);
    expect(reports().filter((report) => report.message_id)).toEqual([
      expect.objectContaining({ outcome: 'failed', error_code: 'plugin_paused' }),
      expect.objectContaining({ outcome: 'failed', error_code: 'plugin_paused' }),
    ]);

    plugin.answer = { data: { status: 'installed' }, error: null };
    await __channelsWorkerTesting.processBatch();
    expect([provider.texts, provider.media]).toEqual([[], []]);
  });

  it.each([
    ['was disconnected', { integration: { installation_id: 'inst', status: 'disconnected' } }],
    ['is gone', { integration: null }],
    ['has no credential any more', { credential: false }],
  ])('an account that %s since: the reply says it is not connected, and is not tried again', async (_case, gone) => {
    Object.assign(account, gone);
    db.add(textJob('job-14'));
    await __channelsWorkerTesting.processBatch();
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toEqual([]);
    expect(reports()).toEqual([expect.objectContaining({ message_id: MESSAGE_ID, outcome: 'failed', error_code: 'not_connected' })]);
    expect(db.jobs.get('job-14')).toMatchObject({ status: 'failed' });
  });

  it('a switch that cannot be read stops nothing', async () => {
    plugin.answer = { data: null, error: { message: 'connection lost' } };
    db.add(textJob('job-13'));
    await __channelsWorkerTesting.processBatch();
    expect(provider.texts).toHaveLength(1);
  });

  it('a provider operation that no longer exists fails instead of looping', async () => {
    db.add({ id: 'job-7', provider: 'telegram', job_type: 'provider_operation', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID, payload: { operation_id: 'op-gone' } });
    await __channelsWorkerTesting.processBatch();
    expect(db.jobs.get('job-7')).toMatchObject({ status: 'failed' });
    expect(__channelsWorkerTesting.isCoreAuthReady()).toBe(true);
  });

  it('a Core without the route (a stale deploy) requeues for free and hands back the rest of the batch', async () => {
    db.add({ id: 'job-8', provider: 'telegram', job_type: 'telegram_inbound_event', workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID, payload: { update: {} } });
    db.add(textJob('job-9'));
    await __channelsWorkerTesting.processBatch();
    expect(db.jobs.get('job-8')).toMatchObject({ status: 'pending', attempt_count: 0, claim_token: null });
    expect(db.jobs.get('job-9')).toMatchObject({ status: 'pending', attempt_count: 0, claim_token: null });
    expect(provider.texts).toHaveLength(0);
  });
});

describe('a quiet queue', () => {
  it('is still looked at every few seconds: people wait at both ends of it', () => {
    expect(MAX_IDLE_POLL_MS).toBeLessThanOrEqual(4000);
  });
});

describe('the Yahoo poll checkpoint', () => {
  it('moves past every message read when all were stored', () => {
    expect(pollCheckpoint(120, [])).toBe(120);
    expect(pollCheckpoint(null, [])).toBeNull();
  });

  it('stops before the first message Core could not store', () => {
    expect(pollCheckpoint(120, [117, 119])).toBe(116);
    expect(pollCheckpoint(5, [1])).toBeNull();
  });

  it('holds back only for failures that may pass', () => {
    expect(isTransientCoreFailure(new Error('fetch failed'))).toBe(true);
    expect(isTransientCoreFailure(Object.assign(new Error('x'), { status: 500 }))).toBe(true);
    expect(isTransientCoreFailure(Object.assign(new Error('x'), { status: 429 }))).toBe(true);
    expect(isTransientCoreFailure(Object.assign(new Error('x'), { infrastructure: true }))).toBe(true);
    expect(isTransientCoreFailure(Object.assign(new Error('x'), { status: 400 }))).toBe(false);
    expect(isTransientCoreFailure(Object.assign(new Error('x'), { status: 413 }))).toBe(false);
  });
});

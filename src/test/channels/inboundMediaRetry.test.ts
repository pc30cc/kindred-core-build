// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider test double is intentionally untyped. */
/**
 * A customer's file is given up only when it cannot be had: a provider or a
 * Core that fails for a moment (a rate limit, a timeout, a deploy) costs the
 * fetch one of its attempts, not the file. A file stored by an earlier attempt
 * is not fetched or stored again.
 *
 * Runs the real worker, Core router and operations service; the provider and
 * the storing of the bytes are doubles.
 */
import { Router } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';
import { TelegramApiError } from '../../../channels/providers/telegram/client.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));

const media = vi.hoisted(() => ({ recorded: [] as any[], stored: [] as string[], failures: [] as Error[] }));
vi.mock('../../../server/services/channels/telegram/mediaIngest.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../../server/services/channels/telegram/mediaIngest.js')>();
  return {
    ...original,
    // What the message says of its files afterwards, each time it is told.
    recordMediaOutcomes: async (...args: Parameters<typeof original.recordMediaOutcomes>) => {
      await original.recordMediaOutcomes(...args);
      media.recorded.push(db.messages[0].metadata.attachments);
    },
    recordMediaFetchFailure: async (...args: Parameters<typeof original.recordMediaFetchFailure>) => {
      await original.recordMediaFetchFailure(...args);
      media.recorded.push(db.messages[0].metadata.attachments);
    },
    persistInboundAttachment: async (_config: unknown, input: any) => {
      const failure = media.failures.shift();
      if (failure) throw failure;
      media.stored.push(input.fileId);
      return { fileId: input.fileId, kind: input.kind, status: 'stored', attachmentId: `att-${input.fileId}` };
    },
  };
});

const provider = vi.hoisted(() => ({ asked: [] as string[], failures: {} as Record<string, Error[]> }));
vi.mock('../../../worker/channels/botApi.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  botApiFor: () => ({
    getFile: async (_credential: any, fileId: string) => {
      provider.asked.push(fileId);
      const failure = provider.failures[fileId]?.shift();
      if (failure) throw failure;
      return { file_path: `files/${fileId}.jpg`, file_size: 3 };
    },
    downloadFile: async () => new Uint8Array([1, 2, 3]),
  }),
}));

const operations = await import('../../../server/services/channels/operations.js');
const { storePluginSecret, TELEGRAM_BOT_TOKEN_KEY } = await import('../../../server/services/plugins/secrets.js');
const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const realtime = vi.hoisted(() => ({ events: [] as any[] }));
vi.mock('../../../server/services/realtime/publish.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publishOperatorEvent: async (_config: unknown, event: unknown) => { realtime.events.push(event); },
}));
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

const MESSAGE_ID = '1b4e28ba-2d11-4ab3-9c5e-0f6a1e2b3c4d';
/** Statuses Core answers the next calls of a route with, instead of serving them. */
const refusals = { '/media-ingest': [] as number[], '/operation-result': [] as number[] };

const rateLimited = () => new TelegramApiError('Too Many Requests', 429, 429, 7, true);
const gone = () => new TelegramApiError('Bad Request: file is no longer available', 400, 400, null, false);

describe('fetching a customer\'s files', () => {
  let core: RunningCore;

  beforeAll(async () => {
    const router = Router();
    for (const [path, statuses] of Object.entries(refusals)) {
      router.post(path, (_req, res, next) => {
        const status = statuses.shift();
        if (status) return void res.status(status).json({ error: 'unavailable' });
        next();
      });
    }
    core = await startCore(router.use(internalChannelsRouter));
  });
  afterAll(async () => { await core.close(); });

  beforeEach(async () => {
    db.reset();
    Object.assign(media, { recorded: [], stored: [], failures: [] });
    Object.assign(provider, { asked: [], failures: {} });
    for (const statuses of Object.values(refusals)) statuses.length = 0;
    db.messages = [{ id: MESSAGE_ID, conversation_id: 'c-1', metadata: {} }];
    db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', status: 'connected' });
    await storePluginSecret(config, 'inst-1', TELEGRAM_BOT_TOKEN_KEY, '111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  const request = (...fileIds: string[]) => operations.requestProviderOperation(config, {
    provider: 'telegram', operation: 'media_fetch', workspaceId: WORKSPACE_ID, integrationId: INTEGRATION_ID, installationId: null,
    request: { message_id: MESSAGE_ID, attachments: fileIds.map((fileId) => ({ file_id: fileId, kind: 'photo' })) },
  });
  const job = () => db.jobs[0] as any;
  /** One attempt, whatever its backoff. */
  async function attempt() {
    job().available_at = new Date(0).toISOString();
    await __channelsWorkerTesting.processBatch();
  }
  const stored = (fileId: string) => expect.objectContaining({ fileId, status: 'stored' });
  const failed = (fileId: string) => expect.objectContaining({ fileId, status: 'failed' });

  it('asks a provider that is rate limiting again, after the wait it names', async () => {
    provider.failures.a = [rateLimited()];
    await request('a');
    const before = Date.now();
    await attempt();
    expect(job()).toMatchObject({ status: 'pending', attempt_count: 1 });
    expect(Date.parse(job().available_at) - before).toBeGreaterThanOrEqual(7_000);
    // Still on its way, as far as the message is concerned.
    expect(media.recorded).toEqual([]);

    await attempt();
    expect(media.recorded).toEqual([[stored('a')]]);
    expect(job().status).toBe('succeeded');
    expect(db.operations[0]).toMatchObject({ status: 'succeeded' });
  });

  it('hands the bytes to Core again after an error of its own', async () => {
    refusals['/media-ingest'].push(500);
    await request('a');
    await attempt();
    expect(media.stored).toEqual([]);
    await attempt();
    expect(media.recorded).toEqual([[stored('a')]]);
  });

  it('sends a file again that Core could not store for the moment, and says why once it gives up', async () => {
    media.failures = [new Error('disk full')];
    await request('a');
    await attempt();
    expect(media.recorded).toEqual([]);
    await attempt();
    expect(media.recorded).toEqual([[stored('a')]]);

    media.failures = Array.from({ length: 5 }, () => new Error('disk full'));
    db.messages[0].metadata = {};
    await request('b');
    db.jobs.shift();
    for (let round = 0; round < job().max_attempts; round += 1) await attempt();
    expect(media.recorded.at(-1)).toEqual([failed('b')]);
    expect(media.recorded.at(-1)[0].error).toContain('disk full');
  });

  it('spends no attempt on a Core that is being replaced', async () => {
    refusals['/media-ingest'].push(503);
    await request('a');
    await attempt();
    expect(job()).toMatchObject({ status: 'pending', attempt_count: 0 });
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
    await attempt();
    expect(media.recorded).toEqual([[stored('a')]]);
  });

  it('fetches the other files meanwhile, and none of them twice', async () => {
    provider.failures.b = [rateLimited()];
    await request('a', 'b', 'c');
    await attempt();
    expect(media.stored).toEqual(['a', 'c']);
    await attempt();
    expect(media.stored).toEqual(['a', 'c', 'b']);
    expect(provider.asked).toEqual(['a', 'b', 'c', 'b']);
    expect(media.recorded).toEqual([expect.arrayContaining([stored('a'), stored('b'), stored('c')])]);
  });

  it('stores nothing twice when only the report is lost', async () => {
    refusals['/operation-result'].push(500);
    await request('a');
    await attempt();
    expect(media.recorded).toEqual([]);
    await attempt();
    expect(media.stored).toEqual(['a']);
    expect(media.recorded).toEqual([[stored('a')]]);
  });

  it.each(['failNextSelect', 'failNextUpdate'] as const)('says how a file ended again when the message could not be written (%s)', async (failure) => {
    db.messages = [{ id: MESSAGE_ID, metadata: { attachments: [{ fileId: 'a', kind: 'photo', status: 'pending' }] } }];
    db[failure] = 'conversation_messages';
    await request('a');
    await attempt();
    expect(db.messages[0].metadata.attachments[0].status).toBe('pending');
    await attempt();
    expect(db.messages[0].metadata.attachments).toEqual([stored('a')]);
    expect(media.stored).toEqual(['a']);
  });

  it('keeps the files it stored when the fetch ends before the others', async () => {
    provider.failures.b = [rateLimited()];
    await request('a', 'b');
    await attempt();
    db.integrations[0].status = 'disconnected';
    await attempt();
    expect(job().status).toBe('failed');
    expect(media.recorded).toEqual([[stored('a'), failed('b')]]);
    expect(db.operations[0]).toMatchObject({ status: 'failed' });
  });

  it('keeps the files it stored when only their report is refused', async () => {
    refusals['/operation-result'].push(...Array.from({ length: 5 }, () => 500));
    await request('a');
    expect(job().max_attempts).toBe(5);
    for (let round = 0; round < job().max_attempts; round += 1) await attempt();
    expect(job().status).toBe('failed');
    expect(media.recorded).toEqual([[stored('a')]]);
  });

  it('says which file did not come and why, and tells the open panels once it is on the message', async () => {
    db.messages = [{
      id: MESSAGE_ID, conversation_id: 'c-1',
      metadata: { attachments: [{ fileId: 'a', kind: 'document', status: 'pending', fileName: 'film.mp4', mimeType: 'video/mp4' }] },
    }];
    realtime.events = [];
    provider.failures.a = [new TelegramApiError('Telegram file exceeds allowed size', 413, null, null, false)];
    await request('a');
    await attempt();
    expect(db.messages[0].metadata.attachments).toEqual([
      expect.objectContaining({ fileId: 'a', status: 'failed', fileName: 'film.mp4', mimeType: 'video/mp4', error: 'file_too_large', limitMb: 25 }),
    ]);
    expect(realtime.events).toEqual([expect.objectContaining({
      kind: 'conversation_updated', reason: 'channel_files_settled', conversation_id: 'c-1', workspace_id: WORKSPACE_ID, message_id: MESSAGE_ID,
    })]);
  });

  it('gives up at once on a file that cannot be had', async () => {
    provider.failures.a = [gone()];
    refusals['/media-ingest'].push(413);
    await request('a', 'b');
    await attempt();
    expect(media.recorded).toEqual([[failed('a'), failed('b')]]);
    expect(job().status).toBe('succeeded');
  });

  it('says so on the message once the attempts are used up', async () => {
    provider.failures.a = Array.from({ length: 9 }, rateLimited);
    await request('a', 'b');
    for (let round = 0; round < job().max_attempts; round += 1) await attempt();
    expect(media.recorded).toEqual([expect.arrayContaining([failed('a'), stored('b')])]);
    expect(media.stored).toEqual(['b']);
    expect(db.operations[0]).toMatchObject({ status: 'succeeded' });
  });
});

// @vitest-environment node
/**
 * A customer's file on its way: Core queues the fetch with the message, the
 * Worker gets it from the messenger, Core keeps it. What fails for the moment
 * is tried again, the file is kept once, and only one that will not come
 * leaves a line in its message.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CORE_SECRET, onProvider, stackConfig, stackDb, startCore, type ProviderAnswer, type ProviderCall, type Row } from './channelsStack';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));
vi.mock('../../../server/services/operatorLocale.js', () => ({ operatorFallbackLocale: async () => 'en' }));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requireLimit: () => async (_req: unknown, _res: unknown, next: () => void) => next(),
}));
const storage = vi.hoisted(() => ({ upload: vi.fn() }));
vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  resolveStorageConfig: async () => ({ provider: 'local' }),
  uploadFile: storage.upload,
}));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { requestTelegramMediaFetch } = await import('../../../server/services/channels/telegram/mediaIngest.js');
const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { __channelsWorkerTesting: worker } = await import('../../../worker/channels/index.js');
const { botProvider } = await import('../../../shared/channels/botProviders.js');

const config = stackConfig as never;
const WS = '11111111-1111-4111-8111-111111111111';
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 1]);

let core: Awaited<ReturnType<typeof startCore>>;
beforeAll(async () => { core = await startCore({ '/internal/channels': internalChannelsRouter }); });
afterAll(() => core.close());

let calls: ProviderCall[];
/** What the messenger answers to the download of a file, in turn; the last answer stays. */
let downloads: Record<string, ProviderAnswer[]>;
beforeEach(() => {
  stackDb.reset();
  storage.upload.mockReset().mockResolvedValue({ success: true, provider: 'local' });
  downloads = {};
  calls = onProvider(({ url, body }) => {
    if (url.pathname.endsWith('/getFile')) return { ok: true, result: { file_path: `photos/${body.file_id}.jpg`, file_size: 4 } };
    const file = /photos\/(\w+)\.jpg$/.exec(url.pathname)?.[1];
    if (!file) throw new Error(`not foreseen: ${url.pathname}`);
    const answers = downloads[file] ?? [];
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return answer ?? new Response(JPEG);
  });
});
afterEach(() => vi.unstubAllGlobals());

const jobs = () => stackDb.rows('channel_jobs');
const operation = () => stackDb.rows('channel_provider_operations')[0];
const files = () => stackDb.rows('conversation_attachments');
const message = () => stackDb.rows('conversation_messages')[0] as { body: string; metadata: Row };

/** One message with these files, as the inbound path leaves it. */
async function received(...fileIds: string[]): Promise<void> {
  const [installation, integration, id] = [randomUUID(), randomUUID(), randomUUID()];
  stackDb.rows('workspace_plugin_installations').push({ id: installation, workspace_id: WS, plugin_id: 'telegram', status: 'installed', settings: {} });
  stackDb.rows('channel_integrations').push({
    id: integration, workspace_id: WS, installation_id: installation, provider: 'telegram', status: 'connected', external_account_id: '42', metadata: {},
  });
  await storePluginSecret(config, installation, botProvider('telegram').secretKeys.live, '123456:the-token-of-the-bot-0123456789');
  const attachments = fileIds.map((fileId) => ({ fileId, kind: 'photo' }));
  stackDb.rows('conversation_messages').push({
    id, conversation_id: 'c-1', body: '', metadata: { attachments: attachments.map((file) => ({ ...file, status: 'pending' })) },
  });
  await requestTelegramMediaFetch(config, { workspaceId: WS, integrationId: integration, conversationId: 'c-1', messageId: id, attachments });
}

/** The worker's next look at the queue. */
async function look(times = 1): Promise<void> {
  worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
  while (times--) await worker.processBatch();
}

describe("a customer's file", () => {
  it('is kept with its message', async () => {
    await received('one');
    await look();
    expect(files()).toMatchObject([{ status: 'uploaded', mime_type: 'image/jpeg', uploaded_by_type: 'contact' }]);
    expect(message()).toMatchObject({ body: '', metadata: { attachment_id: files()[0].id, attachments: [{ fileId: 'one', status: 'stored' }] } });
    expect([operation().status, jobs()[0].status]).toEqual(['succeeded', 'succeeded']);
  });

  it('comes later when the messenger does not answer now', async () => {
    await received('one');
    downloads.one = [[502, {}], new Response(JPEG)];
    await look();
    expect(files()).toEqual([]);
    expect(message()).toMatchObject({ body: '', metadata: { attachments: [{ status: 'pending' }] } });
    expect(jobs()[0]).toMatchObject({ status: 'pending', attempt_count: 1 });
    await look();
    expect(message()).toMatchObject({ body: '', metadata: { attachments: [{ status: 'stored' }] } });
  });

  it('comes later when our storage does not take it now, and is one file', async () => {
    await received('one');
    storage.upload.mockResolvedValueOnce({ success: false, error: 'storage unavailable' });
    await look(2);
    expect(files()).toMatchObject([{ status: 'uploaded' }]);
    expect(message()).toMatchObject({ body: '', metadata: { attachments: [{ status: 'stored' }] } });
  });

  it('whose hand-over was cut off after it was kept is neither kept twice nor called missing', async () => {
    await received('one');
    const local = globalThis.fetch;
    let cut = true;
    vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
      const answer = await local(input, init);
      if (cut && String(input).includes('/media-ingest')) { cut = false; throw new TypeError('fetch failed'); }
      return answer;
    });
    await look(2);
    expect(cut).toBe(false);
    expect(files()).toHaveLength(1);
    expect(storage.upload).toHaveBeenCalledTimes(1);
    expect(message()).toMatchObject({ body: '', metadata: { attachments: [{ status: 'stored' }] } });
  });

  it('the messenger refuses is said to be missing at once', async () => {
    await received('one');
    downloads.one = [[404, {}]];
    await look();
    // Every screen says it from the entry; what the customer wrote stays theirs.
    expect(message()).toMatchObject({ body: '', metadata: { attachments: [{ fileId: 'one', status: 'failed' }] } });
    expect(jobs()[0]).toMatchObject({ status: 'succeeded', attempt_count: 1 });
  });

  it('that never comes is said to be missing in the end, and the others of its message are there', async () => {
    await received('one', 'two');
    downloads.two = [[502, {}]];
    await look(20);
    expect(jobs()[0].attempt_count).toBe(jobs()[0].max_attempts);
    expect(files()).toHaveLength(1);
    expect(message()).toMatchObject({
      body: '',
      metadata: { attachment_id: files()[0].id, attachments: [{ fileId: 'one', status: 'stored' }, { fileId: 'two', status: 'failed' }] },
    });
    expect(operation().status).toBe('succeeded');
  });

  it('is fetched for the account its job names when an older Core names none', async () => {
    await received('one');
    delete (operation().request as Row).integration_id;
    await look();
    expect(files()).toHaveLength(1);
  });
});

// @vitest-environment node
/**
 * A REPLY IN SEVERAL MESSAGES REACHES THE CUSTOMER ONCE.
 *
 * What a messenger does not take in one message leaves in several. Whatever
 * happens in the middle (the worker restarted by a deploy, the messenger busy
 * for a while, an answer lost on the way, Core not there to be told), the next
 * run goes on with what is still to come. Real clients, the real Worker and
 * Core's own route (./channelsStack.ts); only the messenger is a double.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response as CoreResponse } from 'express';
import { CORE_SECRET, onProvider, stackConfig, stackDb, startCore, type ProviderAnswer, type ProviderCall, type Row } from './channelsStack';
import { botProvider } from '../../../shared/channels/botProviders';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: stackDb.client, getAnonClient: stackDb.client }));
vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: stackDb.client }));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => undefined }));
vi.mock('../../../worker/channels/outboundMedia.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchOutboundMediaCandidate: async () => new Uint8Array([1, 2, 3]),
}));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { __channelsWorkerTesting: worker } = await import('../../../worker/channels/index.js');
const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { requeueFailedJobs } = await import('../../../server/services/channels/outbound.js');

const WORKSPACE = '11111111-1111-4111-8111-111111111111';
const INSTALLATION = '33333333-3333-4333-8333-333333333333';
const INTEGRATION = '44444444-4444-4444-8444-444444444444';
const MESSAGE = '22222222-2222-4222-8222-222222222222';
const config = stackConfig as unknown as Parameters<typeof storePluginSecret>[0];

const CREDENTIALS: Record<string, string> = {
  telegram: '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  bale: '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  whatsapp: JSON.stringify({ phone_number_id: '15550001', access_token: 'EAAtoken' }),
  instagram: JSON.stringify({ ig_account_id: '17841400000000000', access_token: 'EAAtoken' }),
  x: JSON.stringify({ api_key: 'k', api_secret: 's', access_token: '1-t', access_token_secret: 'ts' }),
};
/** Longer than one message everywhere: X takes 10,000 characters, Instagram 1,000 bytes. */
const LONG = Array.from({ length: 3_000 }, (_, index) => `سلام${index}`).join(' ');

/** What a call says to the customer; null for one that says nothing (typing, asking who the account is). */
function saidIn({ url, body }: ProviderCall): string | null {
  if (url.pathname.endsWith('/sendChatAction') || body.sender_action) return null;
  const message = (body.message ?? body) as Row;
  const text = message.text ?? message.caption ?? (message.document as Row | undefined)?.caption ?? '';
  const carries = Boolean(message.text || message.attachment || message.document || body.chat_id);
  return carries ? String(typeof text === 'object' ? (text as Row).body : text) : null;
}

let calls: ProviderCall[];
/** Answers the n-th message (counted from 1) in place of the messenger's yes. */
let instead: Record<number, () => ProviderAnswer | Promise<ProviderAnswer>>;
/** Answers the next calls that say nothing. */
let aside: ProviderAnswer[];
const said = () => calls.map(saidIn).filter((text): text is string => text !== null);

/** A good answer whose end never arrives. */
const cutShort = (): ProviderAnswer =>
  new Response(new ReadableStream({
    start(body) {
      body.enqueue(new TextEncoder().encode('{"ok":true,'));
      body.error(new TypeError('terminated'));
    },
  }), { status: 200 });

/** The next reports Core does not take. */
let coreAnswers: number[];
let core: Awaited<ReturnType<typeof startCore>>;

beforeAll(async () => {
  const troubled = (req: Request, res: CoreResponse, next: NextFunction) => {
    const status = req.path === '/outbound-result' ? coreAnswers.shift() : undefined;
    if (status) res.status(status).json({ error: 'down' });
    else next();
  };
  core = await startCore({ '/internal/channels': (req, res, next) => troubled(req, res, () => internalChannelsRouter(req, res, next)) });
});
afterAll(() => core.close());
afterEach(() => vi.unstubAllGlobals());

beforeEach(() => {
  stackDb.reset();
  instead = {};
  aside = [];
  coreAnswers = [];
  calls = onProvider((call) => {
    if (saidIn(call) === null) return aside.shift() ?? { ok: true, id: '17841400000000000', username: 'shop' };
    const id = said().length;
    return instead[id]?.() ?? { ok: true, result: { message_id: id }, messages: [{ id: `wamid.${id}` }], message_id: `mid.${id}`, data: { dm_event_id: String(id) } };
  });
});

async function connected(provider: string): Promise<void> {
  stackDb.tables.workspace_plugin_installations = [{ id: INSTALLATION, workspace_id: WORKSPACE, plugin_id: provider, status: 'installed' }];
  stackDb.tables.channel_integrations = [{ id: INTEGRATION, installation_id: INSTALLATION, workspace_id: WORKSPACE, provider, status: 'connected', metadata: {} }];
  stackDb.tables.conversation_messages = [{ id: MESSAGE, conversation_id: 'c1', metadata: {} }];
  await storePluginSecret(config, INSTALLATION, botProvider(provider).secretKeys.live, CREDENTIALS[provider]);
  worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
}

async function queue(provider: string, jobType: string, payload: Row): Promise<void> {
  await connected(provider);
  await stackDb.client().from('channel_jobs').insert({
    provider, job_type: jobType, workspace_id: WORKSPACE, integration_id: INTEGRATION, payload, max_attempts: 8,
  });
}
const queueReply = (provider: string, text = LONG) =>
  queue(provider, `${provider}_outbound_message`, { chat_id: '42', message_id: MESSAGE, text });

const job = () => stackDb.rows('channel_jobs')[0];
const delivery = () => stackDb.rows('conversation_messages')[0].metadata as Row;
const words = (texts: string[]) => texts.join(' ').split(/\s+/).filter(Boolean);

/** The worker is stopped while the n-th message is on its way: nobody hears the answer, and another run gets the job. */
async function stoppedAt(message: number): Promise<void> {
  const reached = new Promise<void>((resolve) => {
    instead[message] = () => {
      resolve();
      return new Promise<ProviderAnswer>(() => undefined);
    };
  });
  void worker.processBatch();
  await reached;
  delete instead[message];
  job().status = 'pending';
}

describe.each(Object.keys(CREDENTIALS))('a long reply on %s', (provider) => {
  it('goes on where a stopped worker left it', async () => {
    await queueReply(provider);
    await stoppedAt(2);
    await worker.processBatch();
    const [first, second, again, ...rest] = said();
    // Only the message that was on its way is said again: nobody knows whether it arrived.
    expect(again).toBe(second);
    expect(words([first, second, ...rest])).toEqual(LONG.split(' '));
    expect([job().status, delivery().channel_delivery]).toEqual(['succeeded', 'sent']);
  });

  it('goes on after the wait it was asked for, and holds nobody else up', async () => {
    await queueReply(provider);
    const busy: Record<string, ProviderAnswer> = {
      whatsapp: [400, { error: { code: 131056, message: 'pair rate limit' } }],
      instagram: [400, { error: { code: 613, message: 'calls limit' } }],
      x: new Response('{"title":"Too Many Requests"}', { status: 429, headers: { 'retry-after': '25' } }),
    };
    const answer = busy[provider] ?? [429, { ok: false, error_code: 429, parameters: { retry_after: 25 } }];
    instead = { 2: () => answer, 3: () => answer, 4: () => answer };
    // Meta does not say how long: a few seconds are tried here first, and pass at once in this test.
    const later = globalThis.setTimeout;
    const clock = vi.spyOn(globalThis, 'setTimeout');
    clock.mockImplementation(((run: () => void, ms?: number, ...rest: unknown[]) =>
      later(run, !rest.length && (ms === 1_000 || ms === 3_000) ? 0 : ms, ...rest)) as typeof setTimeout);
    await worker.processBatch();
    clock.mockRestore();
    const before = said().length;
    expect([job().status, delivery().channel_delivery]).toEqual(['pending', undefined]);

    instead = {};
    await worker.processBatch();
    expect(words([said()[0], ...said().slice(before)])).toEqual(LONG.split(' '));
    expect(delivery().channel_delivery).toBe('sent');
  });

  it('is not said again when the rest of an answer is lost after the yes', async () => {
    await queueReply(provider);
    instead[2] = cutShort;
    await worker.processBatch();
    expect(words(said())).toEqual(LONG.split(' '));
    expect(job().status).toBe('succeeded');
  });
});

it('a lost answer to a question of ours is not a reply that is out', async () => {
  await queueReply('instagram', 'Your order ships today.');
  // Whose a token is, is asked before the first message with it.
  await storePluginSecret(config, INSTALLATION, botProvider('instagram').secretKeys.live,
    JSON.stringify({ ig_account_id: '17841400000000000', access_token: 'EAAanother' }));
  aside = [cutShort(), cutShort()];
  await worker.processBatch();
  expect([said(), job().status, delivery().channel_delivery]).toEqual([[], 'pending', undefined]);
  await worker.processBatch();
  expect([said(), job().status, delivery().channel_delivery]).toEqual([['Your order ships today.'], 'succeeded', 'sent']);
});

it('a reply that waited too long behind another one is left to the run that has it by then', async () => {
  await queueReply('telegram', 'First');
  await stackDb.client().from('channel_jobs').insert({
    provider: 'telegram', job_type: 'telegram_outbound_message', workspace_id: WORKSPACE, integration_id: INTEGRATION,
    payload: { chat_id: '43', message_id: MESSAGE, text: 'Second' }, max_attempts: 8,
  });
  const second = () => stackDb.rows('channel_jobs')[1];
  instead[1] = () => {
    Object.assign(second(), { claim_token: 'the new worker of a deploy', attempt_count: 2 });
    return { ok: true, result: { message_id: 1 } };
  };
  await worker.processBatch();
  expect(said()).toEqual(['First']);
  expect(second()).toMatchObject({ status: 'running', claim_token: 'the new worker of a deploy' });
});

describe('what the messenger said, while Core cannot be told', () => {
  const blocked = (): ProviderAnswer => [403, { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' }];

  it.each([500, 503])('a refusal is kept and told later (%i)', async (status) => {
    await queueReply('telegram');
    instead[2] = blocked;
    coreAnswers = [status];
    await worker.processBatch();
    expect([job().status, delivery().channel_delivery]).toEqual(['pending', undefined]);

    worker.configure({ sb: stackDb.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: stackConfig.pluginSecretsMasterKey });
    await worker.processBatch();
    expect(said()).toHaveLength(2);
    expect(job().status).toBe('failed');
    expect(delivery()).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'telegram_403' });
  });

  it('a refused reply is really sent again once the platform’s team queues it anew', async () => {
    await queueReply('telegram');
    instead[2] = blocked;
    await worker.processBatch();
    expect([job().status, delivery().channel_delivery]).toEqual(['failed', 'failed']);

    expect(await requeueFailedJobs(config, [String(job().id)])).toBe(1);
    // It is on its way again, and what came before the refusal is not said twice.
    expect(delivery()).not.toHaveProperty('channel_delivery');
    instead = {};
    await worker.processBatch();
    const [first, , ...rest] = said();
    expect(words([first, ...rest])).toEqual(LONG.split(' '));
    expect(job().status).toBe('succeeded');
    expect(delivery()).toMatchObject({ channel_delivery: 'sent' });
    expect(delivery()).not.toHaveProperty('channel_delivery_error');
    // Only what failed is queued anew.
    expect(await requeueFailedJobs(config, [String(job().id)])).toBe(0);
  });

  it('a reply that went out is never reported as failed, however often Core is asked in vain', async () => {
    await queueReply('telegram', 'Your order ships today.');
    coreAnswers = Array.from({ length: 8 }, () => 500);
    for (let run = 0; run < 8; run += 1) await worker.processBatch();
    expect(said()).toEqual(['Your order ships today.']);
    expect([job().status, delivery().channel_delivery]).toEqual(['failed', 'sent']);
  });
});

describe('a file with a long text', () => {
  const queueFile = (provider: string) =>
    queue(provider, `${provider}_outbound_media`, {
      chat_id: '42', message_id: MESSAGE, text: LONG,
      attachments: [
        { url: 'https://core.example/a.pdf', kind: 'document', file_name: 'a.pdf', mime_type: 'application/pdf' },
        { url: 'https://core.example/b.pdf', kind: 'document', file_name: 'b.pdf', mime_type: 'application/pdf' },
      ],
    });

  it.each(['telegram', 'whatsapp', 'instagram'])('on %s: the file goes once, and the text goes on', async (provider) => {
    await queueFile(provider);
    await stoppedAt(3);
    await worker.processBatch();
    const files = calls.filter(({ body }) => body.document || (body.message as Row | undefined)?.attachment);
    expect(files).toHaveLength(2);
    const texts = said();
    expect(texts[3]).toBe(texts[2]);
    expect(words([...texts.slice(0, 3), ...texts.slice(4)])).toEqual(LONG.split(' '));
    // Meta reports later about the file by its id, so that is the one kept: the last file's.
    expect(delivery().channel_message_id).toBe({ telegram: String(said().length), whatsapp: `wamid.${said().length}`, instagram: `mid.${said().length}` }[provider]);
  });

  it('WhatsApp shows the customer the file’s own name', async () => {
    await queueFile('whatsapp');
    await worker.processBatch();
    expect(calls.map(({ body }) => (body.document as Row | undefined)?.filename).filter(Boolean)).toEqual(['a.pdf', 'b.pdf']);
  });
});

describe('the bot’s own screens', () => {
  const screens = (provider: string, texts: string[]) =>
    queue(provider, 'provider_outbound_action', { actions: texts.map((text) => ({ kind: 'send_message', chat_id: '42', text })) });

  it('one that was shown is not shown again when the next one fails', async () => {
    await screens('telegram', ['Welcome', 'Menu']);
    instead[2] = () => [502, { ok: false, description: 'Bad Gateway' }];
    await worker.processBatch();
    await worker.processBatch();
    expect(said()).toEqual(['Welcome', 'Menu', 'Menu']);
    expect(job().status).toBe('succeeded');
  });

  it('one in several messages goes on where it stopped', async () => {
    const answer = words([LONG]).slice(0, 150).join(' ');
    await screens('instagram', [answer]);
    await stoppedAt(2);
    await worker.processBatch();
    const [first, second, again, ...rest] = said();
    expect(again).toBe(second);
    expect([first, second, ...rest].join(' ')).toBe(answer);
  });

  it('a menu that shows this already is not sent once more', async () => {
    await queue('telegram', 'provider_outbound_action', {
      actions: [{ kind: 'edit_message', chat_id: '42', message_id: 7, text: 'Menu', send_on_edit_failure: true }],
    });
    instead[1] = () => [400, { ok: false, error_code: 400, description: 'Bad Request: message is not modified' }];
    await worker.processBatch();
    expect(calls.map(({ url }) => url.pathname.split('/').pop())).toEqual(['editMessageText']);
    expect(job().status).toBe('succeeded');
  });
});

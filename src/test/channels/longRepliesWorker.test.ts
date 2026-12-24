// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * A reply longer than one message of its provider goes out whole, in parts.
 *
 * The composer takes 50,000 characters; a provider's message holds 4,096
 * (Telegram, Bale, WhatsApp), 1,000 bytes (Instagram) or 10,000 (X), and a
 * WhatsApp message with buttons 1,024. The text is cut at a paragraph, line,
 * sentence or word border, the parts go in order, and a retry goes on with
 * the first part that has not gone out.
 *
 * Runs the real worker and the real provider clients; only the network
 * beyond Core is scripted.
 */
import { Router } from 'express';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { botProvider } from '../../../shared/channels/botProviders.js';
import { CORE_INTERNAL_SERVICE_NAME, INTERNAL_CHANNEL_ROUTES } from '../../../shared/channels/internalRoutes.js';
import { CORE_SECRET, INTEGRATION_ID, MASTER_KEY, WORKSPACE_ID, coreConfig, startCore, type RunningCore } from './coreWorkerHarness.js';
import { FakeChannelsDb } from './fakeChannelsDb.js';

const db = new FakeChannelsDb();
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => db.client(),
  getAnonClient: () => db.client(),
}));

vi.mock('../../../worker/channels/outboundMedia.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchOutboundMediaCandidate: async () => new Uint8Array([1, 2, 3]),
}));

const { storePluginSecret } = await import('../../../server/services/plugins/secrets.js');
const { splitText } = await import('../../../channels/providers/replyParts.js');
const { __channelsWorkerTesting } = await import('../../../worker/channels/index.js');

type Limit = { size: number; unit: 'chars' | 'utf8-bytes' };
/** The parts of a text, by a provider's limit. */
const splitOutboundText = (text: string, { size, unit }: Limit) =>
  splitText(text, size, (character) => (unit === 'chars' ? character.length : Buffer.byteLength(character))).map((part) => part.text);

const MESSAGE_ID = '1b4e28ba-2d11-4ab3-9c5e-0f6a1e2b3c4d';
const CREDENTIALS: Record<string, string> = {
  telegram: '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
  bale: '222222:BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB',
  whatsapp: JSON.stringify({ phone_number_id: '106540352242922', access_token: 'EAAtoken1234567890123456789' }),
  instagram: JSON.stringify({ ig_account_id: '17841405822304915', access_token: 'EAAtoken1234567890123456789' }),
  x: JSON.stringify({ api_key: 'key-0123456789', api_secret: 'secret-0123456789', access_token: '42-token', access_token_secret: 'token-secret-0123' }),
};

/** What reached the provider, and which of the coming sends it refuses (429). */
const wire = { sent: [] as any[], refuse: [] as boolean[], nextId: 500 };
const realFetch = globalThis.fetch;
const providerFetch: typeof fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (url.startsWith('http://127.0.0.1')) return realFetch(input, init);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const body = init?.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init?.body ?? '{}'));
  if (url.endsWith('/sendChatAction') || body.sender_action) return json({ ok: true, result: true });
  if (wire.refuse.shift()) {
    const code = url.includes('106540352242922') ? 131056 : 613;
    return json({ ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: 25 }, error: { message: 'rate limited', code } }, 429);
  }
  wire.sent.push(body);
  const id = ++wire.nextId;
  return json({ ok: true, result: { message_id: id }, message_id: `m_${id}`, messages: [{ id: `wamid.${id}` }], data: { dm_event_id: String(id) } });
};

/** The text of a provider request, whatever the provider's shape. */
const textOf = (body: any): string =>
  typeof body.text === 'string' ? body.text : body.message?.text ?? body.text?.body ?? body.interactive?.body?.text ?? '';
const buttonsOf = (body: any) => body.reply_markup ?? body.interactive?.action ?? body.message?.quick_replies ?? null;
const squash = (text: string) => text.replace(/\s+/g, '');
const bytes = (text: string) => Buffer.byteLength(text, 'utf8');

const EN = Array.from({ length: 400 }, (_, i) => `Step ${i + 1}: open the page and pay https://shop.example/pay/${i + 1}.`).join(' ');
const FA = Array.from({ length: 90 }, (_, i) => `گام ${i + 1}: صفحهٔ سفارش را باز کنید و مبلغ را بپردازید.`).join('\n');

describe('splitting a reply', () => {
  const limit = (provider: string): Limit => botProvider(provider).textLimit;

  it('a text that fits is sent exactly as written', () => {
    const text = '  Hello\n\n\nthere  ';
    expect(splitOutboundText(text, limit('telegram'))).toEqual([text]);
    expect(splitOutboundText('x'.repeat(4096), limit('telegram'))).toHaveLength(1);
    expect(splitOutboundText('x'.repeat(10_000), limit('x'))).toHaveLength(1);
  });

  it.each(['telegram', 'bale', 'whatsapp', 'x'])('%s: every part is within the limit and nothing is lost', (provider) => {
    const text = `${EN}\n\n${EN}`;
    const parts = splitOutboundText(text, limit(provider));
    expect(parts.length).toBeGreaterThan(1);
    for (const part of parts) expect(part.length).toBeLessThanOrEqual(limit(provider).size);
    expect(squash(parts.join(''))).toBe(squash(text));
    // A link is never cut in two.
    expect(parts.join('\n').match(/https:\S+\/pay\/\d+\./g)).toEqual(text.match(/https:\S+\/pay\/\d+\./g));
  });

  it('Instagram counts bytes: a Persian text gets shorter parts', () => {
    const parts = splitOutboundText(FA, limit('instagram'));
    for (const part of parts) expect(bytes(part)).toBeLessThanOrEqual(1000);
    expect(squash(parts.join(''))).toBe(squash(FA));
    expect(parts.every((part) => /^گام \d+:/.test(part))).toBe(true);
  });

  it('prefers a paragraph, then a line, then a sentence, then a word', () => {
    const chars = { size: 40, unit: 'chars' as const };
    expect(splitOutboundText(`First paragraph, it is here.\n\nSecond one. ${'y'.repeat(20)}`, chars)[0]).toBe('First paragraph, it is here.');
    expect(splitOutboundText(`First line, this one here.\nSecond one. ${'y'.repeat(20)}`, chars)[0]).toBe('First line, this one here.');
    expect(splitOutboundText(`First sentence is here now. Second ${'y'.repeat(20)}`, chars)[0]).toBe('First sentence is here now.');
    expect(splitOutboundText(`one two three four five six seven eight nine ten`, chars)[0]).toBe('one two three four five six seven eight');
  });

  it('a word longer than a message is cut between characters, never inside one', () => {
    const family = '👨‍👩‍👧‍👦';
    const parts = splitOutboundText(family.repeat(20), { size: 40, unit: 'chars' });
    expect(parts.join('')).toBe(family.repeat(20));
    for (const part of parts) expect(part.replaceAll(family, '')).toBe('');
    const persian = splitOutboundText('س'.repeat(1200), limit('instagram'));
    expect(persian.map((part) => part.length)).toEqual([500, 500, 200]);
  });

  it('a single character larger than a message still goes on', () => {
    expect(splitOutboundText('👨‍👩‍👧‍👦👨‍👩‍👧‍👦', { size: 4, unit: 'chars' }).join('')).toBe('👨‍👩‍👧‍👦👨‍👩‍👧‍👦');
  });
});

describe('a long reply reaches the customer whole', () => {
  let core: RunningCore;
  const reports: any[] = [];

  beforeAll(async () => {
    const router = Router();
    const identity = { ok: true, service: CORE_INTERNAL_SERVICE_NAME, build: 'test', routes: INTERNAL_CHANNEL_ROUTES };
    router.get('/ready', (_req, res) => { res.json(identity); });
    router.get('/auth-diagnostic', (_req, res) => { res.json(identity); });
    router.post('/outbound-result', (req, res) => { reports.push(req.body); res.json({ ok: true }); });
    core = await startCore(router);
    vi.stubGlobal('fetch', providerFetch);
  });
  afterAll(async () => {
    vi.unstubAllGlobals();
    await core.close();
  });
  beforeEach(() => {
    db.reset();
    reports.length = 0;
    Object.assign(wire, { sent: [], refuse: [], nextId: 500 });
    __channelsWorkerTesting.configure({ sb: db.client(), coreBaseUrl: core.url, coreSecret: CORE_SECRET, masterKey: MASTER_KEY });
  });

  async function queue(provider: string, jobType: string, payload: Record<string, unknown>) {
    db.newIntegration({ id: INTEGRATION_ID, workspace_id: WORKSPACE_ID, installation_id: 'inst-1', provider, status: 'connected' });
    await storePluginSecret(coreConfig, 'inst-1', botProvider(provider).secretKeys.live, CREDENTIALS[provider]);
    await db.client().from('channel_jobs').insert({
      provider, job_type: jobType, workspace_id: WORKSPACE_ID, integration_id: INTEGRATION_ID, payload,
    });
  }
  /** Runs the worker, bringing a waiting retry forward. */
  async function run() {
    for (const job of db.jobs) if (job.status === 'pending') job.available_at = new Date(0).toISOString();
    await __channelsWorkerTesting.processBatch();
  }
  const reply = (provider: string, text: string) =>
    queue(provider, `${provider}_outbound_message`, { chat_id: 42, text, message_id: MESSAGE_ID });

  it.each(['telegram', 'bale', 'whatsapp', 'instagram', 'x'])('%s: all of it, in order', async (provider) => {
    const text = EN.repeat(2);
    await reply(provider, text);
    await run();
    expect(wire.sent.length).toBeGreaterThan(1);
    expect(squash(wire.sent.map(textOf).join(''))).toBe(squash(text));
    expect(reports).toEqual([expect.objectContaining({ message_id: MESSAGE_ID, outcome: 'sent' })]);
    expect(String(reports[0].external_message_id)).toContain(String(wire.nextId));
    expect(db.jobs[0]).toMatchObject({ status: 'succeeded' });
  });

  it('a part the provider refuses for now goes out on the retry, and none goes twice', async () => {
    await reply('instagram', FA);
    // Longer than the client waits by itself.
    wire.refuse = [false, false, true, true, true];
    await run();
    expect(wire.sent).toHaveLength(2);
    expect(reports).toEqual([]);
    expect(db.jobs[0]).toMatchObject({ status: 'pending' });

    await run();
    expect(squash(wire.sent.map(textOf).join(''))).toBe(squash(FA));
    expect(reports).toEqual([expect.objectContaining({ outcome: 'sent' })]);
  }, 15_000);

  it.each(['whatsapp', 'instagram'])('%s: what the file\'s message cannot hold of the text follows the file, and nothing is lost', async (provider) => {
    await queue(provider, `${provider}_outbound_media`, {
      chat_id: '42', text: EN, message_id: MESSAGE_ID,
      attachments: [{ url: 'https://cdn.example.test/a.jpg', kind: 'photo' }],
    });
    wire.refuse = [false, false, true];
    await run();
    await run();
    const [file, ...texts] = wire.sent;
    expect(JSON.stringify(file)).toContain('https://cdn.example.test/a.jpg');
    // A WhatsApp caption holds the beginning; Instagram has none.
    const caption: string = file.image?.caption ?? '';
    expect(!!caption).toBe(provider === 'whatsapp');
    expect(squash([caption, ...texts.map(textOf)].join(''))).toBe(squash(EN));
    // The reply's provider id stays the file's.
    expect(String(reports[0].external_message_id)).toContain('501');
    expect(reports).toHaveLength(1);
  });

  it.each([
    ['whatsapp', 'document', 'x'.repeat(1024), 1],
    ['whatsapp', 'document', `${'x'.repeat(1000)} ${'y'.repeat(100)}`, 2],
    ['whatsapp', 'audio', 'Listen to this', 2],
    ['telegram', 'photo', 'x'.repeat(1024), 1],
    ['telegram', 'photo', `${'x'.repeat(1000)} ${'y'.repeat(3000)}`, 2],
    ['telegram', 'audio', 'Listen to this', 1],
    ['bale', 'photo', 'Photos of your order', 1],
    ['instagram', 'photo', 'Photos of your order', 2],
    ['x', 'document', 'x'.repeat(3000), 1],
  ])('%s %s: the text goes with the file as far as it fits, the rest after it (%#)', async (provider, kind, text, messages) => {
    await queue(provider, `${provider}_outbound_media`, {
      chat_id: '42', text, message_id: MESSAGE_ID,
      attachments: [{ url: 'https://cdn.example.test/a', kind }],
    });
    await run();
    expect(wire.sent).toHaveLength(messages);
    const said = wire.sent.map((body) => body.caption ?? body[body.type]?.caption ?? textOf(body)).join('');
    expect(squash(said).replace(/https:\S+$/, '')).toBe(squash(text));
    expect(reports).toEqual([expect.objectContaining({ outcome: 'sent' })]);
  });

  const BUTTONS = { inline_keyboard: [[{ text: 'Back', callback_data: 'tg:menu' }]] };
  const screen = (provider: string, action: Record<string, unknown>) =>
    queue(provider, 'provider_outbound_action', { actions: [{ chat_id: 42, reply_markup: BUTTONS, ...action }] });

  it('WhatsApp: a help article longer than a message with buttons arrives whole, buttons last', async () => {
    const text = EN.slice(0, 3200);
    await screen('whatsapp', { kind: 'send_message', text });
    await run();
    expect(squash(wire.sent.map(textOf).join(''))).toBe(squash(text));
    expect(wire.sent.map((body) => !!buttonsOf(body))).toEqual([false, true]);
    // A message with buttons holds less.
    expect(textOf(wire.sent[1]).length).toBeLessThanOrEqual(1024);
  });

  it('Telegram: an answer over the limit is still shown, buttons on its last part', async () => {
    const answer = EN.slice(0, 4000);
    const question = 'How do I pay? '.repeat(35).trim();
    await screen('telegram', {
      kind: 'edit_message', message_id: 7, parse_mode: 'HTML', send_on_edit_failure: true,
      text: `<b>${question}</b>\n\n${answer} &amp; more`,
    });
    wire.refuse = [false, true];
    await run();
    expect(wire.sent).toHaveLength(1);
    await run();
    expect(wire.sent).toHaveLength(2);
    expect(wire.sent[0]).toMatchObject({ message_id: 7 });
    expect(wire.sent.every((body) => textOf(body).length <= 4096 && !body.parse_mode)).toBe(true);
    expect(squash(wire.sent.map(textOf).join(''))).toBe(squash(`${question}${answer} & more`));
    expect(wire.sent.map((body) => !!buttonsOf(body))).toEqual([false, true]);
  });

  it('Telegram counts the text without its markup: a screen that fits keeps its formatting', async () => {
    const text = `<b>${'x'.repeat(4000)}</b>${'<i>y</i>'.repeat(90)}`;
    await screen('telegram', { kind: 'send_message', parse_mode: 'HTML', text });
    await run();
    expect(wire.sent).toEqual([expect.objectContaining({ text, parse_mode: 'HTML', reply_markup: BUTTONS })]);
  });
});

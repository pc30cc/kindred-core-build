// @vitest-environment node
/**
 * A reply longer than one message of Telegram or Bale: it leaves in parts,
 * whole and in order, the keyboard under the last and a file with as much of
 * its text as a caption holds. What the bot shows on its own (a FAQ answer) is
 * whole too: the worker cuts it (longRepliesWorker.test.ts). A picture that is too large for one goes as a file.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(holder.db as FakeServiceDb) }));

const { botApiFor } = await import('../../../worker/channels/botApi.js');
const { buildFaqAnswer, listFaqItems } = await import('../../../server/services/channels/telegram/menu.js');
const { parseTelegramSettings } = await import('../../../server/services/channels/telegram/settings.js');

const HOSTS = { telegram: 'https://api.telegram.org', bale: 'https://tapi.bale.ai' };
const credential = (apiRoot: string) => ({ token: '111111:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA', apiRoot });

type Call = { method: string; body: Record<string, unknown> };
/** What the provider was sent. `answers` replaces the good answer of the next calls. */
let calls: Call[];
let answers: Array<{ status: number; body: Record<string, unknown> } | undefined>;

beforeEach(() => {
  calls = [];
  answers = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body));
    calls.push({ method: String(url).split('/').pop()!, body });
    const answer = answers.shift() ?? { status: 200, body: { ok: true, result: { message_id: calls.length } } };
    return new Response(JSON.stringify(answer.body), { status: answer.status });
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const words = (count: number) => Array.from({ length: count }, (_, index) => `سلام${index}`);
const texts = () => calls.filter((call) => call.method === 'sendMessage').map((call) => String(call.body.text));

describe.each(Object.entries(HOSTS))('a long reply on %s', (provider, apiRoot) => {
  const api = botApiFor(provider);

  it('leaves in parts, in order, with nothing lost and the keyboard under the last', async () => {
    const replyMarkup = { inline_keyboard: [[{ text: 'منو', callback_data: 'tg:menu' }]] };
    const said = words(1500);
    const sent = await api.sendMessage(credential(apiRoot), { chatId: 42, text: said.join(' '), replyMarkup });
    expect(texts().length).toBeGreaterThan(2);
    expect(Math.max(...texts().map((text) => text.length))).toBeLessThanOrEqual(4096);
    expect(texts().join(' ').split(' ')).toEqual(said);
    expect(calls.map((call) => call.body.reply_markup)).toEqual([...texts().slice(1).map((): undefined => undefined), replyMarkup]);
    expect(sent.message_id).toBe(calls.length);
  });

  it('carries what fits in the caption of a file, and the rest right after it', async () => {
    const said = words(400);
    const file = { chatId: 42, kind: 'document', caption: said.join(' ') };
    const byLink = await api.sendMedia(credential(apiRoot), { ...file, url: 'https://files.example.com/a.pdf' });
    const byUpload = await api.sendMediaBytes!(credential(apiRoot), { ...file, bytes: new Uint8Array([1, 2, 3]), fileName: 'a.pdf' });
    expect(calls.map((call) => call.method)).toEqual(['sendDocument', 'sendMessage', 'sendDocument', 'sendMessage']);
    expect([byLink.message_id, byUpload.message_id]).toEqual([1, 3]);
    for (const [media, after] of [calls.slice(0, 2), calls.slice(2)]) {
      expect(String(media.body.caption).length).toBeLessThanOrEqual(1024);
      expect(`${media.body.caption} ${after.body.text}`.split(' ')).toEqual(said);
    }
  });
});

describe('a text without a good place to cut', () => {
  const cut = async (text: string) => {
    await botApiFor('telegram').sendMessage(credential(HOSTS.telegram), { chatId: 42, text });
    return texts();
  };

  it.each([['an emoji of several signs', '👨‍👩‍👧‍👦'], ['a letter and its mark', 'مَ']])('is not cut inside %s', async (_, one) => {
    const parts = await cut(`a${one.repeat(3000)}`);
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.join('')).toBe(`a${one.repeat(3000)}`);
    expect(parts.map((part) => part.replace(/^a/, '').replaceAll(one, ''))).toEqual(parts.map(() => ''));
  });

  it('is not cut inside a link that fits the next message', async () => {
    const link = `https://shop.example.com/${'a'.repeat(3000)}`;
    expect(await cut(`${'word '.repeat(300)}${link} is yours`)).toEqual(['word '.repeat(300).trim(), `${link} is yours`]);
  });
});

describe('a reply that needs no cutting', () => {
  const api = botApiFor('telegram');

  it('is one message, as it was written', async () => {
    await api.sendMessage(credential(HOSTS.telegram), { chatId: 42, text: 'Your order\n\nships today.' });
    await api.sendMedia(credential(HOSTS.telegram), { chatId: 42, kind: 'photo', url: 'https://files.example.com/a.jpg', caption: null });
    expect(texts()).toEqual(['Your order\n\nships today.']);
    expect(calls.map((call) => call.method)).toEqual(['sendMessage', 'sendPhoto']);
    expect(calls[1].body.caption).toBeUndefined();
  });

  it('is a picture too large for one: it goes as a file, its text with it', async () => {
    const picture = { chatId: 42, kind: 'image', bytes: new Uint8Array([1, 2, 3]), fileName: 'page.png', mimeType: 'image/png', caption: 'The whole page' };
    answers = [{ status: 400, body: { ok: false, error_code: 400, description: 'Bad Request: PHOTO_INVALID_DIMENSIONS' } }];
    expect(await api.sendMediaBytes!(credential(HOSTS.telegram), picture)).toEqual({ message_id: 2 });
    expect(calls.map(({ method, body }) => [method, body.caption])).toEqual([['sendPhoto', 'The whole page'], ['sendDocument', 'The whole page']]);

    // Where the picture is not what is refused, one refusal is enough.
    answers = [{ status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } }];
    await expect(api.sendMediaBytes!(credential(HOSTS.telegram), picture)).rejects.toMatchObject({ httpStatus: 403 });
    expect(calls).toHaveLength(3);
  });

  it('is one of our own screens: its markup is never cut in two', async () => {
    await api.sendMessage(credential(HOSTS.telegram), { chatId: 42, text: `<b>${'x'.repeat(5000)}</b>`, parseMode: 'HTML' });
    expect(calls).toHaveLength(1);
  });
});

describe('a part the provider does not take at once', () => {
  const api = botApiFor('telegram');
  const send = () => api.sendMessage(credential(HOSTS.telegram), { chatId: 42, text: words(1200).join(' ') });

  const tooMany = (seconds: number) =>
    ({ status: 429, body: { ok: false, error_code: 429, description: 'Too Many Requests', parameters: { retry_after: seconds } } });

  it('is waited for where that takes seconds; the first is not sent twice', async () => {
    vi.useFakeTimers();
    answers = [undefined, tooMany(2)];
    const sent = send();
    await vi.advanceTimersByTimeAsync(1_900);
    expect(calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(200);
    await sent;
    expect(new Set(texts()).size).toBe(texts().length - 1);
    expect(texts()[1]).toBe(texts()[2]);
  });

  it('is the caller’s to try again where it takes longer, with how long', async () => {
    answers = [undefined, tooMany(25)];
    await expect(send()).rejects.toMatchObject({ retryable: true, retryAfterSeconds: 25 });
    expect(calls).toHaveLength(2);
  });

  it('fails for good when it is refused', async () => {
    answers = [undefined, { status: 403, body: { ok: false, error_code: 403, description: 'Forbidden: bot was blocked by the user' } }];
    await expect(send()).rejects.toMatchObject({ httpStatus: 403, retryable: false });
    expect(calls).toHaveLength(2);
  });

  it('is asked for again with the whole job while nothing has gone out', async () => {
    answers = [{ status: 502, body: { ok: false, description: 'Bad Gateway' } }];
    await expect(send()).rejects.toMatchObject({ retryable: true });
    expect(calls).toHaveLength(1);
  });
});

it('a FAQ answer the bot shows is whole, whatever was saved', async () => {
  const db = createFakeServiceDb();
  holder.db = db;
  db.tables.ai_agent_qna = [
    { id: 'long', workspace_id: 'ws-1', enabled: true, locale: 'en', question: 'q'.repeat(500), answer: 'a'.repeat(4000), updated_at: '2026-01-02T00:00:00Z' },
    { id: 'short', workspace_id: 'ws-1', enabled: true, locale: 'en', question: 'When?', answer: 'Today.', updated_at: '2026-01-01T00:00:00Z' },
  ];
  const items = await listFaqItems({} as ServerConfig, 'ws-1', 'en');
  const screens = items.map((_, index) => buildFaqAnswer(parseTelegramSettings({}), items, 'en', index).text.replace(/<\/?b>/g, ''));
  expect(screens[0]).toBe(`${'q'.repeat(500)}\n\n${'a'.repeat(4000)}`);
  expect(screens[1]).toBe('When?\n\nToday.');
});

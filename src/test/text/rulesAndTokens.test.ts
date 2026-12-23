// @vitest-environment node
/**
 * Patterns with a repeat in them, over text from outside: a crawl rule with
 * stars, the slashes that end an address, a token in a log line, an e-mail
 * address in a message, the wording of an unsure answer, a shop's event. Each
 * reads the text once, and says what it always said.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));

import { jsonBodyClassOf } from '../../../server/middleware/bodyParsers.js';
import { canonicalize, isPathAllowed } from '../../../server/services/ai-agent/crawler/urlRules.js';
import { repairCommerceLinks } from '../../../server/services/ai-agent/commerce-tools/answerLinks.js';
import { postValidateAnswer } from '../../../server/services/ai-agent/policy.js';
import { redactToken as redactInClient } from '../../../channels/providers/telegram/client.js';
import { normalizeTelegramUpdate } from '../../../server/services/channels/telegram/normalize.js';
import { normalizeWooCommerceProduct } from '../../../server/services/commerce/connectors/woocommerce.js';
import { scrubPii } from '../../../server/services/privacy/scrub.js';
import { classifyProviderFailure } from '../../../shared/ai/failover.js';
import { readProviderErrorMessage } from '../../../shared/ai/parse.js';
import { redactToken } from '../../../shared/channels/redact.js';
import { normalizeHostname } from '../../../shared/net/hostGuard.js';
import { expectQuick, expectQuickUpTo, full } from './fixtures.js';

const matches = (path: string, rule: string) =>
  isPathAllowed(`https://shop.example.ir${path}`, { include: [rule], exclude: [] }).allowed;

/** Every text of up to `length` of the characters given. */
function texts(chars: string, length: number): string[] {
  const all = [''];
  for (let from = 0, i = 0; i < length; i++) {
    const until = all.length;
    for (; from < until; from++) for (const char of chars) all.push(all[from] + char);
  }
  return all;
}

describe('crawl rules', () => {
  it('a star stands for any characters, and the rule for the whole path', () => {
    expect(matches('/blog/2026/post', '/blog/*')).toBe(true);
    expect(matches('/blog', '/blog/*')).toBe(false);
    expect(matches('/en/blog/post.html', '*/blog/*.html')).toBe(true);
    expect(matches('/en/blog/post.html5', '*/blog/*.html')).toBe(false);
    expect(matches('/shop/a.b', '/shop/a.*')).toBe(true);
    expect(matches('/shop/axb', '/shop/a.*')).toBe(false);
    expect(matches('/', '*')).toBe(true);
    // Without a star: the path itself and what is under it.
    expect(matches('/blog/post', '/blog')).toBe(true);
    expect(matches('/blogger', '/blog')).toBe(false);
  });

  it('every short rule with stars reads as the same rule with ".*"', () => {
    const paths = texts('ab/', 5).map((path) => `/${path}`);
    for (const rule of texts('a/*', 4).filter((rule) => rule.includes('*'))) {
      const pattern = new RegExp(`^${rule.split('*').join('.*')}$`);
      expect(paths.filter((path) => matches(path, rule)), rule).toEqual(paths.filter((path) => pattern.test(path)));
    }
  });

  it('many stars and a long address', async () => {
    const base = full('a', 200, 'https://shop.example.ir/');
    await expectQuick(() => isPathAllowed(base, { include: [], exclude: ['/*a*a*a*a*b'] }), 'a short address');
    const long = full('a', 2_000_000, 'https://shop.example.ir/');
    for (const rule of ['/*a*a*a*a*a*a*b', `/${'*a'.repeat(249)}b`, `/*${'a'.repeat(240)}b*${'a'.repeat(240)}b`, `/*b${'a'.repeat(490)}*`]) {
      await expectQuick(() => isPathAllowed(long, { include: [], exclude: [rule] }), rule);
    }
  }, 60_000);
});

describe('slashes at the end of an address', () => {
  it('are taken off, and the root keeps its own', () => {
    expect(canonicalize('/a//b///', 'https://shop.example.ir').url).toBe('https://shop.example.ir/a//b');
    expect(canonicalize('https://shop.example.ir').url).toBe('https://shop.example.ir/');
    expect(canonicalize('https://shop.example.ir///').url).toBe('https://shop.example.ir/');
    expect(jsonBodyClassOf('/API/Widget//')).toBe('public');
    expect(normalizeHostname('Shop.example.ir..')).toBe('shop.example.ir');
  });

  it('a long run of them inside it', async () => {
    const path = (size: number) => full('/', size, '', 'x/');
    await expectQuickUpTo(2_000_000, path, (text) => canonicalize(`https://shop.example.ir${text}`), 'a link of a page');
    await expectQuickUpTo(2_000_000, path, jsonBodyClassOf, 'the path of a request');
    await expectQuickUpTo(2_000_000, (size) => full('.', size, '', 'x'), normalizeHostname, 'the dots of a host');
  }, 60_000);
});

describe('tokens in a text', () => {
  const TOKEN = '1234567890:AAH_abc-DEFghiJKLmnoPQRstuVWXyz01234';

  it.each([['shared', redactToken], ['the Telegram client', redactInClient]])('%s', async (_name, redact) => {
    expect(redact(`POST /bot${TOKEN}/getMe, 12:30, 1234567:short`)).toBe('POST /bot[REDACTED_BOT_TOKEN]/getMe, 12:30, 1234567:short');
    expect(redact(`${TOKEN} ${TOKEN}:${TOKEN}`)).toBe('[REDACTED_BOT_TOKEN] [REDACTED_BOT_TOKEN]:[REDACTED_BOT_TOKEN]');
    for (const piece of ['1', '123456', '123456:', '123456:A', '1:']) {
      await expectQuickUpTo(1_000_000, (size) => full(piece, size), redact, piece);
    }
  }, 60_000);
});

describe('an address written in a message', () => {
  it('is taken out, and a long word is read once', async () => {
    expect(scrubPii('Write to sara.k+1@mail.example.com or 0912 123 4567.').text).toBe('Write to [email-redacted] or [phone-redacted].');
    for (const piece of ['a', '1', 'a.', 'a@']) await expectQuickUpTo(150_000, (size) => full(piece, size), scrubPii, piece);
  }, 60_000);
});

describe('the file of a bot message', () => {
  const update = (message: Record<string, unknown>) =>
    normalizeTelegramUpdate({ update_id: 1, message: { chat: { id: 5 }, ...message } }, { workspaceId: 'w', integrationId: 'i', provider: 'bale' });

  it('is named by a file id or an address of ordinary length', () => {
    const url = full('a1', 1_500, 'https://media.example.com/?signature=');
    expect(update({ photo: [{ file_id: 'small' }, { file_id: url, file_size: 9 }] })?.attachments).toEqual([{ fileId: url, kind: 'photo', size: 9 }]);
    expect(update({ document: { file_id: 'BQACAgQAAx', file_name: 'a.pdf', mime_type: 'application/pdf' } })?.attachments)
      .toEqual([{ fileId: 'BQACAgQAAx', kind: 'document', fileName: 'a.pdf', mimeType: 'application/pdf', size: null }]);
  });

  it('a longer one names no file, and the text still arrives', () => {
    const file = { file_id: full('1', 900_000) };
    expect(update({ photo: [file] }) === null).toBe(true);
    const withText = update({ voice: file, caption: 'سلام' });
    expect([withText?.text, withText?.attachments?.length]).toEqual(['سلام', 0]);
  });
});

describe('an unsure answer', () => {
  it('is read in every language, whatever the blanks in it', () => {
    for (const answer of [
      'I do not know.', "I don't know that", "Sorry, I'm not sure about it", 'I do not have enough information on it',
      'پاسخ این سوال را نمی‌دانم', 'پاسخ را نمی دانم', 'اطلاعات کافی ندارم', 'اطلاعات\nکافی   ندارم', 'مطمئن نیستم',
      'Bu konuda bilgim yok', 'yeterli bilgiye sahip değilim', 'لا أعرف',
    ]) expect(postValidateAnswer(answer), answer).toEqual({ ok: false, reason: 'model_unsure' });
    for (const answer of ['Returns are free for 7 days.', 'پاسخ سوال شما: ارسال رایگان است', 'اطلاعات کافی در صفحه هست']) {
      expect(postValidateAnswer(answer), answer).toEqual({ ok: true });
    }
  });

  it('a long run of blanks', async () => {
    for (const start of ['پاسخ', 'اطلاعات', 'مطمئن', 'yeterli bilgi', 'i', 'لا']) {
      await expectQuickUpTo(300_000, (size) => full(' \n', size, start, '.'), postValidateAnswer, start);
    }
  }, 60_000);
});

describe('a shop link in an answer', () => {
  it('keeps the punctuation after it, and a long run of that is read once', async () => {
    const store = 'https://shop.example.ir/product/shoes';
    expect(repairCommerceLinks(`ببینید: ${store}?!. و ${store}/x..y،`, [store])).toBe(`ببینید: ${store}?!. و ${store}،`);
    await expectQuickUpTo(100_000, (size) => full('.', size, 'https://shop.example.ir/', 'x'), (text) => repairCommerceLinks(text, [store]), 'dots');
  }, 60_000);
});

describe('what an AI provider says is wrong', () => {
  it('is read from the start of its message, however long it is', async () => {
    const failure = (message: string) => classifyProviderFailure({ status: 400, message: readProviderErrorMessage({ error: { message } }) });
    expect(failure('The model `gpt-4-turbo` has been deprecated')).toBe('model_unavailable');
    expect(readProviderErrorMessage({ error: {} })).toBeUndefined();
    await expectQuickUpTo(400_000, (size) => full('model ', size), failure, 'a long message');
  }, 60_000);
});

describe('an event of a shop', () => {
  it('of the largest size, whatever its texts hold', async () => {
    for (const piece of ['<', '<b', ' ', '<a href="', '1']) {
      await expectQuickUpTo(240_000, (size) => full(piece, size), (text) => normalizeWooCommerceProduct({
        externalId: '1', title: `کفش ${text}`, shortDescription: text, sku: text, regularPrice: { amountMinor: `${text}.` },
      }), piece);
    }
  }, 60_000);
});

// @vitest-environment node
/**
 * What the bot's menu shows: one icon before a title, a field hint of whole
 * words, a menu button with one name, and help articles read to their
 * end with their links.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({}) }));

const { articleScreen, buildArticleView, buildFaqAnswer, buildOfflineScreen, buildReplyKeyboard, matchReplyKeyboardCommand } =
  await import('../../../server/services/channels/telegram/menu.js');
const { buildTelegramCommandList, parseTelegramSettings } = await import('../../../server/services/channels/telegram/settings.js');
const { renderBotText } = await import('../../../shared/channels/botProviders.js');

type Button = { text: string; callback_data?: string };
const LOCALES = ['en', 'fa', 'tr'] as const;
const settings = (over: Record<string, unknown> = {}) => parseTelegramSettings(over);
const buttons = (screen: { replyMarkup: Record<string, unknown> }) => ((screen.replyMarkup.inline_keyboard ?? screen.replyMarkup.keyboard) as Button[][]).flat();
const article = (content: string) => ({ id: 'b3c1f0aa-0000-4000-8000-000000000001', title: 'Returns', excerpt: '', content, slug: 'returns' });

describe('the way back to a list', () => {
  const faq = [{ id: 'q-1', question: 'Q', answer: 'A' }];

  it.each(LOCALES)('%s: has one icon', (locale) => {
    expect(buttons(buildFaqAnswer(settings(), faq, locale, 0))[0].text).toMatch(/^❓ [^❓]+$/u);
    expect(buttons(buildArticleView(settings(), article('<p>a</p>'), locale))[0].text).toMatch(/^📚 [^📚]+$/u);
  });

  it('a title the team wrote without one gets it', () => {
    expect(buttons(buildFaqAnswer(settings({ locales: { en: { faqTitle: 'Questions' } } }), faq, 'en', 0))[0].text).toBe('❓ Questions');
  });
});

describe('the hint in the message field', () => {
  const hint = (value: { replyMarkup: Record<string, unknown> } | Record<string, unknown>) =>
    ((value as { replyMarkup?: Record<string, unknown> }).replyMarkup ?? value as Record<string, unknown>).input_field_placeholder as string;

  it.each(LOCALES)('%s: the built-in one is whole', (locale) => {
    const shown = hint(buildReplyKeyboard(settings(), locale));
    expect(shown.length).toBeLessThanOrEqual(64);
    expect(shown).not.toContain('…');
    // Also where the form saved the built-in texts with the rest.
    expect(hint(buildReplyKeyboard(settings({ locales: settings().locales }), locale))).toBe(shown);
  });

  it('one the team wrote is shown as written, cut after a word when it is too long', () => {
    const own = (menuHint: string) => hint(buildReplyKeyboard(settings({ locales: { en: { menuHint } } }), 'en'));
    expect(own('Ask us anything')).toBe('Ask us anything');
    const long = 'Choose one of the options below or write whatever you would like to ask our team';
    expect(own(long)).toBe('Choose one of the options below or write whatever you would…');
    const away = buildOfflineScreen(settings({ locales: { en: { offlineInputHint: long } } }), 'en', 'en', { locked: true });
    expect(hint(away)).toBe('Choose one of the options below or write whatever you would…');
  });
});

describe('the menu button', () => {
  it.each([['en', 'New conversation'], ['fa', 'شروع گفتگوی تازه'], ['tr', 'Yeni sohbet']] as const)('%s: has one name, on the keyboard and in the commands', (locale, label) => {
    const button = buttons({ replyMarkup: buildReplyKeyboard(settings(), locale) }).at(-1)!.text;
    expect(button).toBe(`🆕 ${label}`);
    expect(matchReplyKeyboardCommand(settings(), button)).toBe('new');
    expect(buildTelegramCommandList(settings(), locale).find((entry) => entry.command === 'new')!.description).toBe(label);
  });

  it('a saved copy of the old built-in label reads as the new one; the team\'s own stays', () => {
    const saved = settings({ commands: { new: 'Start a new conversation' }, commandLocales: { fa: { new: 'شروع گفتگوی تازه' }, tr: { new: 'Yeni destek' } } });
    expect([saved.commandLocales.en.new, saved.commandLocales.fa.new, saved.commandLocales.tr.new]).toEqual(['New conversation', 'شروع گفتگوی تازه', 'Yeni destek']);
  });

  it('a tap on a keyboard sent before is still a tap', () => {
    for (const label of ['🆕 شروع گفتگوی تازه', '🆕 Start a new conversation', '🆕 Yeni görüşme başlat']) {
      expect(matchReplyKeyboardCommand(settings(), label)).toBe('new');
    }
    expect(matchReplyKeyboardCommand(settings(), 'I want a new conversation')).toBeNull();
  });
});

describe('a help article', () => {
  const body = (content: string, page = 0) => articleScreen(article(content), page).text.split('</b>\n\n')[1];

  it('keeps its web links, and only those', () => {
    expect(body('<p>See <a href="https://a.example/x?b=1&amp;c=%22">our <b>terms</b> &lt;1&gt;</a> or <a href="/returns">returns</a>.</p>'))
      .toBe('See <a href="https://a.example/x?b=1&amp;c=%22">our terms &lt;1&gt;</a> or returns.');
    for (const href of ['javascript:alert(1)', 'tg://resolve?domain=x', 'mailto:a@b.example', '//a.example', 'https://', 'data:text/html,x']) {
      expect(body(`<p><a href="${href}">x</a></p>`)).toBe('x');
    }
    expect(body('Read [the terms](https://a.example/my_terms "Terms") and [x](javascript:1)'))
      .toBe('Read <a href="https://a.example/my_terms">the terms</a> and x');
    expect(body(`<p><a href='https://a.example/"><b>'>x</a></p>`)).not.toContain('"><b>');
    expect(body('<p><a href="https://a.example/">https://a.example/</a> <a href="https://b.example/">open</p>'))
      .toBe('https://a.example/ <a href="https://b.example/">open</a>');
  });

  it('writes the address out where the channel shows no links', () => {
    const { text } = articleScreen(article('<p>See <a href="https://a.example/x?b=1&amp;c=2">the terms</a>.</p>'));
    expect(renderBotText('telegram', text, 'HTML').text).toContain('<a href=');
    for (const provider of ['bale', 'whatsapp', 'instagram']) {
      expect(renderBotText(provider, text, 'HTML').text).toContain('See the terms (https://a.example/x?b=1&c=2).');
    }
  });

  it('a long one goes on, page by page, to its last word', () => {
    const words = Array.from({ length: 1500 }, (_, i) => `word${i}`);
    const content = `<p>${words.join(' ')} <a href="https://a.example/">end</a></p>`;
    const { pages } = articleScreen(article(content));
    expect(pages).toBeGreaterThan(2);
    const read = Array.from({ length: pages }, (_, page) => body(content, page));
    expect(read.join(' ').split(/\s+/).slice(0, 1500)).toEqual(words);
    expect(read.at(-1)).toContain('<a href="https://a.example/">end</a>');
    for (const page of read) expect(page.length).toBeLessThanOrEqual(3300);

    const nav = (page?: number) => buttons(buildArticleView(settings(), article(content), 'en', 'en', page)).map((b) => b.callback_data);
    expect(nav()).toEqual([`tg:kb:a:${article('').id}:p:1`, 'tg:kb', 'tg:menu']);
    expect(nav(1).slice(0, 2)).toEqual([`tg:kb:a:${article('').id}:p:0`, `tg:kb:a:${article('').id}:p:2`]);
    // Telegram carries at most 64 bytes in a button.
    for (const data of nav(1)) expect(Buffer.byteLength(data!)).toBeLessThanOrEqual(64);
    expect(buttons(buildArticleView(settings(), article('<p>short</p>'), 'en')).map((b) => b.callback_data)).toEqual(['tg:kb', 'tg:menu']);
  });

  it('a link over a page\'s end opens from both', () => {
    const content = `<p>${'a '.repeat(1500)}<a href="https://a.example/">${'b '.repeat(400)}</a></p>`;
    for (const page of [0, 1]) expect(body(content, page).match(/<a href="https:\/\/a\.example\/">[^<]*<\/a>/g)).toHaveLength(1);
  });
});

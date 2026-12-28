/**
 * Workspace-level Telegram settings: parsing, entitlement gating, locale
 * fallback and slash-command recognition.
 *
 * Entitlement checks are mocked at the billing boundary only — everything
 * else is the real production code.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { BOT_PROVIDERS } from '../../../shared/channels/botProviders';
import { commandLimit, textLimit, type TextKey } from '../../features/plugins/messaging/messenger';

const moduleAccess = vi.fn(async (..._args: unknown[]) => ({ allowed: true }));

vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>().catch(() => ({}));
  return { ...actual, checkModuleAccess: (...args: unknown[]) => moduleAccess(...args) };
});

// The Super Admin master switch lives on the plugin platform state; stub it
// so entitlement gating can be tested without a database.
const platformPolicy = vi.fn(async (..._args: unknown[]): Promise<{ policy: Record<string, unknown> }> => ({ policy: {} }));
vi.mock('../../../server/services/plugins/state.js', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>().catch(() => ({}));
  return { ...actual, getPlatformState: (...args: unknown[]) => platformPolicy(...args) };
});

const settings = await import('../../../server/services/channels/telegram/settings.js');
const {
  defaultTelegramSettings,
  parseTelegramSettings,
  resolveTelegramHandlingMode,
  sanitizeTelegramSettingsForSave,
  resolveLocalizedMessage,
  normalizeLocale,
  commandKeyFromText,
  buildTelegramCommandList,
  messageKeyForCommand,
} = settings;

const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'service' } as ServerConfig;

beforeEach(() => {
  moduleAccess.mockReset();
  moduleAccess.mockResolvedValue({ allowed: true });
  platformPolicy.mockReset();
  platformPolicy.mockResolvedValue({ policy: {} });
});

describe('settings parsing', () => {
  it('produces a complete, safe object from empty input', () => {
    const parsed = parseTelegramSettings(undefined);
    expect(parsed.handlingMode).toBe('human_only');
    for (const locale of settings.TELEGRAM_LOCALES) {
      for (const key of settings.TELEGRAM_MESSAGE_KEYS) {
        expect(parsed.locales[locale][key].trim()).not.toBe('');
      }
    }
    for (const key of settings.TELEGRAM_COMMAND_KEYS) {
      expect(parsed.commands[key].trim()).not.toBe('');
    }
  });

  it.each(BOT_PROVIDERS.map((bot) => [bot.id, bot] as const))('starts with texts that fit %s, its buttons too', (_id, bot) => {
    const { locales, commandLocales } = defaultTelegramSettings();
    for (const locale of settings.TELEGRAM_LOCALES) {
      const { offline: _offline, fallback: _fallback, ...sent } = locales[locale];
      for (const [key, text] of Object.entries(sent)) {
        expect(text.length, `${locale} ${key}`).toBeLessThanOrEqual(textLimit(bot, key as TextKey));
      }
      for (const key of settings.TELEGRAM_COMMAND_KEYS) {
        // It has no button, only a line in Telegram's and Bale's list of commands.
        if (key === 'start' && !bot.supportsCommands) continue;
        expect(commandLocales[locale][key].length, `${locale} ${key}`).toBeLessThanOrEqual(commandLimit(bot, key));
      }
    }
  });

  it('keeps stored values and ignores unknown junk', () => {
    const parsed = parseTelegramSettings({
      handlingMode: 'ai_first',
      profile: { name: 'Support' },
      locales: { fa: { welcome: 'سلام' } },
      commands: { start: 'شروع' },
      somethingElse: { nested: true },
    });
    expect(parsed.handlingMode).toBe('ai_first');
    expect(parsed.profile.name).toBe('Support');
    expect(parsed.locales.fa.welcome).toBe('سلام');
    expect(parsed.commands.start).toBe('شروع');
    expect(parsed).not.toHaveProperty('somethingElse');
  });

  it('rejects an invalid handling mode', () => {
    expect(parseTelegramSettings({ handlingMode: 'skynet' }).handlingMode).toBe('human_only');
  });

  it('a stored built-in text that promised a quick answer is read as today’s', () => {
    const old = {
      en: ['Our team is offline right now — your message was saved and will be answered soon.', '✅ Connected to {department}. A teammate from this department will reply here shortly.'],
      fa: ['همکاران ما در حال حاضر آنلاین نیستند؛ پیام شما ثبت شد و به‌زودی پاسخ داده می‌شود.', '✅ به بخش {department} وصل شدید. همکاران این بخش به‌زودی همین‌جا پاسخ می‌دهند.'],
      tr: ['Ekibimiz şu anda çevrimdışı; mesajınız kaydedildi ve en kısa sürede yanıtlanacak.', '✅ {department} departmanına bağlandınız. Bu departmandan bir temsilci kısa süre içinde yanıtlayacak.'],
    };
    const today = defaultTelegramSettings().locales;
    const read = parseTelegramSettings({ locales: Object.fromEntries(Object.entries(old).map(([l, [offline, deptConfirmed]]) => [l, { offline, deptConfirmed }])) }).locales;
    for (const locale of settings.TELEGRAM_LOCALES) {
      expect(read[locale]).toEqual(today[locale]);
      expect(today[locale].offline).not.toBe(old[locale][0]);
      expect(today[locale].deptConfirmed).not.toBe(old[locale][1]);
      expect(today[locale].deptConfirmed).toContain('{department}');
    }
    expect(parseTelegramSettings({ locales: { en: { offline: 'We answer within the hour.' } } }).locales.en.offline).toBe('We answer within the hour.');
  });

  it('reads former built-in texts as today’s, without changing custom copy', () => {
    const today = defaultTelegramSettings();
    const turkish = parseTelegramSettings({
      locales: { tr: { welcome: 'Merhaba! Desteğimize hoş geldiniz. Size nasıl yardımcı olabiliriz?', faqTitle: '❓ Sıkça sorulan sorular', back: 'Geri dön' } },
      commandLocales: { tr: { new: 'Yeni görüşme başlat', faq: 'Sıkça sorulan sorular' } },
    });
    expect(turkish.locales.tr).toEqual({ ...today.locales.tr, back: 'Geri dön' });
    expect(turkish.commandLocales.tr).toEqual(today.commandLocales.tr);

    // Names that were cut on the buttons of WhatsApp and Instagram; the English ones are stored twice.
    const cut = parseTelegramSettings({
      locales: { tr: { deptChange: 'Departmanı değiştir' } },
      commands: { new: 'Start a new conversation', faq: 'Frequently asked questions' },
      commandLocales: {
        en: { new: 'Start a new conversation', faq: 'Frequently asked questions' },
        tr: { new: 'Yeni sohbet başlat', faq: 'Sık sorulan sorular' },
      },
    });
    expect(cut).toEqual(today);

    const saved = parseTelegramSettings({
      locales: {
        fa: {
          faqTitle: '❓ سوالات متداول',
          guidesTitle: '📚 مقالات راهنما',
          offlineLocked: '🔒 پشتیبانی در حال حاضر بسته است. لطفاً کمی بعد دوباره سر بزنید؛ در این فاصله می‌توانید سوالات متداول و مقالات راهنما را ببینید.',
        },
      },
      commandLocales: { fa: { faq: 'سوالات متداول', guides: 'مقالات راهنما' } },
    });
    expect(saved.locales.fa).toEqual(today.locales.fa);
    expect(saved.commandLocales.fa).toEqual(today.commandLocales.fa);
    expect(today.locales.fa.offlineLocked).toContain('آفلاین است');

    const custom = parseTelegramSettings({
      locales: { fa: { faqTitle: 'سوالات متداول مشتریان', offlineLocked: 'متن سفارشی من' } },
      commandLocales: { fa: { faq: 'سوالات' } },
    });
    expect(custom.locales.fa).toMatchObject({ faqTitle: 'سوالات متداول مشتریان', offlineLocked: 'متن سفارشی من' });
    expect(custom.commandLocales.fa.faq).toBe('سوالات');
  });

  it.each(['en', 'fa', 'tr'] as const)('does not send a customer to questions and articles that are switched off (%s)', (locale) => {
    const closed = (menu: object, text?: string) => {
      const texts = text === undefined ? {} : { offlineLocked: text };
      return resolveLocalizedMessage(parseTelegramSettings({ menu, locales: { en: texts, fa: texts, tr: texts } }), locale, 'offlineLocked', locale);
    };
    const whole = defaultTelegramSettings().locales[locale].offlineLocked;
    const shorter = closed({ faqEnabled: false, guidesEnabled: false });
    expect(closed({ faqEnabled: false })).toBe(whole);
    // What is left is the same text, still ending in its full stop.
    expect(shorter.length).toBeLessThan(whole.length - 30);
    expect(whole.startsWith(shorter.slice(0, -1))).toBe(true);
    expect(shorter).toMatch(/[^\s؛;—]\.$/);
    // Emptied, the built-in one stands in for it; a text of their own is theirs.
    expect(closed({ faqEnabled: false, guidesEnabled: false }, ' ')).toBe(shorter);
    expect(closed({ faqEnabled: false, guidesEnabled: false }, 'Back at nine; see our FAQ.')).toBe('Back at nine; see our FAQ.');
  });
});

describe('AI entitlement gating', () => {
  it('honors ai_first when the plan allows the AI assistant', async () => {
    const res = await resolveTelegramHandlingMode(config, 'ws1', 'ai_first');
    expect(res).toEqual({ mode: 'ai_first', aiAvailable: true });
  });

  it('downgrades ai_first to human_only when the Super Admin switch is off', async () => {
    platformPolicy.mockResolvedValue({ policy: { aiEnabled: false } });
    const res = await resolveTelegramHandlingMode(config, 'ws1', 'ai_first');
    expect(res).toEqual({ mode: 'human_only', aiAvailable: false });
  });

  it('downgrades ai_first to human_only when the plan does not include AI', async () => {
    moduleAccess.mockResolvedValue({ allowed: false });
    const res = await resolveTelegramHandlingMode(config, 'ws1', 'ai_first');
    expect(res).toEqual({ mode: 'human_only', aiAvailable: false });
  });

  it('an install without plan limits has the assistant, as its own page says', async () => {
    moduleAccess.mockImplementation(async (...args) => ({
      allowed: (args[4] as { selfHostBillingUnlimited?: boolean } | undefined)?.selfHostBillingUnlimited === true,
    }));
    expect((await resolveTelegramHandlingMode({ ...config, selfHostBillingUnlimited: true }, 'ws1', 'ai_first')).mode).toBe('ai_first');
    expect((await resolveTelegramHandlingMode(config, 'ws1', 'ai_first')).mode).toBe('human_only');
  });

  it('fails closed when the entitlement lookup throws', async () => {
    moduleAccess.mockRejectedValue(new Error('billing down'));
    const res = await resolveTelegramHandlingMode(config, 'ws1', 'ai_first');
    expect(res.mode).toBe('human_only');
  });

  it('persists only the downgraded value', async () => {
    moduleAccess.mockResolvedValue({ allowed: false });
    const saved = await sanitizeTelegramSettingsForSave(config, 'ws1', {
      ...defaultTelegramSettings(),
      handlingMode: 'ai_first',
    });
    expect(saved.handlingMode).toBe('human_only');
  });
});

describe('locale fallback chain', () => {
  it('prefers the visitor locale, then English, then the built-in default', () => {
    const s = defaultTelegramSettings();
    s.locales.fa.welcome = 'سلام';
    s.locales.tr.welcome = '';
    s.locales.en.welcome = 'Hello';

    expect(resolveLocalizedMessage(s, 'fa', 'welcome')).toBe('سلام');
    expect(resolveLocalizedMessage(s, 'tr', 'welcome')).toBe('Hello');
    expect(resolveLocalizedMessage(s, 'de', 'welcome')).toBe('Hello');
    expect(resolveLocalizedMessage(s, null, 'welcome')).toBe('Hello');
  });

  it('never returns an empty string even when everything is blank', () => {
    const s = defaultTelegramSettings();
    for (const l of settings.TELEGRAM_LOCALES) s.locales[l].menuTitle = '';
    expect(resolveLocalizedMessage(s, 'fa', 'menuTitle').trim()).not.toBe('');
  });

  it('normalizes Telegram language codes', () => {
    expect(normalizeLocale('fa-IR')).toBe('fa');
    expect(normalizeLocale('EN')).toBe('en');
    expect(normalizeLocale('tr')).toBe('tr');
    expect(normalizeLocale('ru')).toBeNull();
    expect(normalizeLocale(undefined)).toBeNull();
  });
});

describe('commands', () => {
  it('recognizes commands with and without the bot suffix', () => {
    expect(commandKeyFromText('/start')).toBe('start');
    expect(commandKeyFromText('  /Faq@MySupportBot ')).toBe('faq');
    expect(commandKeyFromText('/human please')).toBeNull();
    expect(commandKeyFromText('/new')).toBe('new');
  });

  it('does not treat ordinary text as a command', () => {
    expect(commandKeyFromText('start')).toBeNull();
    expect(commandKeyFromText('I need /help with my order')).toBeNull();
    expect(commandKeyFromText('/unknown')).toBeNull();
  });

  it('builds a setMyCommands payload without the retired /help entry', () => {
    const list = buildTelegramCommandList(defaultTelegramSettings());
    // human_only bots never advertise /human — an operator already answers.
    expect(list.map((c) => c.command)).toEqual(['start', 'new', 'faq', 'guides']);
    expect(list.every((c) => c.description.trim().length > 0)).toBe(true);
  });

  it('never advertises the retired /human entry, even with AI first', () => {
    const list = buildTelegramCommandList({ ...defaultTelegramSettings(), handlingMode: 'ai_first' });
    expect(list.map((c) => c.command)).toEqual(['start', 'new', 'faq', 'guides']);
  });


  it('maps commands to the right localized reply', () => {
    expect(messageKeyForCommand('start')).toBe('welcome');
    expect(messageKeyForCommand('new')).toBe('welcome');
  });
});

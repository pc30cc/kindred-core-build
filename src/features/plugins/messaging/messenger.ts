/**
 * What the panel has to know about a messenger beside its flags
 * (shared/channels/botProviders.ts): where the connected account opens, which
 * of the bot's texts are ever sent there, in which languages, and how long
 * they may be.
 */
import type { Locale } from '@/i18n/config';
import type { TelegramCommandLabels, TelegramLocaleMessages, TelegramStatus } from '@/lib/plugins-api';
import type { BotProviderDescriptor, BotProviderId } from '../../../../shared/channels/botProviders';

const ACCOUNT_PAGES: Record<BotProviderId, string> = {
  telegram: 'https://t.me/',
  bale: 'https://ble.ir/',
  whatsapp: 'https://wa.me/',
  instagram: 'https://www.instagram.com/',
  x: 'https://x.com/',
};

/** Where customers find the connected account; null while its name or number is not known. */
export function accountLink(provider: BotProviderId, username: string | null | undefined): string | null {
  // WhatsApp's "username" is the number as people read it: +1 631-555-0100.
  const id = provider === 'whatsapp' ? (username ?? '').replace(/\D/g, '') : (username ?? '').trim().replace(/^@/, '');
  return id ? `${ACCOUNT_PAGES[provider]}${encodeURIComponent(id)}` : null;
}

/** The connected account as customers know it: @name, WhatsApp's number, else its own name. */
export function accountLabel(provider: string, username: string | null | undefined, name: string | null | undefined): string | null {
  const handle = username?.trim().replace(/^@/, '');
  if (handle) return provider === 'whatsapp' ? handle : `@${handle}`;
  return name?.trim() || null;
}

/** A handle or a number inside a sentence keeps its own direction (first-strong isolate), also in Persian. */
export const isolated = (text: string): string => `\u2068${text}\u2069`;

/** Whether the owner enters the callback address in the provider's own dashboard (WhatsApp, Instagram). */
export function hasManualWebhook(bot: BotProviderDescriptor): boolean {
  return !bot.supportsWebhookRegistration && !bot.supportsPolling;
}

/** The provider has called that address, or messages arrive at it: nothing is left to enter there. */
export function webhookWorks(integration: TelegramStatus['integration']): boolean {
  return !!(integration?.webhookVerifiedAt || integration?.lastInboundAt);
}

/**
 * The languages a customer can be answered in. Bot API messages carry the
 * customer's own language; the other channels tell none, and everyone there
 * gets the platform's first one (runtime.ts resolveTelegramReplyLocale).
 */
export function textLocales(bot: BotProviderDescriptor, platform: readonly Locale[]): readonly Locale[] {
  return bot.dialect === 'telegram-bot' ? platform : platform.slice(0, 1);
}

/** `offline` and `fallback` are kept in the stored settings but never sent. */
export type TextKey = Exclude<keyof TelegramLocaleMessages, 'offline' | 'fallback'>;
export type CommandKey = keyof TelegramCommandLabels;

type TextSize = 'message' | 'title' | 'note' | 'button' | 'placeholder';

const SIZE_OF: Record<TextKey, TextSize> = {
  welcome: 'message',
  offlineNotice: 'message',
  offlineLocked: 'message',
  menuTitle: 'title',
  faqTitle: 'title',
  guidesTitle: 'title',
  deptTitle: 'title',
  menuHint: 'note',
  faqHint: 'note',
  faqEmpty: 'note',
  guidesHint: 'note',
  guidesEmpty: 'note',
  deptHint: 'note',
  deptConfirmed: 'note',
  back: 'button',
  prev: 'button',
  next: 'button',
  deptChange: 'button',
  offlineInputHint: 'placeholder',
};

/**
 * The welcome message, the title and the text of the menu travel as ONE
 * message, so together they stay under what the provider takes: 4,096
 * characters on Telegram and Bale, 1,024 on WhatsApp beside buttons. A
 * button's name is cut at 20 characters on WhatsApp and Instagram.
 */
const LIMITS: Record<BotProviderDescriptor['keyboardStyle'], Record<TextSize, number>> = {
  telegram: { message: 2000, title: 120, note: 1000, button: 40, placeholder: 64 },
  'whatsapp-interactive': { message: 600, title: 60, note: 300, button: 20, placeholder: 64 },
  'instagram-quick-reply': { message: 1000, title: 100, note: 500, button: 20, placeholder: 64 },
  none: { message: 2000, title: 120, note: 1000, button: 40, placeholder: 64 },
};

/** How many lines a text gets to be written in. */
export function textLines(key: TextKey): number {
  const size = SIZE_OF[key];
  return size === 'message' ? 3 : size === 'note' ? 2 : 1;
}

/** The icon the bot puts before each entry's name (server/services/channels/telegram/settings.ts). */
export const COMMAND_ICONS: Record<CommandKey, string> = { start: '🏠', new: '🆕', faq: '❓', guides: '📚' };
/** …and before "change department" (departmentPicker.ts). */
const DEPARTMENT_ICON = '🗂';

/** How many characters of a text surely reach the customer. */
export function textLimit(bot: BotProviderDescriptor, key: TextKey): number {
  const limit = LIMITS[bot.keyboardStyle][SIZE_OF[key]];
  return key === 'deptChange' ? limit - `${DEPARTMENT_ICON} `.length : limit;
}

export function commandLimit(bot: BotProviderDescriptor, key: CommandKey): number {
  return LIMITS[bot.keyboardStyle].button - `${COMMAND_ICONS[key]} `.length;
}

/** An entry's button as the customer sees it there: with its icon, cut where the provider cuts it. */
export function buttonText(bot: BotProviderDescriptor, key: CommandKey, label: string): string {
  const text = `${COMMAND_ICONS[key]} ${label}`.trim();
  return bot.keyboardStyle === 'telegram' ? text : text.slice(0, LIMITS[bot.keyboardStyle].button);
}

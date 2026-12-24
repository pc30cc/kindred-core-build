/**
 * Telegram inline menu: the bot's visual surface.
 *
 * Everything a user can tap is built here — the main menu, the FAQ browser
 * and the Knowledge Base help-article browser. Design rules:
 *
 *   - inline keyboards only (no persistent reply keyboard clutter); menu
 *     navigation EDITS the same bubble instead of spamming the chat
 *   - every entry carries an emoji icon and an operator-authored, localized
 *     label (see `settings.ts#resolveCommandLabel`)
 *   - optional entries (FAQ, help articles) appear only when switched on in
 *     the plugin settings — a disabled entry is invisible, never a dead end
 *   - callback payloads are short, opaque and always prefixed `tg:` so an
 *     unknown payload can be acknowledged and ignored safely
 *
 * Article bodies come from the workspace Knowledge Base (published +
 * visible-in-widget only) and are converted to Telegram-safe plain text.
 */

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { applyKbUnlockedFilter, resolveKbLock } from '../../knowledge-base/locks.js';
import {
  TELEGRAM_COMMAND_ICONS,
  resolveLocalizedMessage,
  isTelegramMenuEntryEnabled,
  normalizeLocale,
  resolveCommandLabel,
  type TelegramCommandKey,
  type TelegramLocale,
  type TelegramSettings,
} from './settings.js';

export const TELEGRAM_CALLBACK_PREFIX = 'tg:';

/** Chrome strings — ALL operator-authored per locale (see settings.ts). */
type MenuStrings = {
  menuTitle: string;
  menuHint: string;
  back: string;
  faqTitle: string;
  faqHint: string;
  faqEmpty: string;
  guidesTitle: string;
  guidesHint: string;
  guidesEmpty: string;
  prev: string;
  next: string;
};

const CHROME_KEYS = [
  'menuTitle', 'menuHint', 'back', 'faqTitle', 'faqHint', 'faqEmpty',
  'guidesTitle', 'guidesHint', 'guidesEmpty', 'prev', 'next',
] as const;

export function menuStrings(
  settings: TelegramSettings,
  locale: string | null | undefined,
  fallback?: string | null,
): MenuStrings {
  const out = {} as MenuStrings;
  for (const key of CHROME_KEYS) {
    out[key] = resolveLocalizedMessage(settings, locale, key, fallback);
  }
  return out;
}

export function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

type Button = { text: string; callback_data?: string; url?: string };

function labelFor(
  settings: TelegramSettings,
  locale: string | null | undefined,
  key: TelegramCommandKey,
  fallback?: string | null,
): string {
  return `${TELEGRAM_COMMAND_ICONS[key]} ${resolveCommandLabel(settings, locale, key, fallback)}`.trim();
}

/**
 * Main menu. Rendered as a PERSISTENT REPLY KEYBOARD that sits right under
 * the Telegram text field (operator preference) — not as an inline keyboard
 * inside the bubble. Taps arrive as plain text messages and are mapped back
 * to a command by `matchReplyKeyboardCommand`.
 */
export function buildMainMenu(
  settings: TelegramSettings,
  locale: string | null | undefined,
  fallback?: string | null,
): { text: string; replyMarkup: Record<string, unknown> } {
  const s = menuStrings(settings, locale, fallback);
  return {
    text: `<b>${escapeHtml(s.menuTitle)}</b>\n\n${escapeHtml(s.menuHint)}`,
    replyMarkup: buildReplyKeyboard(settings, locale, fallback),
  };
}

/** The persistent keyboard shown under the message input field. */
export function buildReplyKeyboard(
  settings: TelegramSettings,
  locale: string | null | undefined,
  fallback?: string | null,
): Record<string, unknown> {
  const rows: { text: string }[][] = [];

  const contentRow: { text: string }[] = [];
  if (isTelegramMenuEntryEnabled(settings, 'guides')) {
    contentRow.push({ text: labelFor(settings, locale, 'guides', fallback) });
  }
  if (isTelegramMenuEntryEnabled(settings, 'faq')) {
    contentRow.push({ text: labelFor(settings, locale, 'faq', fallback) });
  }
  if (contentRow.length) rows.push(contentRow);

  const actionRow: { text: string }[] = [];
  actionRow.push({ text: labelFor(settings, locale, 'new', fallback) });
  rows.push(actionRow);

  return {
    keyboard: rows,
    resize_keyboard: true,
    is_persistent: true,
    input_field_placeholder: menuStrings(settings, locale, fallback).menuHint.slice(0, 64),
  };
}

/**
 * Away screen. Two flavours of the same surface:
 *   - notice  → "nobody is online, your message is saved"
 *   - locked  → writing is closed (no human, no AI); only the reading
 *               entries (help articles / FAQ) stay on the keyboard and the
 *               text field carries an explanatory placeholder.
 *
 * Telegram gives no API to literally disable the input box, so "locked" is
 * expressed the only way the client allows: a reduced keyboard, a clear
 * placeholder in the text field and an immediate, unmistakable reply.
 */
export function buildOfflineScreen(
  settings: TelegramSettings,
  locale: string | null | undefined,
  fallback: string | null | undefined,
  opts: { locked: boolean },
): { text: string; replyMarkup: Record<string, unknown> } {
  const body = resolveLocalizedMessage(
    settings,
    locale,
    opts.locked ? 'offlineLocked' : 'offlineNotice',
    fallback,
  );
  const placeholder = resolveLocalizedMessage(settings, locale, 'offlineInputHint', fallback);

  const rows: { text: string }[][] = [];
  const contentRow: { text: string }[] = [];
  if (isTelegramMenuEntryEnabled(settings, 'guides')) {
    contentRow.push({ text: labelFor(settings, locale, 'guides', fallback) });
  }
  if (isTelegramMenuEntryEnabled(settings, 'faq')) {
    contentRow.push({ text: labelFor(settings, locale, 'faq', fallback) });
  }
  if (contentRow.length) rows.push(contentRow);
  // While the offline screen is showing, starting a new chat is never offered —
  // the reduced keyboard plus the placeholder is the visitor-facing lock.


  return {
    text: `${escapeHtml(body)}`,
    replyMarkup: {
      keyboard: rows,
      resize_keyboard: true,
      is_persistent: true,
      input_field_placeholder: placeholder.slice(0, 64),
    },
  };
}

/** Normalizes a tapped keyboard label (drops icons/whitespace) for matching. */
function normalizeLabel(text: string): string {
  return text
    .replace(/[\p{Extended_Pictographic}\uFE0F\u200D]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

/**
 * Maps a plain-text message coming from the persistent keyboard back to the
 * command it represents, across every configured locale.
 */
export function matchReplyKeyboardCommand(
  settings: TelegramSettings,
  text: string | null | undefined,
): TelegramCommandKey | null {
  const needle = normalizeLabel(String(text ?? ''));
  if (!needle) return null;
  const keys: TelegramCommandKey[] = ['guides', 'faq', 'new', 'start'];
  for (const key of keys) {
    if (!isTelegramMenuEntryEnabled(settings, key)) continue;
    for (const locale of ['fa', 'en', 'tr'] as TelegramLocale[]) {
      if (normalizeLabel(resolveCommandLabel(settings, locale, key, locale)) === needle) return key;
    }
  }
  return null;
}


/** A single "back to main menu" keyboard, used under every leaf screen. */
export function backKeyboard(
  settings: TelegramSettings,
  locale: string | null | undefined,
  fallback?: string | null,
) {
  return { inline_keyboard: [[{ text: menuStrings(settings, locale, fallback).back, callback_data: 'tg:menu' }]] };
}

// ── FAQ ───────────────────────────────────────────────────────────────
//
// FAQ answers come from the SAME `ai_agent_qna` rows as the AI assistant's
// retrieval and the operator-facing Knowledge Base → Q&A tab — there is no
// Telegram-specific copy of this content. Mirrors `listHelpArticles` below.

export type FaqEntry = { id: string; question: string; answer: string };

function shortLabel(text: string, max = 48): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

/** Enabled Q&A pairs for the workspace, preferring the requested locale. */
export async function listFaqItems(
  config: ServerConfig,
  workspaceId: string,
  locale: string | null | undefined,
  fallback?: string | null,
): Promise<FaqEntry[]> {
  const sb = getServiceClient(config);
  const wanted = [normalizeLocale(locale), normalizeLocale(fallback)].filter(Boolean) as string[];

  const { data, error } = await sb
    .from('ai_agent_qna')
    .select('id, question, answer, locale, updated_at')
    .eq('workspace_id', workspaceId)
    .eq('enabled', true)
    .order('updated_at', { ascending: false })
    .limit(120);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as MenuRow[];
  for (const candidate of wanted) {
    const scoped = rows.filter((row) => String(row.locale ?? '').slice(0, 2).toLowerCase() === candidate);
    if (scoped.length) return scoped.slice(0, 60).map(toFaqEntry);
  }
  return rows.slice(0, 60).map(toFaqEntry);
}

/** A Q&A or article row as selected (the service client is untyped). */
type MenuRow = Record<string, unknown>;

/** What one message holds: a longer screen is refused, and the button that asked for it does nothing. */
const MESSAGE_LIMIT = 4096;

function toFaqEntry(row: MenuRow): FaqEntry {
  const question = String(row.question ?? '').slice(0, 500);
  const answer = String(row.answer ?? '');
  // The question stands above its answer, with an empty line between them.
  const room = MESSAGE_LIMIT - question.length - 2;
  return { id: String(row.id), question, answer: answer.length > room ? `${answer.slice(0, room - 1)}…` : answer };
}

export function buildFaqList(
  settings: TelegramSettings,
  items: FaqEntry[],
  locale: string | null | undefined,
  fallback?: string | null,
) {
  const s = menuStrings(settings, locale, fallback);
  if (!items.length) {
    return {
      text: `<b>${escapeHtml(s.faqTitle)}</b>\n\n${escapeHtml(s.faqEmpty)}`,
      replyMarkup: backKeyboard(settings, locale, fallback),
    };
  }
  const rows: Button[][] = items.map((item, index) => [
    { text: `${index + 1}. ${shortLabel(item.question)}`, callback_data: `tg:faq:${index}` },
  ]);
  rows.push([{ text: s.back, callback_data: 'tg:menu' }]);
  return {
    text: `<b>${escapeHtml(s.faqTitle)}</b>\n\n${escapeHtml(s.faqHint)}`,
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildFaqAnswer(
  settings: TelegramSettings,
  items: FaqEntry[],
  locale: string | null | undefined,
  index: number,
  fallback?: string | null,
) {
  const s = menuStrings(settings, locale, fallback);
  const item = items[index];
  if (!item) return buildFaqList(settings, items, locale, fallback);
  return {
    text: `<b>${escapeHtml(item.question)}</b>\n\n${escapeHtml(item.answer)}`,
    replyMarkup: {
      inline_keyboard: [
        [{ text: `${TELEGRAM_COMMAND_ICONS.faq} ${s.faqTitle}`, callback_data: 'tg:faq' }],
        [{ text: s.back, callback_data: 'tg:menu' }],
      ],
    },
  };
}

// ── Knowledge Base help articles ──────────────────────────────────────

export type HelpArticle = { id: string; title: string; excerpt: string; content: string; slug: string };

const ARTICLES_PER_PAGE = 6;

/**
 * Published Knowledge Base articles for the workspace, preferring the
 * requested locale and falling back to the platform locale. Articles the plan
 * has locked (over max_kb_articles, simple billing phase 4) are left out.
 */
export async function listHelpArticles(
  config: ServerConfig,
  workspaceId: string,
  locale: string | null | undefined,
  fallback?: string | null,
): Promise<HelpArticle[]> {
  const sb = getServiceClient(config);
  const wanted = [normalizeLocale(locale), normalizeLocale(fallback)].filter(Boolean) as string[];

  const kbLock = await resolveKbLock(config, workspaceId);
  const { data, error } = await applyKbUnlockedFilter(
    sb
      .from('knowledge_base_articles')
      .select('id, title, excerpt, content, slug, locale, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('status', 'published'),
    kbLock,
  )
    .order('updated_at', { ascending: false })
    .limit(120);
  if (error) throw new Error(error.message);

  const rows = (data ?? []) as MenuRow[];
  for (const candidate of wanted) {
    const scoped = rows.filter((row) => String(row.locale ?? '').slice(0, 2).toLowerCase() === candidate);
    if (scoped.length) return scoped.slice(0, 60).map(toArticle);
  }
  return rows.slice(0, 60).map(toArticle);
}

function toArticle(row: MenuRow): HelpArticle {
  return {
    id: String(row.id),
    title: String(row.title ?? '').slice(0, 200),
    excerpt: String(row.excerpt ?? '').slice(0, 400),
    content: String(row.content ?? ''),
    slug: String(row.slug ?? ''),
  };
}

/** HTML/markdown article body → Telegram-safe, readable plain text. */
export function articleToTelegramText(article: HelpArticle): string {
  const body = article.content
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, '$1')
    .replace(/[*_`#]{1,3}/g, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  const trimmed = body.length > 3200 ? `${body.slice(0, 3200)}…` : body;
  return `<b>${escapeHtml(article.title)}</b>\n\n${escapeHtml(trimmed || article.excerpt)}`;
}

export function buildArticleList(
  settings: TelegramSettings,
  articles: HelpArticle[],
  page: number,
  locale: string | null | undefined,
  fallback?: string | null,
) {
  const s = menuStrings(settings, locale, fallback);
  if (!articles.length) {
    return {
      text: `<b>${escapeHtml(s.guidesTitle)}</b>\n\n${escapeHtml(s.guidesEmpty)}`,
      replyMarkup: backKeyboard(settings, locale, fallback),
    };
  }
  const pages = Math.max(1, Math.ceil(articles.length / ARTICLES_PER_PAGE));
  const current = Math.min(Math.max(page, 0), pages - 1);
  const slice = articles.slice(current * ARTICLES_PER_PAGE, current * ARTICLES_PER_PAGE + ARTICLES_PER_PAGE);

  const rows: Button[][] = slice.map((article) => [
    { text: `📄 ${shortLabel(article.title, 56)}`, callback_data: `tg:kb:a:${article.id}` },
  ]);

  if (pages > 1) {
    const nav: Button[] = [];
    if (current > 0) nav.push({ text: s.prev, callback_data: `tg:kb:p:${current - 1}` });
    if (current < pages - 1) nav.push({ text: s.next, callback_data: `tg:kb:p:${current + 1}` });
    if (nav.length) rows.push(nav);
  }
  rows.push([{ text: s.back, callback_data: 'tg:menu' }]);

  const heading = pages > 1 ? `${s.guidesTitle} (${current + 1}/${pages})` : s.guidesTitle;
  return {
    text: `<b>${escapeHtml(heading)}</b>\n\n${escapeHtml(s.guidesHint)}`,
    replyMarkup: { inline_keyboard: rows },
  };
}

export function buildArticleView(
  settings: TelegramSettings,
  article: HelpArticle,
  locale: string | null | undefined,
  fallback?: string | null,
) {
  const s = menuStrings(settings, locale, fallback);
  return {
    text: articleToTelegramText(article),
    replyMarkup: {
      inline_keyboard: [
        [{ text: `${TELEGRAM_COMMAND_ICONS.guides} ${s.guidesTitle}`, callback_data: 'tg:kb' }],
        [{ text: s.back, callback_data: 'tg:menu' }],
      ],
    },
  };
}

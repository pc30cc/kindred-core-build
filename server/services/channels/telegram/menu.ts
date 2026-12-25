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
import { botProvider, decodeEntities } from '../../../../shared/channels/botProviders.js';
import { applyKbUnlockedFilter, resolveKbLock } from '../../knowledge-base/locks.js';
import { attributesOf, replaceMarkdownLinks, replaceStartTags, replaceTags, stripTags } from '../../../../shared/markupScan.js';
import { cutPoint } from '../../../../shared/cutText.js';
import {
  FORMER_LABELS,
  TELEGRAM_COMMAND_ICONS,
  TELEGRAM_LOCALES,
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
  return withIcon(key, resolveCommandLabel(settings, locale, key, fallback));
}

/** The entry's icon before a text that does not already start with it. */
function withIcon(key: TelegramCommandKey, text: string): string {
  const icon = TELEGRAM_COMMAND_ICONS[key];
  return text.trim().startsWith(icon) ? text.trim() : `${icon} ${text}`.trim();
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

/** The start of a text, without half of an emoji at its end: the database takes no such job, and the button would do nothing. */
const startOf = (text: string, length: number): string => text.slice(0, length).replace(/\p{Surrogate}/gu, '');

/** What Telegram's text field has room for. */
const FIELD_ROOM = 64;

/** A hint in the customer's text field: whole, else up to the end of a clause, else of a word. */
function fieldHint(text: string): string {
  const hint = text.replace(/\s+/g, ' ').trim();
  if (hint.length <= FIELD_ROOM) return hint;
  const clause = /^.*\S(?=\s*[.!?؟;؛—–](?:\s|$))/u.exec(hint.slice(0, FIELD_ROOM))?.[0] ?? '';
  return clause.length > FIELD_ROOM / 2 ? clause : `${startOf(hint, FIELD_ROOM - 1).replace(/\s+\S*$/, '')}…`;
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
    input_field_placeholder: fieldHint(menuStrings(settings, locale, fallback).menuHint),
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
      input_field_placeholder: fieldHint(placeholder),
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
 * command it represents, across every configured locale. A keyboard outlives
 * the settings it was made from, so the entries that are switched off since
 * and the words of before are ours too (runtime.ts answers the former with
 * the menu, and the customer has today's keyboard again).
 */
export function matchReplyKeyboardCommand(
  settings: TelegramSettings,
  text: string | null | undefined,
): TelegramCommandKey | null {
  const needle = normalizeLabel(String(text ?? ''));
  if (!needle) return null;
  const keys: TelegramCommandKey[] = ['guides', 'faq', 'new', 'start'];
  for (const key of keys) {
    const labels = TELEGRAM_LOCALES.map((locale) => resolveCommandLabel(settings, locale, key, locale));
    if ([...labels, ...(FORMER_LABELS[key] ?? [])].some((label) => normalizeLabel(label) === needle)) return key;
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

// ── Lists longer than one screen ──────────────────────────────────────

/** The row that turns the pages, as the article list has it; none for a single page. */
export function pageButtons(
  page: { current: number; pages: number },
  callbackPrefix: string,
  s: { prev: string; next: string },
): Button[][] {
  const nav: Button[] = [];
  if (page.current > 0) nav.push({ text: s.prev, callback_data: `${callbackPrefix}${page.current - 1}` });
  if (page.current < page.pages - 1) nav.push({ text: s.next, callback_data: `${callbackPrefix}${page.current + 1}` });
  return nav.length ? [nav] : [];
}

/** A list's title, with its page when there is more than one. */
export function pageTitle(title: string, page: { current: number; pages: number }): string {
  return page.pages > 1 ? `${title} (${page.current + 1}/${page.pages})` : title;
}

// ── FAQ ───────────────────────────────────────────────────────────────
//
// FAQ answers come from the SAME `ai_agent_qna` rows as the AI assistant's
// retrieval and the operator-facing Knowledge Base → Q&A tab — there is no
// Telegram-specific copy of this content. Mirrors `listHelpArticles` below.

export type FaqEntry = { id: string; question: string; answer: string };

function shortLabel(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${startOf(clean, max - 1)}…` : clean;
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

/** The answer whole: one longer than a message goes out as several (worker/channels). */
function toFaqEntry(row: MenuRow): FaqEntry {
  return { id: String(row.id), question: startOf(String(row.question ?? ''), 500), answer: String(row.answer ?? '') };
}

/** Where a screen is shown. Without a provider, on Telegram. */
export type ScreenView = { provider?: string; page?: number };

/** One thing to choose: its title, how the button that opens it begins (Telegram, Bale), and what the button asks for. */
type ListEntry = { title: string; mark: string; data: string };

type ListContent = {
  title: string;
  hint: string;
  /** The words of the button that opens the list on WhatsApp. */
  opener: string;
  entries: ListEntry[];
  /** Fewer than the messenger would show on one screen. */
  perPage?: number;
  /** What the buttons to other pages ask for, before the page's number. */
  pageData: string;
  /** The button under the list, if it has one. */
  back?: Button;
};

/** What a button of Meta's messengers holds. */
const META_BUTTON = 20;

/** How many of a list go on one screen: all where they fit beside the way back, else what the ways on and back leave room for. */
function perPageOf(provider: string | undefined, { entries, perPage, back }: Pick<ListContent, 'entries' | 'perPage' | 'back'>): number {
  const room = botProvider(provider ?? 'telegram').maxButtonsPerScreen - (back ? 1 : 0);
  return Math.min(perPage ?? Infinity, entries.length <= room ? entries.length : room - 2);
}

/**
 * A list to choose from, a page at a time where the messenger shows only so
 * many buttons. Where a title is too long for its button (Meta's), all of them
 * stand in the text as well, and the buttons go by their numbers.
 */
export function buildListScreen(settings: TelegramSettings, locale: string | null | undefined, fallback: string | null | undefined, view: ScreenView, list: ListContent) {
  const s = menuStrings(settings, locale, fallback);
  const { keyboardStyle } = botProvider(view.provider ?? 'telegram');
  const numbered = keyboardStyle !== 'telegram' && list.entries.some(({ mark, title }) => `${mark} ${title}`.length > META_BUTTON);
  const perPage = perPageOf(view.provider, list);
  const pages = Math.ceil(list.entries.length / perPage);
  const current = Math.min(Math.max(view.page ?? 0, 0), pages - 1);
  const first = current * perPage;
  const shown = list.entries.slice(first, first + perPage);
  const numberOf = (index: number) => `${first + index + 1}.`;

  const rows: Button[][] = shown.map(({ mark, title, data }, index) => [
    { text: `${numbered ? numberOf(index) : mark} ${shortLabel(title, 56)}`, callback_data: data },
  ]);
  rows.push(...pageButtons({ current, pages }, list.pageData, s));
  if (list.back) rows.push([list.back]);

  const heading = pageTitle(list.title, { current, pages });
  const titles = numbered ? shown.map(({ title }, index) => `${numberOf(index)} ${shortLabel(title, 120)}`).join('\n') : '';
  return {
    text: [`<b>${escapeHtml(heading)}</b>`, escapeHtml(titles), escapeHtml(list.hint)].filter(Boolean).join('\n\n'),
    replyMarkup: {
      inline_keyboard: rows,
      ...(keyboardStyle === 'whatsapp-interactive' ? { list_label: list.opener } : {}),
    },
  };
}

function faqListOf(settings: TelegramSettings, items: FaqEntry[], locale: string | null | undefined, fallback?: string | null): ListContent {
  const s = menuStrings(settings, locale, fallback);
  return {
    title: s.faqTitle,
    hint: s.faqHint,
    opener: resolveCommandLabel(settings, locale, 'faq', fallback),
    entries: items.map((item, index) => ({ title: item.question, mark: `${index + 1}.`, data: `tg:faq:q:${item.id}` })),
    pageData: 'tg:faq:p:',
    back: { text: s.back, callback_data: 'tg:menu' },
  };
}

export function buildFaqList(
  settings: TelegramSettings,
  items: FaqEntry[],
  locale: string | null | undefined,
  fallback?: string | null,
  view: ScreenView = {},
) {
  const s = menuStrings(settings, locale, fallback);
  if (!items.length) {
    return {
      text: `<b>${escapeHtml(s.faqTitle)}</b>\n\n${escapeHtml(s.faqEmpty)}`,
      replyMarkup: backKeyboard(settings, locale, fallback),
    };
  }
  return buildListScreen(settings, locale, fallback, view, faqListOf(settings, items, locale, fallback));
}

/** One question and its answer, under it the way back to the page it stands on. One that is gone: the list. */
export function buildFaqAnswer(
  settings: TelegramSettings,
  items: FaqEntry[],
  locale: string | null | undefined,
  index: number,
  fallback?: string | null,
  view: ScreenView = {},
) {
  const s = menuStrings(settings, locale, fallback);
  const item = items[index];
  if (!item) return buildFaqList(settings, items, locale, fallback, view);
  const page = Math.floor(index / perPageOf(view.provider, faqListOf(settings, items, locale, fallback)));
  return {
    text: `<b>${escapeHtml(item.question)}</b>\n\n${escapeHtml(item.answer)}`,
    replyMarkup: {
      inline_keyboard: [
        [{ text: withIcon('faq', s.faqTitle), callback_data: page ? `tg:faq:p:${page}` : 'tg:faq' }],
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
    title: startOf(String(row.title ?? ''), 200),
    excerpt: startOf(String(row.excerpt ?? ''), 400),
    content: String(row.content ?? ''),
    slug: String(row.slug ?? ''),
  };
}

/** The body is the editor's HTML; one without any of its tags is markdown (htmlNormalize.ts reads them the same way). */
const ARTICLE_TAG = /<\/?(p|h[1-6]|ul|ol|li|strong|em|a|code|pre|blockquote|br)\b/i;

/** What one screen holds of an article; the rest is on the next ones. */
const ARTICLE_PAGE_SIZE = 3200;

/** Where a link starts (its index between the first two) and ends, while the text around it is read. */
const LINK_MARKS = /[\uE000-\uE002]/g;
const LINK = /\uE000(\d+)\uE001|\uE002/g;

/** A link a customer may open from the chat: an absolute http(s) address. */
function webLink(target: string): string | null {
  const href = target.trim().split(/\s/)[0];
  return /^https?:\/\/[^/?#]/i.test(href) && URL.canParse(href) ? href : null;
}

type ArticleLink = { start: number; end: number; href: string };

/** HTML/markdown article body → readable plain text, and where its links are. */
function readArticle(content: string): { text: string; links: ArticleLink[] } {
  const hrefs: string[] = [];
  const mark = (target: string) => {
    const href = webLink(target);
    return href ? `\uE000${hrefs.push(href) - 1}\uE001` : null;
  };
  const isHtml = ARTICLE_TAG.test(content);
  const lines = content
    .replace(LINK_MARKS, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6])>/gi, '\n');
  const marked = isHtml
    ? replaceTags(replaceStartTags(lines, 'li', '• '), ({ name, attrs, closing }) => {
      if (name !== 'a') return '';
      return closing ? '\uE002' : mark(attributesOf(attrs).get('href') ?? '') ?? '\uE002';
    })
    : replaceStartTags(lines, 'li', '• ');
  const decoded = decodeEntities(stripTags(marked, ''));
  const plain = isHtml ? decoded : replaceMarkdownLinks(
    replaceMarkdownLinks(decoded, () => '', { image: true }),
    (label, target) => {
      if (!label || !target) return null;
      const start = mark(target);
      return start ? `${start}${label}\uE002` : label;
    },
  ).replace(/[*_`#]{1,3}/g, '');

  let text = '';
  const links: ArticleLink[] = [];
  let open: { start: number; href: string } | null = null;
  const close = () => {
    // An address written out is a link in every chat already.
    if (open && text.slice(open.start).trim() && text.slice(open.start).trim() !== open.href) links.push({ ...open, end: text.length });
    open = null;
  };
  let from = 0;
  const body = plain.replace(/\n{3,}/g, '\n\n').trim();
  for (const found of body.matchAll(LINK)) {
    text += body.slice(from, found.index);
    from = found.index + found[0].length;
    close();
    if (found[1] !== undefined) open = { start: text.length, href: hrefs[Number(found[1])] };
  }
  text += body.slice(from);
  close();
  return { text, links };
}

/** Where each page of a text starts and ends: at a line's or a word's end, in the page's last half. */
function pagesOf(text: string): Array<[number, number]> {
  const pages: Array<[number, number]> = [];
  let start = 0;
  while (text.length - start > ARTICLE_PAGE_SIZE) {
    const last = start + ARTICLE_PAGE_SIZE;
    const least = start + ARTICLE_PAGE_SIZE / 2;
    const end = [text.lastIndexOf('\n', last), text.lastIndexOf(' ', last)].find((at) => at >= least) ?? cutPoint(text, last);
    pages.push([start, end]);
    start = end;
  }
  pages.push([start, text.length]);
  return pages;
}

/** HTML/markdown article → a Telegram-safe screen: one page of it, with its links. */
export function articleScreen(article: HelpArticle, page = 0): { text: string; current: number; pages: number } {
  const { text, links } = readArticle(article.content);
  const pages = pagesOf(text);
  const current = Math.min(Math.max(Number.isFinite(page) ? page : 0, 0), pages.length - 1);
  const [start, end] = pages[current];
  let body = '';
  let from = start;
  for (const link of links) {
    if (link.end <= start || link.start >= end) continue;
    const [a, b] = [Math.max(link.start, start), Math.min(link.end, end)];
    body += `${escapeHtml(text.slice(from, a))}<a href="${escapeHtml(link.href).replace(/"/g, '&quot;')}">${escapeHtml(text.slice(a, b))}</a>`;
    from = b;
  }
  body += escapeHtml(text.slice(from, end));
  const title = escapeHtml(pageTitle(article.title, { current, pages: pages.length }));
  return { text: `<b>${title}</b>\n\n${body.trim() || escapeHtml(article.excerpt)}`, current, pages: pages.length };
}

export function buildArticleList(
  settings: TelegramSettings,
  articles: HelpArticle[],
  locale: string | null | undefined,
  fallback?: string | null,
  view: ScreenView = {},
) {
  const s = menuStrings(settings, locale, fallback);
  if (!articles.length) {
    return {
      text: `<b>${escapeHtml(s.guidesTitle)}</b>\n\n${escapeHtml(s.guidesEmpty)}`,
      replyMarkup: backKeyboard(settings, locale, fallback),
    };
  }
  return buildListScreen(settings, locale, fallback, view, {
    title: s.guidesTitle,
    hint: s.guidesHint,
    opener: resolveCommandLabel(settings, locale, 'guides', fallback),
    entries: articles.map((article) => ({ title: article.title, mark: '📄', data: `tg:kb:a:${article.id}` })),
    perPage: ARTICLES_PER_PAGE,
    pageData: 'tg:kb:p:',
    back: { text: s.back, callback_data: 'tg:menu' },
  });
}

export function buildArticleView(
  settings: TelegramSettings,
  article: HelpArticle,
  locale: string | null | undefined,
  fallback?: string | null,
  page = 0,
) {
  const s = menuStrings(settings, locale, fallback);
  const { text, ...shown } = articleScreen(article, page);
  return {
    text,
    replyMarkup: {
      inline_keyboard: [
        ...pageButtons(shown, `tg:kb:a:${article.id}:p:`, s),
        [{ text: withIcon('guides', s.guidesTitle), callback_data: 'tg:kb' }],
        [{ text: s.back, callback_data: 'tg:menu' }],
      ],
    },
  };
}

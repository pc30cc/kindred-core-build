/**
 * The chat widget's home cards (docs/visitor-widget/P1.md §3): what a
 * workspace may put at the end of its widget's home screen, in every
 * template. Stored in `widget_settings.home_cards` (migration 448) as an
 * ordered list, [] by default, which draws nothing.
 *
 *   article   opens a published help article in the widget (never drawn while
 *             the article is not published: the server says which are)
 *   image     a picture, with or without a link
 *   video     a video file the visitor starts, or a link to a video page
 *             (a hosted player's page opens in a new tab; no iframe)
 *   contact   starts the conversation (or the leave-a-message form), or the
 *             guided flow it names (`flow_id`), while that one is live
 *
 * Every source is checked here, by the panel before a save, by the server on
 * the save (strict) and again on every read (lenient: a card that is not valid
 * is left out). A picture is either an uploaded one, kept as its storage key
 * under this workspace's own folder and never as a link, or an https link.
 *
 * Pure: no I/O.
 */
import { CHAT_TEMPLATE_LOCALES, cleanTemplateText, textLength, type ChatTemplateLocale } from './chatTemplateCatalog.js';
import { PUBLIC_LINK_MAX, publicHttpsUrl } from './publicLink.js';

/** The plan key (server/services/billing/capabilityRegistry.ts): off until a plan turns it on. */
export const WIDGET_HOME_CARDS_KEY = 'widget_home_cards';

/** The languages a card's words may be given in. */
export const HOME_CARD_LOCALES = CHAT_TEMPLATE_LOCALES;
export type HomeCardLocale = ChatTemplateLocale;

export const HOME_CARD_TYPES = ['article', 'image', 'video', 'contact'] as const;
export type HomeCardType = (typeof HOME_CARD_TYPES)[number];

export const HOME_CARD_LIMITS = {
  cards: 4,
  /** Characters in a title. */
  title: 60,
  /** Characters in a picture's description, or a contact card's line. */
  text: 120,
  /** Characters in a link. */
  url: PUBLIC_LINK_MAX,
  /** Characters in an article's address. */
  slug: 200,
  /** Bytes of the whole list as JSON (the column's own check is 16384). */
  bytes: 12_000,
  /** Bytes of an uploaded picture. */
  imageBytes: 2 * 1024 * 1024,
} as const;

/** One text per language; a language left out reads the next one that is there. */
export type HomeCardText = Partial<Record<HomeCardLocale, string>>;

interface HomeCardBase {
  /** Set by the panel, unique in the list: 1-32 of a-z, 0-9 and `-`. */
  id: string;
}
export interface HomeArticleCard extends HomeCardBase {
  type: 'article';
  slug: string;
  /** Instead of the article's own title. */
  title?: HomeCardText;
}
export interface HomeImageCard extends HomeCardBase {
  type: 'image';
  /** Exactly one of the two: an uploaded picture's storage key, or an https link. */
  image_key?: string;
  image_url?: string;
  /** What a screen reader says of it; required. */
  alt: HomeCardText;
  title?: HomeCardText;
  href?: string;
}
export interface HomeVideoCard extends HomeCardBase {
  type: 'video';
  /** https; an .mp4 or .webm address plays in the card, any other opens in a new tab. */
  video_url: string;
  image_key?: string;
  image_url?: string;
  title: HomeCardText;
}
export interface HomeContactCard extends HomeCardBase {
  type: 'contact';
  title: HomeCardText;
  text?: HomeCardText;
  /** A guided flow (shared/widgetFlows.ts); needs its own plan switch. A build from before it starts the conversation. */
  flow_id?: string;
}
export type HomeCard = HomeArticleCard | HomeImageCard | HomeVideoCard | HomeContactCard;

/** A card as the panel reads it: an uploaded picture also with its address (dropped on a save). */
export type PanelHomeCard = HomeCard & { image_src?: string };

/** A card as GET /config gives it: one language, links ready to use, no storage key. */
export type PublicHomeCard =
  | { id: string; type: 'article'; slug: string; title?: string }
  | { id: string; type: 'image'; src: string; alt: string; title?: string; href?: string }
  | { id: string; type: 'video'; kind: 'file' | 'link'; src: string; title: string; poster?: string }
  | { id: string; type: 'contact'; title: string; text?: string; flowId?: string };

export type HomeCardProblem =
  | 'not_a_list'
  | 'too_many'
  | 'too_large'
  | 'invalid_type'
  | 'invalid_id'
  | 'duplicate_id'
  | 'invalid_slug'
  | 'invalid_url'
  | 'invalid_image'
  | 'invalid_flow'
  /** The server's alone: an uploaded picture deleted by a later save (homeCardImages.ts). */
  | 'image_deleted'
  | 'title_required'
  | 'alt_required'
  | 'text_too_long';

type Fields = Record<string, unknown>;
type Checked<T> = { ok: true; value: T } | { ok: false; problem: HomeCardProblem; field: string };
const bad = (problem: HomeCardProblem, field: string): { ok: false; problem: HomeCardProblem; field: string } => ({ ok: false, problem, field });

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Whether a video's address is a file the browser plays itself. */
export function isVideoFileUrl(url: string): boolean {
  try { return /\.(mp4|webm)$/i.test(new URL(url).pathname); } catch { return false; }
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/** Whether `key` names an uploaded home picture of `workspaceId` (server/services/storage/keys.ts, category `home`). */
export function isHomeImageKey(key: unknown, workspaceId: string): key is string {
  if (typeof key !== 'string' || key.length > 300 || !new RegExp(`^${UUID}$`, 'i').test(workspaceId)) return false;
  const prefix = `workspace/${workspaceId.toLowerCase()}/widget/home/`;
  return key.startsWith(prefix) && new RegExp(`^${UUID}-[A-Za-z0-9._-]+$`).test(key.slice(prefix.length)) && !key.includes('..');
}

function readText(value: unknown, max: number, field: string): Checked<HomeCardText | undefined> {
  if (value === undefined || value === null) return { ok: true, value: undefined };
  if (!isObject(value)) return bad('text_too_long', field);
  const out: HomeCardText = {};
  for (const locale of HOME_CARD_LOCALES) {
    const raw = value[locale];
    // A megabyte of text is refused before it is walked character by character.
    if (typeof raw === 'string' && raw.length > max * 4) return bad('text_too_long', field);
    const text = cleanTemplateText(raw);
    if (!text) continue;
    if (textLength(text) > max) return bad('text_too_long', field);
    out[locale] = text;
  }
  return { ok: true, value: Object.keys(out).length ? out : undefined };
}

function readImage(card: Fields, workspaceId: string): Checked<{ image_key?: string; image_url?: string }> {
  // The uploaded one wins: the panel clears the link when it uploads.
  if (card.image_key !== undefined && card.image_key !== null && card.image_key !== '') {
    return isHomeImageKey(card.image_key, workspaceId) ? { ok: true, value: { image_key: card.image_key } } : bad('invalid_image', 'image_key');
  }
  if (card.image_url === undefined || card.image_url === null || card.image_url === '') return { ok: true, value: {} };
  const url = publicHttpsUrl(card.image_url);
  return url ? { ok: true, value: { image_url: url } } : bad('invalid_url', 'image_url');
}

function readCard(raw: unknown, workspaceId: string): Checked<HomeCard> {
  if (!isObject(raw)) return bad('invalid_type', 'type');
  if (typeof raw.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(raw.id)) return bad('invalid_id', 'id');
  const id = raw.id;
  const title = readText(raw.title, HOME_CARD_LIMITS.title, 'title');
  if (title.ok === false) return title;
  const withTitle = title.value ? { title: title.value } : {};
  switch (raw.type) {
    case 'article': {
      const slug = typeof raw.slug === 'string' ? raw.slug.trim() : '';
      if (!slug || slug.length > HOME_CARD_LIMITS.slug || /[\s\p{Cc},/?#\\]/u.test(slug)) return bad('invalid_slug', 'slug');
      return { ok: true, value: { id, type: 'article', slug, ...withTitle } };
    }
    case 'image': {
      const image = readImage(raw, workspaceId);
      if (image.ok === false) return image;
      if (!image.value.image_key && !image.value.image_url) return bad('invalid_image', 'image_url');
      const alt = readText(raw.alt, HOME_CARD_LIMITS.text, 'alt');
      if (alt.ok === false) return alt;
      if (!alt.value) return bad('alt_required', 'alt');
      let href: string | null = null;
      if (raw.href !== undefined && raw.href !== null && raw.href !== '') {
        href = publicHttpsUrl(raw.href);
        if (!href) return bad('invalid_url', 'href');
      }
      return { ok: true, value: { id, type: 'image', ...image.value, alt: alt.value, ...withTitle, ...(href ? { href } : {}) } };
    }
    case 'video': {
      const video = publicHttpsUrl(raw.video_url);
      if (!video) return bad('invalid_url', 'video_url');
      const image = readImage(raw, workspaceId);
      if (image.ok === false) return image;
      if (!title.value) return bad('title_required', 'title');
      return { ok: true, value: { id, type: 'video', video_url: video, ...image.value, title: title.value } };
    }
    case 'contact': {
      const text = readText(raw.text, HOME_CARD_LIMITS.text, 'text');
      if (text.ok === false) return text;
      if (!title.value) return bad('title_required', 'title');
      const flow = typeof raw.flow_id === 'string' ? raw.flow_id.trim().toLowerCase() : raw.flow_id ?? '';
      if (flow !== '' && !(typeof flow === 'string' && new RegExp(`^${UUID}$`).test(flow))) return bad('invalid_flow', 'flow_id');
      return { ok: true, value: { id, type: 'contact', title: title.value, ...(text.value ? { text: text.value } : {}), ...(flow ? { flow_id: flow } : {}) } };
    }
    default:
      return bad('invalid_type', 'type');
  }
}

/** UTF-8 bytes of a string (no TextEncoder: the same in every runtime). */
function utf8Bytes(text: string): number {
  let n = 0;
  for (const ch of text) {
    const cp = ch.codePointAt(0) ?? 0;
    n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
  }
  return n;
}

/**
 * A save's list, strictly: the first problem names its card (`index`) and
 * field. Unknown fields are dropped (the panel sends the derived `image_src`
 * back).
 */
export function cleanHomeCardsInput(
  input: unknown,
  workspaceId: string,
): { ok: true; value: HomeCard[] } | { ok: false; problem: HomeCardProblem; index: number | null; field: string | null } {
  if (!Array.isArray(input)) return { ok: false, problem: 'not_a_list', index: null, field: null };
  if (input.length > HOME_CARD_LIMITS.cards) return { ok: false, problem: 'too_many', index: null, field: null };
  const cards: HomeCard[] = [];
  const ids = new Set<string>();
  for (let index = 0; index < input.length; index += 1) {
    const read = readCard(input[index], workspaceId);
    if (read.ok === false) return { ok: false, problem: read.problem, index, field: read.field };
    if (ids.has(read.value.id)) return { ok: false, problem: 'duplicate_id', index, field: 'id' };
    ids.add(read.value.id);
    cards.push(read.value);
  }
  if (utf8Bytes(JSON.stringify(cards)) > HOME_CARD_LIMITS.bytes) return { ok: false, problem: 'too_large', index: null, field: null };
  return { ok: true, value: cards };
}

/** The stored list, leniently: a card that is not valid is left out, never the whole list. */
export function readHomeCards(raw: unknown, workspaceId: string): HomeCard[] {
  if (!Array.isArray(raw)) return [];
  const out: HomeCard[] = [];
  for (const item of raw.slice(0, HOME_CARD_LIMITS.cards)) {
    const read = readCard(item, workspaceId);
    if (read.ok && !out.some((c) => c.id === read.value.id)) out.push(read.value);
  }
  return out;
}

/** The storage keys a list refers to (what a save no longer names is deleted from storage). */
export function homeCardImageKeys(cards: readonly HomeCard[]): string[] {
  return [...new Set(cards.flatMap((c) => ((c.type === 'image' || c.type === 'video') && c.image_key ? [c.image_key] : [])))];
}

/** The slugs of a list's article cards (at most HOME_CARD_LIMITS.cards), for GET /kb/categories `featured`. */
export function homeCardSlugs(cards: ReadonlyArray<{ type: string; slug?: string }>): string[] {
  return [...new Set(cards.flatMap((c) => (c.type === 'article' && c.slug ? [c.slug] : [])))];
}

/** A text in the first language of `locales` it has, else in any it has; '' without one. */
export function homeCardWords(text: HomeCardText | undefined, locales: ReadonlyArray<string | null | undefined>): string {
  if (!text) return '';
  const table = text as Record<string, string | undefined>;
  for (const locale of locales) {
    const base = String(locale || '').toLowerCase().split('-')[0];
    if (base && Object.prototype.hasOwnProperty.call(table, base) && table[base]) return table[base] as string;
  }
  return HOME_CARD_LOCALES.map((l) => text[l]).find(Boolean) ?? '';
}

export interface PublicHomeCardsInput {
  cards: readonly HomeCard[];
  /** The widget's language first, then the workspace's. */
  locales: ReadonlyArray<string | null | undefined>;
  /** An uploaded picture's address by its storage key; one that is not there leaves the picture out. */
  imageUrl: (key: string) => string | null | undefined;
  chatEnabled: boolean;
  kbEnabled: boolean;
  /** The flows a visitor can start now; a card that names another one starts the conversation. */
  flows?: ReadonlySet<string>;
  /** Words for a card's text that come before its own in `locales` (a published translation); null: none. */
  words?: (cardId: string, field: 'title' | 'text' | 'alt', own: HomeCardText) => string | null;
}

/**
 * The list as visitors get it: a card with nothing behind it is not in it (an
 * article while the help center is off, a contact card while chat is, a
 * picture whose file cannot be addressed).
 */
export function publicHomeCards(input: PublicHomeCardsInput): PublicHomeCard[] {
  const picture = (c: { image_key?: string; image_url?: string }) => (c.image_key ? input.imageUrl(c.image_key) : c.image_url) || '';
  return input.cards.flatMap((card): PublicHomeCard[] => {
    const words = (text: HomeCardText | undefined, field: 'title' | 'text' | 'alt') =>
      (text && input.words?.(card.id, field, text)) || homeCardWords(text, input.locales);
    switch (card.type) {
      case 'article': {
        const title = words(card.title, 'title');
        return input.kbEnabled ? [{ id: card.id, type: 'article', slug: card.slug, ...(title ? { title } : {}) }] : [];
      }
      case 'image': {
        const src = picture(card);
        const title = words(card.title, 'title');
        return src ? [{ id: card.id, type: 'image', src, alt: words(card.alt, 'alt'), ...(title ? { title } : {}), ...(card.href ? { href: card.href } : {}) }] : [];
      }
      case 'video': {
        const poster = picture(card);
        return [{
          id: card.id, type: 'video', kind: isVideoFileUrl(card.video_url) ? 'file' : 'link', src: card.video_url, title: words(card.title, 'title'), ...(poster ? { poster } : {}),
        }];
      }
      case 'contact': {
        const text = words(card.text, 'text');
        return input.chatEnabled ? [{ id: card.id, type: 'contact', title: words(card.title, 'title'), ...(text ? { text } : {}), ...(card.flow_id && input.flows?.has(card.flow_id) ? { flowId: card.flow_id } : {}) }] : [];
      }
    }
  });
}

/**
 * The languages a visitor can read a widget in (the chat widget and the call
 * widget), and which one a visitor gets. Separate from the dashboard's
 * languages (shared/panelLanguages.ts) and from the region's allowed list
 * (server/services/platformRegion.ts), which the AI, e-mails, Telegram and
 * the help center keep: docs/visitor-widget/P2A.md.
 *
 * English, Persian and Turkish are written in the widget's own files; every
 * other language is a pack, shared/visitorPacks/<file>.json.
 *
 * Pure, without imports: read by the server, the panel and the build scripts
 * (Node runs this file as it is).
 */

export type TextDirection = 'ltr' | 'rtl';

export interface VisitorLanguage {
  /** The BCP 47 tag, as stored, sent and written in `lang`. */
  readonly id: string;
  /** The name in file names (lower case, so two ids never share a file on any disk). */
  readonly file: string;
  readonly dir: TextDirection;
  /**
   * The tag for Intl (numbers, dates, relative time). Only Persian counts in
   * its own digits: Arabic is pinned to Latin digits (its default depends on
   * the country and the browser's version), Urdu and Hindi have them by
   * default, so a number reads the same in every place of the widget.
   */
  readonly intl: string;
  /** Its own name, as a language list shows it. */
  readonly name: string;
  /** Its name in English (Super Admin's search, a screen without the name's font). */
  readonly english: string;
  /** The two or three letters a narrow language button shows. */
  readonly short: string;
  /** ISO 15924: the script it is written in. */
  readonly script: string;
}

export const VISITOR_LANGUAGES: readonly VisitorLanguage[] = [
  { id: 'en', file: 'en', dir: 'ltr', intl: 'en-US', name: 'English', english: 'English', short: 'EN', script: 'Latn' },
  { id: 'fa', file: 'fa', dir: 'rtl', intl: 'fa-IR', name: 'فارسی', english: 'Persian', short: 'فا', script: 'Arab' },
  { id: 'tr', file: 'tr', dir: 'ltr', intl: 'tr-TR', name: 'Türkçe', english: 'Turkish', short: 'TR', script: 'Latn' },
  { id: 'ar', file: 'ar', dir: 'rtl', intl: 'ar-u-nu-latn', name: 'العربية', english: 'Arabic', short: 'ع', script: 'Arab' },
  { id: 'de', file: 'de', dir: 'ltr', intl: 'de-DE', name: 'Deutsch', english: 'German', short: 'DE', script: 'Latn' },
  { id: 'fr', file: 'fr', dir: 'ltr', intl: 'fr-FR', name: 'Français', english: 'French', short: 'FR', script: 'Latn' },
  { id: 'es', file: 'es', dir: 'ltr', intl: 'es-ES', name: 'Español', english: 'Spanish', short: 'ES', script: 'Latn' },
  { id: 'it', file: 'it', dir: 'ltr', intl: 'it-IT', name: 'Italiano', english: 'Italian', short: 'IT', script: 'Latn' },
  { id: 'pt-BR', file: 'pt-br', dir: 'ltr', intl: 'pt-BR', name: 'Português (Brasil)', english: 'Portuguese (Brazil)', short: 'PT', script: 'Latn' },
  { id: 'nl', file: 'nl', dir: 'ltr', intl: 'nl-NL', name: 'Nederlands', english: 'Dutch', short: 'NL', script: 'Latn' },
  { id: 'ru', file: 'ru', dir: 'ltr', intl: 'ru-RU', name: 'Русский', english: 'Russian', short: 'RU', script: 'Cyrl' },
  { id: 'uk', file: 'uk', dir: 'ltr', intl: 'uk-UA', name: 'Українська', english: 'Ukrainian', short: 'UK', script: 'Cyrl' },
  { id: 'pl', file: 'pl', dir: 'ltr', intl: 'pl-PL', name: 'Polski', english: 'Polish', short: 'PL', script: 'Latn' },
  { id: 'hi', file: 'hi', dir: 'ltr', intl: 'hi-IN', name: 'हिन्दी', english: 'Hindi', short: 'हि', script: 'Deva' },
  { id: 'zh-Hans', file: 'zh-hans', dir: 'ltr', intl: 'zh-Hans-CN', name: '简体中文', english: 'Chinese (Simplified)', short: '中', script: 'Hans' },
  { id: 'ja', file: 'ja', dir: 'ltr', intl: 'ja-JP', name: '日本語', english: 'Japanese', short: '日', script: 'Jpan' },
  { id: 'ko', file: 'ko', dir: 'ltr', intl: 'ko-KR', name: '한국어', english: 'Korean', short: '한', script: 'Kore' },
  { id: 'he', file: 'he', dir: 'rtl', intl: 'he-IL', name: 'עברית', english: 'Hebrew', short: 'עב', script: 'Hebr' },
  { id: 'id', file: 'id', dir: 'ltr', intl: 'id-ID', name: 'Bahasa Indonesia', english: 'Indonesian', short: 'ID', script: 'Latn' },
  { id: 'ur', file: 'ur', dir: 'rtl', intl: 'ur-PK', name: 'اردو', english: 'Urdu', short: 'ار', script: 'Arab' },
];

export const VISITOR_LANGUAGE_IDS: readonly string[] = VISITOR_LANGUAGES.map((l) => l.id);
/** Written in the widget's own files, in every build; the others need their pack. */
export const BUILT_IN_VISITOR_LANGUAGES: readonly string[] = ['en', 'fa', 'tr'];

const BY_KEY = new Map(VISITOR_LANGUAGES.map((l) => [l.id.toLowerCase(), l]));
/** ISO 639's old codes, which some systems still send. */
const OLD_CODES: Readonly<Record<string, string>> = { iw: 'he', in: 'id' };
/** Chinese written in Traditional characters: not Simplified, which these visitors do not read as theirs. */
const TRADITIONAL = new Set(['tw', 'hk', 'mo']);

/** The registry's row of an exact id (any letter case), or null. */
export function visitorLanguage(id: unknown): VisitorLanguage | null {
  return typeof id === 'string' ? BY_KEY.get(id.trim().toLowerCase()) ?? null : null;
}

/** Whether the language's words come from a pack (shared/visitorPacks). */
export function isPackLanguage(id: unknown): boolean {
  const language = visitorLanguage(id);
  return !!language && !BUILT_IN_VISITOR_LANGUAGES.includes(language.id);
}

/**
 * The registry's language for any BCP 47 tag (`de-AT` → `de`, `pt-PT` →
 * `pt-BR`, `zh-CN` → `zh-Hans`, `iw` → `he`), '' for one it does not have.
 * Traditional Chinese (`zh-Hant`, `zh-TW`, `zh-HK`, `zh-MO`) is '' too. With
 * `allowed`, only one of those.
 */
export function resolveVisitorLanguage(tag: unknown, allowed?: readonly string[]): string {
  if (typeof tag !== 'string') return '';
  const parts = tag.trim().toLowerCase().replace(/_/g, '-').split('-');
  if (parts.length > 8 || !/^[a-z]{2,3}$/.test(parts[0])) return '';
  const base = Object.prototype.hasOwnProperty.call(OLD_CODES, parts[0]) ? OLD_CODES[parts[0]] : parts[0];
  let id: string;
  if (base === 'zh') {
    const script = parts.slice(1).find((p) => p.length === 4);
    const region = parts.slice(1).find((p) => p.length === 2);
    if (script === 'hant' || (script !== 'hans' && !!region && TRADITIONAL.has(region))) return '';
    id = 'zh-Hans';
  } else {
    id = base === 'pt' ? 'pt-BR' : BY_KEY.get(base)?.id ?? '';
  }
  return id && (!allowed || allowed.includes(id)) ? id : '';
}

/**
 * The visitor's preferred language among `allowed`, from an Accept-Language
 * header (its q-values, ties in order), '' when none is. At most 20 entries
 * are read. A bare `zh` after a Traditional Chinese tag is the browser's own
 * shortening of it (Chrome sends `zh-TW,zh;q=0.9,…`), so it is Traditional
 * too: only a tag that names Simplified (`zh-CN`, `zh-Hans`) is that.
 */
export function preferredVisitorLanguage(header: unknown, allowed: readonly string[]): string {
  if (typeof header !== 'string' || !header) return '';
  const wanted = header.split(',').slice(0, 20).map((part, i) => {
    const [tag, ...params] = part.trim().split(';');
    const given = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const q = given ? Number(given.slice(2)) : 1;
    return { tag, q: Number.isFinite(q) ? q : 0, i };
  }).filter((w) => w.q > 0).sort((a, b) => b.q - a.q || a.i - b.i);
  let traditional = false;
  for (const w of wanted) {
    const tag = w.tag.trim();
    if (traditional && /^zh$/i.test(tag)) continue;
    if (/^zh[-_]/i.test(tag) && !resolveVisitorLanguage(tag)) traditional = true;
    const id = resolveVisitorLanguage(tag, allowed);
    if (id) return id;
  }
  return '';
}

// ─── The Super Admin's list, per edition ──────────────────────────────────

/**
 * A language for one brand: off, shown to the Super Admin only (inside the
 * panel, docs/visitor-widget/P2C.md §6), or offered to visitors.
 */
export const VISITOR_LANGUAGE_STATES = ['disabled', 'preview', 'published'] as const;
export type VisitorLanguageState = (typeof VISITOR_LANGUAGE_STATES)[number];

/** `widget_edition_settings.visitor_languages` (migrations 449, 449c). */
export interface VisitorLanguagePolicy {
  /** Published: the languages widgets may speak, in the order a selector lists them. [] = not set up: today's languages. */
  enabled: string[];
  /**
   * In preview: never in `enabled`, absent when there is none. Only the Super
   * Admin's own page reads it. Everything a visitor or a workspace gets is
   * made from publicVisitorLanguagePolicy, which has no such key.
   */
  preview?: string[];
  /** Read when nothing else decides; null = the first of the list. */
  fallback: string | null;
}

export const NO_VISITOR_LANGUAGE_POLICY: Readonly<VisitorLanguagePolicy> = { enabled: [], fallback: null };

/** Exact registry ids, once each, in the order given; anything else is left out. */
export function cleanVisitorLanguageList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids = value.slice(0, 200).map((v) => visitorLanguage(v)?.id ?? '').filter(Boolean);
  return [...new Set(ids)];
}

/** The stored policy, read leniently: an unreadable one is no policy. */
export function readVisitorLanguagePolicy(value: unknown): VisitorLanguagePolicy {
  const raw = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const enabled = cleanVisitorLanguageList(raw.enabled);
  const fallback = visitorLanguage(raw.fallback)?.id ?? null;
  return { enabled, ...previewOf(raw.preview, enabled), fallback: fallback && enabled.includes(fallback) ? fallback : null };
}

/** `{ preview }` without what is published; `{}` with none. */
function previewOf(value: unknown, enabled: readonly string[]): { preview?: string[] } {
  const preview = cleanVisitorLanguageList(value).filter((id) => !enabled.includes(id));
  return preview.length ? { preview } : {};
}

/** The policy without its preview: the only one the widgets, the workspaces' pages and the caches may hold. */
export function publicVisitorLanguagePolicy(policy: VisitorLanguagePolicy): VisitorLanguagePolicy {
  return { enabled: policy.enabled, fallback: policy.fallback };
}

export function visitorLanguageState(policy: Pick<VisitorLanguagePolicy, 'enabled' | 'preview'>, id: string): VisitorLanguageState {
  return policy.enabled.includes(id) ? 'published' : policy.preview?.includes(id) ? 'preview' : 'disabled';
}

/** The policy with one language in another state: published ones keep their order, a new one comes last. */
export function withVisitorLanguageState(policy: VisitorLanguagePolicy, id: string, state: VisitorLanguageState): VisitorLanguagePolicy {
  if (visitorLanguageState(policy, id) === state) return policy;
  const enabled = policy.enabled.filter((x) => x !== id);
  const preview = (policy.preview ?? []).filter((x) => x !== id);
  if (state === 'published') enabled.push(id);
  if (state === 'preview') preview.push(id);
  return {
    enabled,
    ...(preview.length ? { preview } : {}),
    fallback: policy.fallback && enabled.includes(policy.fallback) ? policy.fallback : null,
  };
}

export type VisitorLanguagePolicyError =
  | 'visitor_language_unknown' | 'visitor_language_preview_unknown' | 'visitor_language_fallback_not_enabled';

/**
 * The policy a save asks for, read strictly. Without `preview` (a page opened
 * before there was one) the stored list stays, less what is published now.
 */
export function parseVisitorLanguagePolicy(
  value: { enabled: readonly string[]; preview?: readonly string[] | null; fallback?: string | null },
  stored?: Pick<VisitorLanguagePolicy, 'preview'> | null,
): { ok: true; policy: VisitorLanguagePolicy } | { ok: false; code: VisitorLanguagePolicyError } {
  if (value.enabled.some((id) => !visitorLanguage(id))) return { ok: false, code: 'visitor_language_unknown' };
  if (value.preview?.some((id) => !visitorLanguage(id))) return { ok: false, code: 'visitor_language_preview_unknown' };
  const enabled = cleanVisitorLanguageList(value.enabled);
  const preview = previewOf(value.preview ?? stored?.preview, enabled);
  if (!value.fallback) return { ok: true, policy: { enabled, ...preview, fallback: null } };
  const fallback = visitorLanguage(value.fallback)?.id;
  if (!fallback) return { ok: false, code: 'visitor_language_unknown' };
  if (!enabled.includes(fallback)) return { ok: false, code: 'visitor_language_fallback_not_enabled' };
  return { ok: true, policy: { enabled, ...preview, fallback } };
}

/** Whether the Super Admin set visitor languages up; without it (a preview alone included) every widget is as before P2. */
export function visitorLanguagesOn(policy: VisitorLanguagePolicy): boolean {
  return policy.enabled.length > 0;
}

/**
 * The languages one workspace's widget may speak: the platform's, or the ones
 * of them the workspace offers (`widget_settings.widget_languages`; null, or
 * a list with none of the platform's, is all of them). `shipped` says whether
 * the build made a language's files: one it did not make is never offered.
 */
export function offeredVisitorLanguages(
  policy: VisitorLanguagePolicy,
  workspace: unknown,
  shipped: (id: string) => boolean = () => true,
): string[] {
  const platform = policy.enabled.filter(shipped);
  const own = Array.isArray(workspace) ? cleanVisitorLanguageList(workspace) : [];
  const kept = platform.filter((id) => own.includes(id));
  return kept.length ? kept : platform;
}

export interface VisitorLanguageInput {
  /** What the visitor picked in the widget's own selector on this site. */
  choice?: unknown;
  /** The workspace's fixed language; 'auto' or nothing follows the visitor. */
  fixed?: unknown;
  /** The request's Accept-Language header. */
  header?: unknown;
  /** The workspace's own language (`widget_settings.locale`). */
  workspaceLocale?: unknown;
  /** The languages this widget may speak (offeredVisitorLanguages). */
  allowed: readonly string[];
  /** The Super Admin's fallback. */
  fallback?: string | null;
}

/**
 * The language a visitor reads, always one of `allowed` ('en' when that is
 * empty): the workspace's fixed one; else, on automatic, the visitor's own
 * choice, the browser's, the workspace's, the platform's fallback, the first
 * allowed. A choice never overrides a fixed language: the selector is not
 * there then, so a stored choice is from before.
 */
export function resolveVisitorUiLanguage(input: VisitorLanguageInput): string {
  const { allowed } = input;
  const fallback = (input.fallback && allowed.includes(input.fallback) ? input.fallback : '') || allowed[0] || 'en';
  if (typeof input.fixed === 'string' && input.fixed && input.fixed !== 'auto') {
    return resolveVisitorLanguage(input.fixed, allowed) || fallback;
  }
  return resolveVisitorLanguage(input.choice, allowed)
    || preferredVisitorLanguage(input.header, allowed)
    || resolveVisitorLanguage(input.workspaceLocale, allowed)
    || fallback;
}

/** Whether a visitor has something to choose: two languages or more, and no fixed one. */
export function offersLanguageChoice(allowed: readonly string[], fixed: unknown): boolean {
  return allowed.length > 1 && (typeof fixed !== 'string' || !fixed || fixed === 'auto');
}

export interface WidgetVisitorLanguage {
  /** The language this visitor reads. */
  id: string;
  /** What the widget's selector lists, the current one included; [] = no selector. */
  options: string[];
}

/** The one language the widget is fixed to, or null while it follows each visitor. */
const fixedLanguage = (fixed: unknown): string | null => (typeof fixed === 'string' && fixed && fixed !== 'auto' ? fixed : null);

/**
 * The languages a workspace's widget can speak now. A fixed language is held
 * to the platform's list only, never to the workspace's own subset, which its
 * settings may still hold from before. The one rule for the widget itself, for
 * the texts it is given and for the languages those are translated into.
 */
export function widgetOfferedLanguages(
  policy: VisitorLanguagePolicy,
  workspace: { widget_language?: unknown; widget_languages?: unknown } | null | undefined,
  shipped?: (id: string) => boolean,
): string[] {
  return offeredVisitorLanguages(policy, fixedLanguage(workspace?.widget_language) ? null : workspace?.widget_languages, shipped);
}

/**
 * The language and the selector of one visitor of the chat widget, or null
 * while the Super Admin has set no visitor languages up (the caller then
 * decides as before P2) or the build made none of them.
 */
export function widgetVisitorLanguage(input: {
  policy: VisitorLanguagePolicy;
  workspace: { widget_language?: unknown; widget_languages?: unknown; locale?: unknown };
  choice?: unknown;
  header?: unknown;
  shipped?: (id: string) => boolean;
}): WidgetVisitorLanguage | null {
  if (!visitorLanguagesOn(input.policy)) return null;
  const fixed = input.workspace.widget_language;
  const allowed = widgetOfferedLanguages(input.policy, input.workspace, input.shipped);
  if (!allowed.length) return null;
  const id = resolveVisitorUiLanguage({
    choice: input.choice, fixed, header: input.header, workspaceLocale: input.workspace.locale,
    allowed, fallback: input.policy.fallback,
  });
  return { id, options: offersLanguageChoice(allowed, fixed) ? allowed : [] };
}

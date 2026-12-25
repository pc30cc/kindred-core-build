/**
 * A visitor language pack (shared/visitorPacks/<file>.json): every word a
 * visitor reads in the two widgets, in one language, and the rules a pack
 * must meet before it ships (docs/visitor-widget/P2A.md §3 and §4).
 *
 * The reference a pack is held to is read out of the widget's own files by
 * scripts/build/widgetLocales.mjs, never copied. The build and
 * src/test/widget/visitorPacks.test.ts both use packProblems() here.
 *
 * Pure, without imports (the build scripts run this file as it is).
 */

/** The sections of a pack, in the order they are written. */
export const PACK_SECTIONS = ['core', 't1', 't1x', 't2', 't2x', 'csat', 'loader', 'server', 'call'] as const;
export type PackSection = (typeof PACK_SECTIONS)[number];
export type PackWords = Record<string, string>;

export type VisitorLanguagePackFile = {
  /** The registry id (shared/visitorLanguages.ts). */
  id: string;
  /**
   * Written by a machine and not read by a native reader yet: 'machine'.
   * Set to 'native' only by the person who read it.
   */
  review: 'machine' | 'native';
  /**
   * The words equal to English on purpose, as `section.key`, each with why
   * ("the same word in German").
   */
  sameAsEnglish?: Record<string, string>;
  /**
   * What may stand right after a number without changing with it, e.g.
   * "min", "мин". Any other word after {n} must not depend on the number.
   */
  units?: string[];
} & Record<PackSection, PackWords>;

/** `{ section: { en: {key: text}, fa: …, tr: … } }` (scripts/build/widgetLocales.mjs readWidgetWords). */
export type WidgetWords = Record<PackSection, Record<string, PackWords>>;

/**
 * The sentences that count something, with the placeholder that counts.
 * Languages have up to six plural forms and the widget picks none, so a pack
 * words these so that no word changes with the number ("Artikel: {n}"), or
 * puts an unchanging unit after it (`units`).
 */
export const COUNTED: Readonly<Record<string, string>> = {
  'core.homeReplyEstimate': 'n',
  'core.kbFound': 'n',
  'core.queuePlaceWait': 'min',
  'core.ciMinutes': 'm',
  'core.ciMinutesSeconds': 'm',
  'core.ciSeconds': 's',
  'core.ciWaitMinutes': 'm',
  't1.count': 'n',
  't1.readT': 'n',
  't1x.routingInQueue': 'min',
  't2.helpSub': 'n',
  't2.arts': 'n',
  't2.found': 'n',
  't2.read': 'n',
  'loader.unreadMany': 'n',
  'call.message_min': 'n',
  'call.err_wait_seconds': 'n',
  'call.err_message_short': 'n',
  'call.err_cooldown': 'n',
  'call.eta_value_minutes': 'n',
};

/** Not words of a language: the byte units and an example address, the same everywhere unless a pack says otherwise. */
const NOT_WORDS = /^(?:[KM]?B|\S+@\S+)$/;
/** t2's sentences with an English plural ending ("article{s}"): English grammar, never in a pack. */
const ENGLISH_PLURAL_KEYS = new Set(['t2.helpSub', 't2.arts', 't2.found']);

/** Buttons and labels on one line: at most this many times the English width (plus a little for short words). */
const TIGHT_RATIO = 1.6;
/** A sentence: longer than this is not the short language of a widget. */
const LOOSE_RATIO = 2.2;

/** The placeholders a translation of `section.key` must have. */
export function wantedPlaceholders(at: string, english: string): string {
  return placeholdersOf(ENGLISH_PLURAL_KEYS.has(at) ? english.split('{s}').join('') : english);
}

/** The `{name}` placeholders of a text, sorted, one string ('' for none). */
export function placeholdersOf(text: string): string {
  return (String(text).match(/\{\w+\}/g) ?? []).sort().join(' ');
}

/** A text's width in Latin letters: a CJK sign counts two, a combining mark none. */
export function textWidth(text: string): number {
  let width = 0;
  for (const ch of String(text).replace(/\{\w+\}/g, 'xxx')) {
    if (/\p{M}|[\u200b-\u200f\u2060-\u2069]/u.test(ch)) continue;
    width += /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  }
  return width;
}

/**
 * How wide a pack's text may be, for the English it stands for: the ratio,
 * or what the design already carries in Persian or Turkish (`shipped`).
 */
export function maxTextWidth(english: string, shipped: readonly (string | undefined)[] = []): number {
  const width = textWidth(english);
  const byRatio = width <= 24 ? Math.max(12, Math.ceil(width * TIGHT_RATIO) + 4) : Math.ceil(width * LOOSE_RATIO);
  return Math.max(byRatio, ...shipped.map((text) => (text ? textWidth(text) : 0)));
}

/** Whether the language has more than one plural form at all. */
function hasPlurals(id: string): boolean {
  try { return new Intl.PluralRules(id).resolvedOptions().pluralCategories.length > 1; } catch { return true; }
}

export interface PackProblem {
  /** `section.key`, or the section, or 'pack'. */
  at: string;
  problem: string;
}

/**
 * Everything wrong with a pack; [] = it may ship. `id` is the registry id its
 * file name stands for.
 */
export function packProblems(pack: unknown, reference: WidgetWords, id: string): PackProblem[] {
  const out: PackProblem[] = [];
  const say = (at: string, problem: string) => { out.push({ at, problem }); };
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return [{ at: 'pack', problem: 'not an object' }];
  const p = pack as Partial<VisitorLanguagePackFile> & Record<string, unknown>;
  if (p.id !== id) say('pack', `id is ${JSON.stringify(p.id)}, not ${id}`);
  if (p.review !== 'machine' && p.review !== 'native') say('pack', 'review is neither "machine" nor "native"');
  const same = (p.sameAsEnglish ?? {}) as Record<string, unknown>;
  const units = Array.isArray(p.units) ? p.units.filter((u): u is string => typeof u === 'string' && !!u) : [];
  for (const name of Object.keys(p)) {
    if (!['id', 'review', 'sameAsEnglish', 'units', ...PACK_SECTIONS].includes(name)) say('pack', `unknown section ${name}`);
  }
  const plural = hasPlurals(id);
  const seen = new Set<string>();
  for (const section of PACK_SECTIONS) {
    const english = reference[section].en;
    const words = p[section] as unknown;
    if (!words || typeof words !== 'object' || Array.isArray(words)) { say(section, 'missing'); continue; }
    const own = words as Record<string, unknown>;
    for (const key of Object.keys(own)) if (!Object.prototype.hasOwnProperty.call(english, key)) say(`${section}.${key}`, 'the widget has no such word');
    for (const [key, source] of Object.entries(english)) {
      const at = `${section}.${key}`;
      const text = own[key];
      if (typeof text !== 'string' || !text.trim()) { say(at, 'missing'); continue; }
      // A joiner (", ", "e.g. ") may keep its space, or drop it (「、」).
      if ((/^\s/.test(text) && !/^\s/.test(source)) || (/\s$/.test(text) && !/\s$/.test(source))) say(at, 'space at an end');
      if (/[<>]|(?!\n)\p{Cc}/u.test(text)) say(at, 'a control character, "<" or ">"');
      const wanted = wantedPlaceholders(at, source);
      if (placeholdersOf(text) !== wanted) say(at, `placeholders ${placeholdersOf(text) || 'none'}, not ${wanted || 'none'}`);
      if (text === source && !NOT_WORDS.test(source) && /\p{L}/u.test(source.replace(/\{\w+\}/g, ''))) {
        seen.add(at);
        if (typeof same[at] !== 'string' || !(same[at] as string).trim()) say(at, `the same as English: "${source}"`);
      }
      const widest = maxTextWidth(source, [reference[section].fa?.[key], reference[section].tr?.[key]]);
      if (textWidth(text) > widest) say(at, `too long: ${textWidth(text)} for at most ${widest}`);
      const counts = COUNTED[at];
      if (plural && counts && text.includes(`{${counts}}`)) {
        const after = text.split(`{${counts}}`)[1].replace(/^[\s\u00a0\u202f~-]+/, '');
        const word = /^[\p{L}\p{M}'’]+\.?/u.exec(after)?.[0] ?? '';
        if (word && !units.includes(word) && !units.includes(word.replace(/\.$/, ''))) {
          say(at, `"${word}" after {${counts}} would change with the number: reword it, or name it in units`);
        }
      }
    }
  }
  for (const at of Object.keys(same)) if (!seen.has(at)) say(at, 'named in sameAsEnglish, but it is not the same as English');
  return out;
}

// ─── What a widget page gets ──────────────────────────────────────────────

/** One language as the chat widget reads it: `window.__gs_i18n[id]`. */
export interface ChatLanguagePack {
  dir: 'ltr' | 'rtl';
  intl: string;
  core: PackWords;
  /** The template's own words by its renderer, over its extras' and the rating's; absent where the renderer has the language itself. */
  words?: Record<'default' | 't1' | 't2', PackWords>;
}

export function chatPackOf(
  pack: Pick<VisitorLanguagePackFile, PackSection>, language: { dir: 'ltr' | 'rtl'; intl: string },
): ChatLanguagePack {
  return {
    dir: language.dir,
    intl: language.intl,
    core: pack.core,
    words: {
      default: { ...pack.csat },
      t1: { ...pack.csat, ...pack.t1x, ...pack.t1 },
      t2: { ...pack.csat, ...pack.t2x, ...pack.t2 },
    },
  };
}

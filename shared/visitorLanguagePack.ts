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

/**
 * The sections of a pack, in the order they are written. `form`
 * (shared/widgetFormWords.ts), `flow` (shared/widgetFlowWords.ts), `shop`
 * (shared/widgetShopWords.ts) and `ticket` (shared/widgetTicketWords.ts) are
 * drawn by the widget but sent by the server with /config, only where they
 * are used, and so is `callx` (shared/widgetCallWords.ts: calls offered in the
 * chat, a screen shown in a call); `ai` (the AI's fixed lines,
 * shared/aiFixedLines.ts) and `mail` (the visitor's reply e-mail,
 * shared/visitorMailWords.ts) are the server's alone. chatPackOf() names none
 * of the six, so no widget file carries them.
 * `controls` (shared/widgetControlsWords.ts: the chat's menu, the separate
 * window, "End chat", the printout) is sent like `form`, and in no widget
 * file either.
 */
export const PACK_SECTIONS = ['core', 't1', 't1x', 't2', 't2x', 'csat', 'loader', 'server', 'call', 'callx', 'controls', 'form', 'flow', 'shop', 'ticket', 'ai', 'mail'] as const;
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
  'ticket.unread': 'n',
  'call.message_min': 'n',
  'call.err_wait_seconds': 'n',
  'call.err_message_short': 'n',
  'call.err_cooldown': 'n',
  'call.eta_value_minutes': 'n',
  'controls.newReplies': 'n',
  'controls.docOlder': 'n',
};

/**
 * Buttons whose words are SENT as the visitor's own message (the way to the
 * team, t2's order row): the operator reads them as if the visitor had typed
 * them, so they are in the visitor's voice, never an order to the visitor
 * ("I want to talk to your team", not "Talk to our team"). For whoever writes
 * or reads a pack; no code can check it.
 */
export const VISITOR_VOICE: readonly string[] = ['server.topicContact', 't2.trackMsg', 'flow.human'];

/** Not words of a language: the byte units and an example address, the same everywhere unless a pack says otherwise. */
const NOT_WORDS = /^(?:[KM]?B|\S+@\S+)$/;
/** Whether a text of the widget holds words at all: not a comma, a unit of bytes or an example address. */
export function hasWords(text: string): boolean {
  return !NOT_WORDS.test(text) && /\p{L}/u.test(text.replace(/\{\w+\}/g, ''));
}
/** t2's sentences with an English plural ending ("article{s}"): English grammar, never in a pack. */
const ENGLISH_PLURAL_KEYS = new Set(['t2.helpSub', 't2.arts', 't2.found']);

/** Buttons and labels on one line: at most this many times the English width (plus a little for short words). */
const TIGHT_RATIO = 1.6;
/** A sentence: longer than this is not the short language of a widget. */
const LOOSE_RATIO = 2.2;
/** Sections whose texts stand in a chat bubble, a mail or a page of their own: no button's width holds them. */
export const FREE_SECTIONS: readonly string[] = ['ai', 'mail'];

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
 * `section` says when nothing is laid out around it.
 */
export function maxTextWidth(english: string, shipped: readonly (string | undefined)[] = [], section?: string): number {
  const width = textWidth(english);
  const byRatio = section && FREE_SECTIONS.includes(section) ? Math.ceil(width * LOOSE_RATIO) + 8 : width <= 24 ? Math.max(12, Math.ceil(width * TIGHT_RATIO) + 4) : Math.ceil(width * LOOSE_RATIO);
  return Math.max(byRatio, ...shipped.map((text) => (text ? textWidth(text) : 0)));
}

/** Whether the language has more than one plural form at all. */
function hasPlurals(id: string): boolean {
  try { return new Intl.PluralRules(id).resolvedOptions().pluralCategories.length > 1; } catch { return true; }
}

/**
 * What Super Admin's language list reports about a language's words
 * (shared/visitorLanguageReview.ts), in the order it is told:
 *   missing       a word that is not there, or one the widget does not have
 *   untranslated  still the English word, without a reason
 *   placeholders  a {name} lost, added or renamed
 *   plurals       a word that would change with the number
 *   direction     a word in the other direction's script, or a direction mark
 *   width         too wide for the place it stands in
 *   form          a space, a control character, the file's own fields
 */
export const PACK_CHECKS = ['missing', 'untranslated', 'placeholders', 'plurals', 'direction', 'width', 'form'] as const;
export type PackCheck = (typeof PACK_CHECKS)[number];

export interface PackProblem {
  /** `section.key`, or the section, or 'pack'. */
  at: string;
  check: PackCheck;
  problem: string;
}

/** Scripts read from right to left. */
const RTL_LETTER = /[\p{Script=Arab}\p{Script=Hebr}]/u;
/** ISO 15924 (shared/visitorLanguages.ts `script`) → a letter of it. Latin words stand in every language, so Latn has no letter it must have. */
const SCRIPT_LETTER: Readonly<Record<string, RegExp>> = {
  Arab: /\p{Script=Arab}/u,
  Hebr: /\p{Script=Hebr}/u,
  Cyrl: /\p{Script=Cyrl}/u,
  Deva: /\p{Script=Deva}/u,
  Hans: /\p{Script=Han}/u,
  Jpan: /[\p{Script=Han}\p{Script=Hira}\p{Script=Kana}]/u,
  Kore: /\p{Script=Hang}/u,
};
/** Embeddings, overrides and isolates: a word wearing one turns the text after it. */
const DIRECTION_MARK = /[\u202a-\u202e\u2066-\u2069]/;

/** What is wrong with a word's direction for a language, '' when nothing is. `same`: left as English on purpose. */
export function directionProblem(text: string, language: { dir: 'ltr' | 'rtl'; script: string }, same = false): string {
  if (DIRECTION_MARK.test(text)) return 'a direction control character';
  if (language.dir === 'ltr' && RTL_LETTER.test(text)) return 'right-to-left letters in a left-to-right language';
  const letter = SCRIPT_LETTER[language.script];
  if (!same && letter && hasWords(text) && !letter.test(text)) return `no letter of its own script (${language.script})`;
  return '';
}

/**
 * Everything wrong with a pack; [] = it may ship. `id` is the registry id its
 * file name stands for, `language` that row: with it the direction is checked.
 */
export function packProblems(
  pack: unknown, reference: WidgetWords, id: string, language?: { dir: 'ltr' | 'rtl'; script: string },
): PackProblem[] {
  const out: PackProblem[] = [];
  const say = (at: string, check: PackCheck, problem: string) => { out.push({ at, check, problem }); };
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return [{ at: 'pack', check: 'form', problem: 'not an object' }];
  const p = pack as Partial<VisitorLanguagePackFile> & Record<string, unknown>;
  if (p.id !== id) say('pack', 'form', `id is ${JSON.stringify(p.id)}, not ${id}`);
  if (p.review !== 'machine' && p.review !== 'native') say('pack', 'form', 'review is neither "machine" nor "native"');
  const same = (p.sameAsEnglish ?? {}) as Record<string, unknown>;
  const units = Array.isArray(p.units) ? p.units.filter((u): u is string => typeof u === 'string' && !!u) : [];
  for (const name of Object.keys(p)) {
    if (!['id', 'review', 'sameAsEnglish', 'units', ...PACK_SECTIONS].includes(name)) say('pack', 'form', `unknown section ${name}`);
  }
  const plural = hasPlurals(id);
  const seen = new Set<string>();
  for (const section of PACK_SECTIONS) {
    const english = reference[section].en;
    const words = p[section] as unknown;
    if (!words || typeof words !== 'object' || Array.isArray(words)) { say(section, 'missing', 'missing'); continue; }
    const own = words as Record<string, unknown>;
    for (const key of Object.keys(own)) if (!Object.prototype.hasOwnProperty.call(english, key)) say(`${section}.${key}`, 'missing', 'the widget has no such word');
    for (const [key, source] of Object.entries(english)) {
      const at = `${section}.${key}`;
      const text = own[key];
      if (typeof text !== 'string' || !text.trim()) { say(at, 'missing', 'missing'); continue; }
      // A joiner (", ", "e.g. ") may keep its space, or drop it (「、」).
      if ((/^\s/.test(text) && !/^\s/.test(source)) || (/\s$/.test(text) && !/\s$/.test(source))) say(at, 'form', 'space at an end');
      if (/[<>]|(?!\n)\p{Cc}/u.test(text)) say(at, 'form', 'a control character, "<" or ">"');
      const wanted = wantedPlaceholders(at, source);
      if (placeholdersOf(text) !== wanted) say(at, 'placeholders', `placeholders ${placeholdersOf(text) || 'none'}, not ${wanted || 'none'}`);
      if (text === source && hasWords(source)) {
        seen.add(at);
        if (typeof same[at] !== 'string' || !(same[at] as string).trim()) say(at, 'untranslated', `the same as English: "${source}"`);
      }
      const turned = language && directionProblem(text, language, text === source || typeof same[at] === 'string');
      if (turned) say(at, 'direction', turned);
      const widest = maxTextWidth(source, [reference[section].fa?.[key], reference[section].tr?.[key]], section);
      if (textWidth(text) > widest) say(at, 'width', `too long: ${textWidth(text)} for at most ${widest}`);
      const counts = COUNTED[at];
      if (plural && counts && text.includes(`{${counts}}`)) {
        const after = text.split(`{${counts}}`)[1].replace(/^[\s\u00a0\u202f~-]+/, '');
        const word = /^[\p{L}\p{M}'’]+\.?/u.exec(after)?.[0] ?? '';
        if (word && !units.includes(word) && !units.includes(word.replace(/\.$/, ''))) {
          say(at, 'plurals', `"${word}" after {${counts}} would change with the number: reword it, or name it in units`);
        }
      }
    }
  }
  for (const at of Object.keys(same)) if (!seen.has(at)) say(at, 'untranslated', 'named in sameAsEnglish, but it is not the same as English');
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

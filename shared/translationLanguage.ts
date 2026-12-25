/**
 * The languages of a translated conversation (docs/visitor-widget/P2B.md):
 * the visitor's, a member's, and when a text needs no translation. Apart from
 * the language the widget is shown in, which only hints at the visitor's.
 *
 * The model names the language of what it translates. What is decided here,
 * without a model, is only what the letters and words prove: a text that may
 * be in another language is always translated, never passed over.
 *
 * Pure: no I/O.
 */
import { readLatinLanguage } from './latinLanguage.js';
import { resolveVisitorLanguage, visitorLanguage } from './visitorLanguages.js';

const LETTER = /\p{L}/gu;
/** A text shorter than this proves no language by itself ("ok", "hi", «مرسی»). */
const PROOF_LETTERS = 12;
/** A visitor's text shorter than this does not change the language they are answered in. */
const DETECTION_LETTERS = 12;

const LINK = /(?:https?:\/\/|www\.)\S{1,2000}|\S{1,64}@\S{1,255}/giu;

function letterCount(text: string): number {
  return (text.match(LETTER) ?? []).length;
}

function count(text: string, pattern: RegExp): number {
  return (text.match(pattern) ?? []).length;
}

/**
 * The language a text is certainly in, or null. Certain is: nearly every
 * letter is of one script, and that script, or letters and words only one
 * language has, name it. German, French and the other languages without such
 * a sign here, Hindi (Marathi, Nepali) and Chinese stay null.
 */
export function certainLanguage(text: string): string | null {
  const plain = text.normalize('NFC').replace(LINK, ' ');
  const letters = letterCount(plain);
  if (letters < PROOF_LETTERS) return null;
  const share = (pattern: RegExp) => count(plain, pattern) / letters;

  if (share(/\p{Script=Hangul}/gu) >= 0.9) return 'ko';
  if (share(/\p{Script=Hebrew}/gu) >= 0.9) return 'he';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]{2}/u.test(plain)
    && share(/[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}ー]/gu) >= 0.9) return 'ja';
  if (share(/\p{Script=Cyrillic}/gu) >= 0.9) {
    // Belarusian, Bulgarian, Kazakh and the rest share most letters.
    if (/[ўқұәөүңғһѓќљњђћџјѕ]/iu.test(plain)) return null;
    const russian = /[ыэё]/iu.test(plain);
    const ukrainian = /[їєґ]/iu.test(plain);
    if (ukrainian && !russian) return 'uk';
    if (russian && !/[іїєґ]/iu.test(plain)) return 'ru';
    return null;
  }
  if (share(/\p{Script=Arabic}/gu) >= 0.9) return arabicScript(plain);
  // Azerbaijani, Turkmen: near enough to Turkish to be taken for it.
  if (share(/\p{Script=Latin}/gu) >= 0.9 && !/[əñňýž]/iu.test(plain)) {
    const read = readLatinLanguage(plain);
    if (read.language === 'tr' && read.turkish >= 3 && read.other === 0 && read.english * 2 < read.turkish) return 'tr';
    // Dutch and the Scandinavian languages share small words with English ("in", "is", "we"), so most words have to be English.
    const words = (plain.match(/[\p{L}'’]+/gu) ?? []).length;
    if (read.language === 'en' && read.english >= 3 && read.english * 2 > words && read.other === 0 && read.turkish === 0 && !/[^\p{ASCII}\p{P}\p{S}\s]/u.test(plain)) return 'en';
  }
  return null;
}

/**
 * The language every line of a text is certainly in, or null: what a call may
 * be saved for. A majority is not enough: one line in another language under
 * several in this one has to be translated.
 */
export function certainThroughout(text: string): string | null {
  const lines = text.split('\n').filter((line) => letterCount(line.replace(LINK, ' ')) > 0);
  const [first = null, ...rest] = lines.map(certainLanguage);
  return rest.every((language) => language === first) ? first : null;
}

/** Persian, Arabic and Urdu by the letters the others lack; null for Pashto, Kurdish and what could be two of them. */
function arabicScript(text: string): string | null {
  if (/[ښځڅډړټڼېۍەڕڵۆێ]/u.test(text)) return null;
  const urdu = count(text, /[ٹڈڑںے]/gu);
  if (urdu >= 2) return 'ur';
  if (urdu > 0 || /[ھہ]/u.test(text)) return null;
  const persian = count(text, /(?:^|[^\p{L}])(?:است|هست|این|برای|می|را|از|که|شما)(?=[^\p{L}]|$)/gu);
  const arabic = count(text, /ة/gu) + count(text, /(?:^|[^\p{L}])(?:ال\p{L}{2,}|هل|هذا|هذه|إلى|على|التي|الذي)(?=[^\p{L}]|$)/gu);
  // A Persian text can carry an Arabic word or two, and be typed with an Arabic keyboard's ي and ك.
  // Azerbaijani in this script has Persian's letters, so a letter alone proves nothing.
  if (persian >= 1 && persian + count(text, /[پچژگ]/gu) >= 2 && arabic === 0) return 'fa';
  if (arabic >= 2 && persian === 0) return 'ar';
  return null;
}

/**
 * Whether two tags are one language to a reader: `pt-PT` and `pt-BR`, `en` and
 * `en-GB`. Simplified and Traditional Chinese are two.
 */
export function sameLanguage(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  const known = resolveVisitorLanguage(a);
  const other = resolveVisitorLanguage(b);
  if (known || other) return known === other;
  return a.trim().toLowerCase().split(/[-_]/)[0] === b.trim().toLowerCase().split(/[-_]/)[0];
}

/** A language tag as the model names it, in the stored shape; null for anything else. A widget language gets its own id. */
export function languageTag(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const tag = value.trim().replace(/_/g, '-');
  if (!/^[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3}$/.test(tag) || /^und\b/i.test(tag)) return null;
  return resolveVisitorLanguage(tag) || tag.toLowerCase();
}

/** A language a translation may be asked for: one of the registry's exact ids, else null. */
export function translationLanguage(value: unknown): string | null {
  return visitorLanguage(value)?.id ?? null;
}

/** The member's reading language: their choice, else their panel's language. */
export function readingLanguage(chosen: unknown, panelLanguage: string): { language: string; chosen: boolean } {
  const own = translationLanguage(chosen);
  return own ? { language: own, chosen: true } : { language: translationLanguage(panelLanguage) ?? 'en', chosen: false };
}

/**
 * The visitor's language: the operator's choice, else what their messages were
 * found to be in, else the language they read the widget in. A detected
 * language no translation can be asked for counts as unknown, so that nobody
 * is answered in the wrong one: the operator chooses.
 */
export function visitorMessageLanguage(input: {
  override: string | null | undefined;
  detected: string | null | undefined;
  widget: string | null | undefined;
}): { language: string | null; source: 'operator' | 'detected' | 'widget' | 'none' } {
  const chosen = translationLanguage(input.override);
  if (chosen) return { language: chosen, source: 'operator' };
  if (input.detected) {
    const known = resolveVisitorLanguage(input.detected);
    return known ? { language: known, source: 'detected' } : { language: null, source: 'none' };
  }
  const widget = resolveVisitorLanguage(input.widget);
  return widget ? { language: widget, source: 'widget' } : { language: null, source: 'none' };
}

/** Whether a visitor's text is long enough for its language to become the one they are answered in. */
export function decidesVisitorLanguage(text: string): boolean {
  return letterCount(text.replace(LINK, ' ')) >= DETECTION_LETTERS;
}

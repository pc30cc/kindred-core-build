/**
 * AI Agent — language policy service (Pass 1).
 *
 * Responsibilities:
 *   - Detect the visitor input language from the question text (cheap heuristic).
 *   - Decide which language the AI should reply in.
 *
 * Rules:
 *   - Understand visitor input in any supported language.
 *   - Reply in the language the visitor writes in, when the text says which
 *     one it is and the workspace answers in it.
 *   - A text that does not say it ("ok", an order number, a product's name)
 *     follows the language the visitor's widget shows, then the widget's
 *     setting, then the workspace's, then English.
 *
 * No IO, no LLM. Safe to call inline.
 */
import { readLatinLanguage } from '../../../shared/latinLanguage.js';

export type SupportedLanguage = 'en' | 'fa' | 'tr' | 'ar' | 'unknown';

export interface LanguageDecision {
  inputLanguage: SupportedLanguage;
  widgetLocale: string;          // raw value as stored on the workspace
  responseLanguage: string;      // BCP-47-ish locale the AI should use
  /** 'other_language': the text is in a language the AI has no rule for (German, French); English when it is allowed. */
  source: 'visitor_detected' | 'other_language' | 'shown_fallback' | 'widget_fallback' | 'workspace_fallback' | 'fallback_en';
  detectionConfidence: number;   // 0..1 — how sure we are about inputLanguage
  mixedLanguageDetected: boolean;
}

/** Whether the text itself said the language it is answered in; otherwise the answer's language is a fallback. */
export function saysLanguage(decision: Pick<LanguageDecision, 'source'>): boolean {
  return decision.source === 'visitor_detected' || decision.source === 'other_language';
}

export interface DetectOptions {
  /**
   * The languages the workspace answers in. Persian and Arabic share most of
   * their letters ("سلام"): a text with no sign of Arabic is Persian where
   * Persian is offered and Arabic is not.
   */
  allowedLocales?: readonly string[] | null;
}

/** detectInputLanguageDetailed's language alone. */
export function detectInputLanguage(text: string, options: DetectOptions = {}): SupportedLanguage {
  return detectInputLanguageDetailed(text, options).language;
}

const LETTER = '[\\p{L}\\p{M}\\p{N}_]';
/**
 * What only Arabic writes, beside the letters and words scored below: a word
 * that begins with أ or إ, everyday Arabic words Persian does not use, and the
 * article ال (not the Persian words that begin with those letters).
 */
const ARABIC_SIGN = new RegExp(
  `(?<!${LETTER})(?:[أإ]|(?:مرحبا|أهلا|اهلا|شكرا|شكراً|هل|هو|هي|كم|نعم|ليس|متى|لماذا|اريد|عندي|عندكم|لدي|لديكم|طلبي|السلام عليكم)(?!${LETTER})`
  + `|[وبف]?ال(?!ان(?!${LETTER})|آن|بت|زام|تماس|هام|هه|هی|ماس|ف|گ|ک|حاق|قا|تهاب|تیام|سا|بوم|حمد|بسه|یاف|نگو)[\\p{L}]{3})`,
  'u',
);

/**
 * Detailed detection — returns language, confidence and mixed-language flag.
 * The script with more words decides first; then Persian and Arabic are told
 * apart by their own letters and words, and Latin text by its words
 * (shared/latinLanguage.ts). `other`: Latin text in a language that is none
 * of the supported ones.
 */
export function detectInputLanguageDetailed(text: string, options: DetectOptions = {}): {
  language: SupportedLanguage;
  confidence: number;
  mixed: boolean;
  other: boolean;
  scores: Record<SupportedLanguage, number>;
} {
  const s = (text || '').trim();
  const empty = { language: 'unknown' as SupportedLanguage, confidence: 0, mixed: false, other: false, scores: { en: 0, fa: 0, tr: 0, ar: 0, unknown: 0 } };
  if (!s) return empty;

  let fa = 0, ar = 0, total = 0;
  // Persian and Arabic share the vast majority of their alphabet (both are
  // Perso-Arabic script), so per-character scoring MUST NOT weight shared
  // letters as strongly as script-specific ones -- doing so previously made
  // ordinary Persian sentences classify as 'ar', since most Persian letters
  // are also valid Arabic letters. Three buckets instead of two:
  //   - persianOnly: letters that exist ONLY in Persian orthography, never
  //     standard Arabic (\u067E \u0686 \u0698 \u06A9 \u06AF \u06CC).
  //   - arabicOnly: letters/marks that exist in standard Arabic orthography
  //     but that correctly-typed Persian never uses -- the Arabic forms of
  //     kaf/yeh (\u0643/\u064A, as opposed to Persian's \u06A9/\u06CC) and
  //     taa marbuta (\u0629), plus Arabic diacritics (harakat,
  //     \u064B-\u0652) common in formal/vocalized Arabic and essentially
  //     never used in Persian.
  //   - the remaining shared Perso-Arabic-script range: still a real signal
  //     that the text is Persian-or-Arabic rather than Latin/other, but
  //     weighted low so it can't drown out the two script-specific buckets.
  const persianOnly = /[\u067E\u0686\u0698\u06A9\u06AF\u06CC]/;
  // Base Arabic-only letters and the Arabic diacritic range are kept in
  // separate classes (joined by alternation) rather than one combined
  // class: eslint's no-misleading-character-class rule flags a class that
  // mixes standalone letters with combining marks, since combining marks
  // can visually merge with an adjacent character. Splitting into two
  // classes matches the exact same set of single characters.
  const arabicOnly = /(?:[\u0643\u064A\u0629]|[\u064B-\u0652])/;
  const arabicRange = /[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF]/;
  for (const ch of s) {
    if (/\s/.test(ch)) continue;
    total += 1;
    if (persianOnly.test(ch)) { fa += 3; continue; }
    if (arabicOnly.test(ch)) { ar += 3; continue; }
    if (arabicRange.test(ch)) { ar += 0.1; continue; }
  }
  // Persian function-word bonus, needed for Persian sentences that use few or no
  // Persian-only letters (e.g. "\u0645\u0646 \u0633\u0648\u0627\u0644 \u062f\u0627\u0631\u0645 \u062f\u0631\u0628\u0627\u0631\u0647 \u0634\u0645\u0627").
  // Follow-up: plain Persian sentences built entirely from shared-script
  // letters and none of these markers (e.g. "\u0633\u0644\u0627\u0645 \u0645\u0646 \u062E\u0648\u0628\u0645", "\u062D\u0627\u0644\u0645 \u062E\u0648\u0628\u0647") still scored
  // 'ar' -- \u062E\u0648\u0628 (khoob, "good"/"well") is added below as
  // Persian-exclusive vocabulary (not standard Arabic) to close that gap.
  // Also: JS `\b` is defined via `\w` ([A-Za-z0-9_]) and never matches
  // Perso-Arabic letters, so a literal `\bWORD\b` around a Persian/Arabic
  // word can never assert a boundary there and silently never matches
  // (verified: /\b\u0631\u0627\b/.test('\u0627\u06CC\u0646 \u0631\u0627 \u0645\u0646') === false). The
  // three/four word-only markers below (\u0631\u0627/\u0627\u06CC\u0646/\u0634\u0645\u0627 and
  // \u0641\u064A/\u0639\u0644\u0649/\u0623\u0646\u062A/\u0623\u0646\u0627) now use an explicit Unicode
  // letter/mark/digit boundary instead (`u` flag + \p{L}\p{M}\p{N}) so they
  // work as originally intended. \u0627\u0633\u062A ends its word: Arabic words begin with
  // the same letters (\u0627\u0633\u062A\u0644\u0627\u0645).
  const faWords = (s.match(/(\u0645\u06CC[\u200c ]?|\u0627\u0633\u062A(?![\p{L}\p{M}\p{N}_])|\u062E\u0648\u0627\u0633\u062A|\u0647\u0633\u062A\u0645|\u0647\u0633\u062A\u06CC\u062F|\u062F\u0627\u0631\u0645|\u062F\u0627\u0631\u06CC|\u062F\u0627\u0631\u062F|\u062F\u0627\u0631\u06CC\u0645|\u062F\u0627\u0631\u0646\u062F|\u0686\u06CC\u0633\u062A|\u0686\u0637\u0648\u0631|\u0686\u06AF\u0648\u0646\u0647|\u062F\u0631\u0628\u0627\u0631\u0647|\u062E\u0648\u0628|(?<![\p{L}\p{M}\p{N}_])\u0631\u0627(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}\p{M}\p{N}_])\u0627\u06CC\u0646(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}\p{M}\p{N}_])\u0634\u0645\u0627(?![\p{L}\p{M}\p{N}_]))/gu) || []).length;
  fa += faWords * 3;
  // Arabic function-word bonus — common Arabic-only grammatical markers
  // (relative pronouns, prepositions) that never occur in Persian.
  const arWords = (s.match(/(\u0647\u0630\u0627|\u0647\u0630\u0647|\u0627\u0644\u062A\u064A|\u0627\u0644\u0630\u064A|(?<![\p{L}\p{M}\p{N}_])\u0641\u064A(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}\p{M}\p{N}_])\u0639\u0644\u0649(?![\p{L}\p{M}\p{N}_])|\u0625\u0644\u0649|\u0643\u064A\u0641|\u0645\u0627\u0630\u0627|(?<![\p{L}\p{M}\p{N}_])\u0623\u0646\u062A(?![\p{L}\p{M}\p{N}_])|(?<![\p{L}\p{M}\p{N}_])\u0623\u0646\u0627(?![\p{L}\p{M}\p{N}_]))/gu) || []).length;
  ar += arWords * 3;

  const latin = readLatinLanguage(s);
  const scores: Record<SupportedLanguage, number> = { en: latin.english, fa, tr: latin.turkish, ar, unknown: 0 };
  const share = (x: number, sum: number) => (sum > 0 ? Math.min(1, x / sum) : 0);
  // Mixed if the runner-up has at least 35% of the dominant signal.
  const runnerUp = (x: number, top: number) => x > 0 && x / Math.max(top, 1) >= 0.35;

  const scriptWords = (s.match(/[\u0600-\u06FF\u0750-\u077F\uFB50-\uFDFF\uFE70-\uFEFF\u200c]+/g) || []).length;
  const latinWords = latin.turkish + latin.english + latin.other;
  if (scriptWords > 0 && scriptWords >= latinWords) {
    // Too short to say (one letter).
    if (total < 2) return { ...empty, scores };
    const allowed = (options.allowedLocales || []).map(normalizeLocale);
    const persianOnlyHere = allowed.includes('fa') && !allowed.includes('ar');
    const arabicSign = arWords > 0 || arabicOnly.test(s) || ARABIC_SIGN.test(s);
    const language = fa >= ar || (persianOnlyHere && !arabicSign) ? 'fa' : 'ar';
    const [top, second] = language === 'fa' && fa < ar ? [ar, 0] : [Math.max(fa, ar), Math.min(fa, ar)];
    return {
      language, scores, other: false,
      confidence: share(top, top + second),
      mixed: runnerUp(second, top) || runnerUp(latinWords, scriptWords),
    };
  }
  if (latin.language === 'unknown') return { ...empty, scores };
  const [first, second] = [latin.turkish, latin.english, latin.other, scriptWords].sort((a, b) => b - a);
  const other = latin.language === 'other';
  return {
    language: latin.language === 'other' ? 'unknown' : latin.language,
    confidence: other ? 0 : share(first, latinWords + scriptWords),
    mixed: runnerUp(second, first),
    other,
    scores,
  };
}

function normalizeLocale(loc: string | null | undefined): string {
  const v = (loc || '').toLowerCase().trim();
  if (!v) return '';
  // Accept 'fa', 'fa-IR', 'tr-TR', etc. — keep base tag.
  return v.split(/[-_]/)[0];
}

/**
 * Decide the response language.
 *
 * Rule (visitor language WINS):
 *   1. If detected visitor language is supported → reply in visitor language.
 *   2. A text in another Latin language (German, French) → English.
 *   3. Else the language the visitor's own widget shows (`shownLocale`).
 *   4. Else fall back to widget locale (if real, not 'auto').
 *   5. Else fall back to workspace locale.
 *   6. Else 'en'.
 *
 * If a locale allow-list is configured, the chosen language must be allowed.
 */
export function decideResponseLanguage(args: {
  visitorText: string;
  shownLocale?: string | null;         // what the visitor reads in the widget
  widgetLocale?: string | null;        // workspace.widget_language
  workspaceLocale?: string | null;     // workspace.locale fallback
  allowedLocales?: readonly string[];
}): LanguageDecision {
  const detail = detectInputLanguageDetailed(args.visitorText, { allowedLocales: args.allowedLocales });
  const inputLanguage = detail.language;
  const allowed = (args.allowedLocales || []).map((l) => normalizeLocale(l)).filter(Boolean);
  const isAllowed = (l: string) => !!l && (!allowed.length || allowed.includes(l));
  const widgetRaw = (args.widgetLocale || '').toString();
  const widgetNorm = normalizeLocale(widgetRaw);
  const wsNorm = normalizeLocale(args.workspaceLocale);
  const shownNorm = normalizeLocale(args.shownLocale);

  let response = 'en';
  let source: LanguageDecision['source'] = 'fallback_en';

  const widgetIsAuto = !widgetRaw || widgetRaw.toLowerCase() === 'auto';

  // 1) Visitor language wins.
  if (inputLanguage !== 'unknown' && detail.confidence >= 0.4) {
    response = inputLanguage;
    source = 'visitor_detected';
  } else if (detail.other && isAllowed('en')) {
    source = 'other_language';
  } else if (shownNorm && isAllowed(shownNorm)) {
    response = shownNorm;
    source = 'shown_fallback';
  } else if (!widgetIsAuto && widgetNorm) {
    response = widgetNorm;
    source = 'widget_fallback';
  } else if (wsNorm) {
    response = wsNorm;
    source = 'workspace_fallback';
  }

  // Honour allow-list when configured. If the response language is not
  // allowed (e.g. Arabic on a fa/tr/en platform), prefer the language the
  // visitor reads, then the configured widget/workspace one, before blindly
  // taking the first allowed entry of the list.
  if (allowed.length && !allowed.includes(response)) {
    if (shownNorm && allowed.includes(shownNorm)) {
      response = shownNorm;
      source = 'shown_fallback';
    } else if (widgetNorm && allowed.includes(widgetNorm)) {
      response = widgetNorm;
      source = 'widget_fallback';
    } else if (wsNorm && allowed.includes(wsNorm)) {
      response = wsNorm;
      source = 'workspace_fallback';
    } else if (allowed.includes('en')) {
      response = 'en';
      source = 'fallback_en';
    } else {
      response = allowed[0];
      source = 'fallback_en';
    }
  }


  return {
    inputLanguage,
    widgetLocale: widgetRaw || '',
    responseLanguage: response,
    source,
    detectionConfidence: Number(detail.confidence.toFixed(3)),
    mixedLanguageDetected: detail.mixed,
  };
}

export function languageDisplayName(code: string): string {
  const c = (code || '').toLowerCase();
  if (c.startsWith('fa')) return 'Persian (Farsi)';
  if (c.startsWith('tr')) return 'Turkish';
  if (c.startsWith('ar')) return 'Arabic';
  if (c.startsWith('en')) return 'English';
  return code || 'English';
}
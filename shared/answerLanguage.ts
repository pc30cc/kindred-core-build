/**
 * Which language the AI answers a visitor in while it answers in more than
 * the region's languages (docs/visitor-widget/P2E.md §3), and whether a short
 * model call has to read the message first. Asked only while the feature is
 * effective (aiAnswerLanguages.ts); otherwise the rule of
 * server/services/ai-agent/language.ts alone decides, as before.
 *
 * What the letters prove comes first, then what the model read, then what the
 * words suggest; a message that says nothing ("ok", an order number) goes on
 * in the visitor's earlier language, else in the one they read the widget in.
 *
 * Pure: no I/O.
 */
import { certainLanguage } from './translationLanguage.js';
import { readLatinLanguage } from './latinLanguage.js';
import { resolveVisitorLanguage, visitorLanguage } from './visitorLanguages.js';

/** The languages with hand-written rules (topics, vocabulary, guards) all through the AI runtime. */
export const RULED_LANGUAGES: readonly string[] = ['en', 'fa', 'tr'];

/** What is known of a message beyond its letters. */
export interface TurnUnderstanding {
  /** The language it is written in: a registry id, a stored tag of a language the registry lacks, or null when it does not say. */
  language: string | null;
  /** What it asks, in plain English; null when that is not known. Read by the rules, never shown. */
  english: string | null;
  /** What to search the knowledge base with, by knowledge language. */
  search: Record<string, string>;
  /** The visitor asks for a person; absent when the model did not say. */
  wantsPerson?: boolean;
  /** The language the visitor asks to be answered in. */
  replyIn?: string;
  source: 'not_needed' | 'local' | 'model' | 'failed';
}

export const NOT_UNDERSTOOD: TurnUnderstanding = { language: null, english: null, search: {}, source: 'not_needed' };

/** The part of detectInputLanguageDetailed (language.ts) this rule reads. */
export interface DetectedLanguage {
  language: string;
  confidence: number;
  /** Latin text in none of the ruled languages. */
  other: boolean;
}

export type AnswerLanguageSource = 'pinned' | 'requested' | 'certain' | 'understood' | 'detected' | 'earlier' | 'channel' | 'widget';

const LINK = /(?:https?:\/\/|www\.)\S{1,2000}|\S{1,64}@\S{1,255}/giu;
/** Letters Urdu has and neither Persian nor Arabic: one is enough in a short text. */
const URDU_LETTER = /[ٹڈڑںےہھ]/u;
/** Letters of Pashto and Kurdish. */
const OTHER_ARABIC_SCRIPT = /[ښځڅډړټڼېۍەڕڵۆێ]/u;
const PERSIAN_LETTER = /[پچژگکی]/u;
/** What Persian does not write: ta marbuta, hamza on alef, alef maksura, the article, everyday words. */
const ARABIC_SIGN = /[ةأإى]|(?:^|[^\p{L}\p{M}])(?:[وبف]?ال\p{L}{3,}|هل|هو|هي|كم|نعم|ليس|متى|لماذا|كيف|ماذا|هذا|هذه|اريد|مرحبا|اهلا|شكرا)(?![\p{L}\p{M}])/u;
/** Everyday words of one of the two, for a short text without a letter of its own. */
const RUSSIAN_WORD = /(?:^|[^\p{L}])(?:привет|здравствуйте|спасибо|пожалуйста|сколько|стоит|что|как|где|когда|есть|нужен|нужно|можно)(?!\p{L})/iu;
const UKRAINIAN_WORD = /(?:^|[^\p{L}])(?:дякую|будь ласка|коштує|що|як|де|коли|чи|треба|можна)(?!\p{L})/iu;
/** Everyday characters Simplified Chinese does not have: a text with one is not Simplified. */
const TRADITIONAL = /[們這個說會為後來時對還嗎請謝買賣錢貨單價問題應該實際點選擇開關線網頁電話號碼訂購運費優]/u;

function letters(text: string): string[] {
  return text.replace(LINK, ' ').match(/\p{L}/gu) ?? [];
}

/** A language only its script names, for a text too short or too plain to be certain. */
function scriptLanguage(text: string, reads: string): string | null {
  const all = letters(text);
  if (!all.length) return null;
  const own = (pattern: RegExp) => all.filter((c) => pattern.test(c)).length * 2 > all.length;
  if (own(/\p{Script=Hangul}/u)) return 'ko';
  if (own(/\p{Script=Hebrew}/u)) return 'he';
  if (own(/\p{Script=Devanagari}/u)) return 'hi';
  if (/[\p{Script=Hiragana}\p{Script=Katakana}]/u.test(text)) return 'ja';
  if (own(/\p{Script=Han}/u)) return TRADITIONAL.test(text) ? null : 'zh-Hans';
  if (own(/\p{Script=Cyrillic}/u)) {
    if (/[їєґі]/iu.test(text)) return 'uk';
    if (/[ыэё]/iu.test(text) || RUSSIAN_WORD.test(text)) return 'ru';
    if (UKRAINIAN_WORD.test(text)) return 'uk';
    return reads === 'ru' || reads === 'uk' ? reads : null;
  }
  return null;
}

/** Persian, Arabic or Urdu by a sign of their own; null for a text any of them writes («سلام»). */
function arabicScriptLanguage(text: string): string | null {
  if (OTHER_ARABIC_SCRIPT.test(text)) return null;
  if (URDU_LETTER.test(text)) return 'ur';
  if (ARABIC_SIGN.test(text)) return 'ar';
  return PERSIAN_LETTER.test(text) ? 'fa' : null;
}

/** The language the message itself suggests, without a model; null when it does not. */
export function suggestedLanguage(text: string, detected: DetectedLanguage, reads: string | null | undefined): string | null {
  const script = scriptLanguage(text, resolveVisitorLanguage(reads));
  if (script) return script;
  if (/\p{Script=Arabic}/u.test(text) && (detected.language === 'fa' || detected.language === 'ar')) return arabicScriptLanguage(text);
  return detected.language !== 'unknown' && detected.language !== 'ar' && detected.confidence >= 0.4 ? detected.language : null;
}

export interface AnswerLanguageInput {
  /** What the AI answers in (aiAnswerLanguages). */
  answerLanguages: readonly string[];
  /** The workspace's fixed answer language, when it pins one. */
  pinned?: string | null;
  /** What the visitor asked to be answered in, in this message or an earlier one. */
  requested?: string | null;
  text: string;
  /** detectInputLanguageDetailed with TODAY's languages. */
  detected: DetectedLanguage;
  understood?: Pick<TurnUnderstanding, 'language'> | null;
  /** The language of the visitor's earlier messages, when they said one. */
  earlier?: string | null;
  /** What the channel reported (a messenger's own language). */
  channel?: string | null;
  /** The language the visitor reads the widget in (`metadata.ui_language`). */
  uiLanguage?: string | null;
}

/** null: today's rule decides (decideResponseLanguage). */
export function answerLanguageOf(input: AnswerLanguageInput): { language: string; source: AnswerLanguageSource } | null {
  const { answerLanguages, text, detected } = input;
  const offered = (tag: string | null | undefined): string | null => {
    const id = resolveVisitorLanguage(tag);
    return id && answerLanguages.includes(id) ? id : null;
  };
  if (input.pinned) return { language: input.pinned, source: 'pinned' };
  const requested = offered(input.requested);
  if (requested) return { language: requested, source: 'requested' };

  // What the text says. A language it says and the AI does not answer in is
  // not replaced by the one the page is in: that is today's rule's to decide.
  const said: Array<[string | null | undefined, AnswerLanguageSource]> = [
    [certainLanguage(text), 'certain'],
    [input.understood?.language, 'understood'],
    [suggestedLanguage(text, detected, input.uiLanguage), 'detected'],
  ];
  for (const [tag, source] of said) {
    if (!tag) continue;
    const language = offered(tag);
    return language ? { language, source } : null;
  }

  const earlier = offered(input.earlier);
  if (earlier) return { language: earlier, source: 'earlier' };
  const reads = offered(input.uiLanguage);
  if (detected.other) {
    // Latin text in another language, and nothing could name it: the widget's
    // language when it can be that one; an English page proves nothing here.
    return reads && !RULED_LANGUAGES.includes(reads) && isLatin(reads) ? { language: reads, source: 'widget' } : null;
  }
  const channel = offered(input.channel);
  if (channel) return { language: channel, source: 'channel' };
  return reads ? { language: reads, source: 'widget' } : null;
}

function isLatin(id: string): boolean {
  return /\p{Script=Latin}/u.test(visitorLanguage(id)?.name ?? '');
}

/**
 * Whether a model has to read the message before the rules and the search can:
 * not when it has no words, and not when it is surely in a language the rules
 * know and the knowledge base is written in.
 */
export function understandingNeeded(input: {
  text: string;
  /** detectInputLanguageDetailed with TODAY's languages. */
  detected: DetectedLanguage;
  /** The languages the workspace's knowledge is really written in; none when it has no knowledge. */
  knowledgeLanguages: readonly string[];
}): boolean {
  const { text, detected } = input;
  const all = letters(text);
  const dense = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(text);
  if (all.length < (dense ? 1 : 3)) return false;
  const ruled = surelyRuled(text, detected);
  return !(ruled && (!input.knowledgeLanguages.length || input.knowledgeLanguages.includes(ruled)));
}

/** English, Persian or Turkish without doubt; stricter than today's rule, whose doubts all end in one of the three. */
function surelyRuled(text: string, detected: DetectedLanguage): string | null {
  const certain = certainLanguage(text);
  if (certain) return RULED_LANGUAGES.includes(certain) ? certain : null;
  if (/\p{Script=Arabic}/u.test(text)) return arabicScriptLanguage(text) === 'fa' ? 'fa' : null;
  const read = readLatinLanguage(text);
  if (read.other > 0 || detected.other) return null;
  const words = (text.replace(LINK, ' ').match(/[\p{L}'’]+/gu) ?? []).length;
  if (read.language === 'tr') return read.turkish * 2 >= words ? 'tr' : null;
  if (read.language === 'en') return read.english * 2 >= words ? 'en' : null;
  return null;
}

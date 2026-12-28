/**
 * Instant answers (`GET /api/widget/kb-suggest`, routes/widgetKbSuggest.ts):
 * while a visitor writes a new conversation's first message, the help
 * articles that answer it, at most three, for the t2 tray above the composer.
 *
 * Narrower than the help search on purpose (widgetSearch.ts), because the
 * input is a sentence being typed rather than a query:
 *
 *   - greetings and filler («سلام», «لطفا», "hi", "please", «merhaba») are
 *     not searched (KB_SUGGEST_STOPWORDS), and only the four longest of the
 *     remaining words are, so a long draft costs no more than a short one;
 *     Chinese, Japanese and Korean are read by pairs of characters, as the AI
 *     reads them (denseWords);
 *   - only an article's title and summary are matched, never its text, and
 *     only published articles shown in the widget (`visible_in_widget`),
 *     never one the plan has locked;
 *   - an article needs a word in its title, or two in its summary
 *     (KB_SUGGEST_MIN_SCORE); the conversation's language breaks ties.
 *
 * Each answer carries the words it matched (the renderer marks them,
 * escaped), a snippet of the summary around the first match, and the reading
 * time the article view shows (kbReadingMinutes: runtime-ext.js's formula).
 *
 * In the visitor's language where the workspace published a translation of
 * the article (contentOverlay.ts): found by its words or by the original's,
 * shown as the visitor will read it.
 *
 * Three bounded in-process memos keep the endpoint cheap: the articles a
 * (workspace, words) pair can answer with, for 60 s, kept small (hitsOf: no
 * summaries), each article's reading time per id@updated_at, and a
 * translation's for 60 s. None is invalidated: an edit, and a translation
 * published or taken back, shows within a minute.
 */
import type { ServerConfig } from '../../config.js';
import { lowerCaseText } from '../../lib/lowerCase.js';
import { MemoCache } from '../../lib/memoCache.js';
import { getServiceClient } from '../../supabase.js';
import { stripAngles } from '../../../shared/markupScan.js';
import { tokenize } from '../ai-agent/passages.js';
import { readPublishedTexts } from '../contentTranslation/store.js';
import { kbContentLanguage, translatedArticles, translatedMatches } from './contentOverlay.js';
import { kbFoldedSearch } from './foldedSearch.js';
import { withKbSearchSlot } from './searchSlots.js';
import { resolveKbLock } from './locks.js';
import { publicArticles } from './publicArticles.js';

/** At most this many words of a draft are searched. */
export const KB_SUGGEST_MAX_WORDS = 4;
/** And of a draft without spaces this many: about half of its pairs of characters are parts of two words. */
export const KB_SUGGEST_MAX_PAIRS = 8;
/** Only the start of a draft is read (a pasted paragraph stays cheap). */
export const KB_SUGGEST_MAX_QUERY = 120;
/** At most this many answers; the widget asks for two. */
export const KB_SUGGEST_MAX_LIMIT = 3;
/** A word in the title (2), or two in the summary (1 each). */
export const KB_SUGGEST_MIN_SCORE = 2;
/** Rows read before ranking. */
export const KB_SUGGEST_WINDOW = 24;
/** The snippet's length around the first match. */
export const KB_SUGGEST_SNIPPET = 120;
/** Characters of context kept before the first match. */
const SNIPPET_LEAD = 30;

/**
 * Words a draft is made of that say nothing about its subject. Lower-case;
 * Persian in both spellings people type (with and without the ZWNJ).
 */
export const KB_SUGGEST_STOPWORDS: ReadonlySet<string> = new Set([
  // fa
  'سلام', 'درود', 'ممنون', 'مرسی', 'متشکرم', 'لطفا', 'لطفاً', 'من', 'شما', 'ما', 'این', 'آن', 'که', 'را', 'با', 'از', 'به',
  'در', 'برای', 'تا', 'یا', 'هم', 'چه', 'چی', 'چیه', 'چیست', 'چطور', 'چگونه', 'کی', 'کجا', 'آیا', 'هست', 'است', 'بود',
  'دارم', 'دارید', 'میخواهم', 'می‌خواهم', 'میخوام', 'می‌خوام', 'میخواستم', 'می‌خواستم', 'بپرسم', 'خواهش', 'اگر', 'ولی',
  'اما', 'یک', 'وقت', 'بخیر',
  // en
  'hi', 'hello', 'hey', 'thanks', 'thank', 'please', 'the', 'a', 'an', 'is', 'are', 'was', 'i', 'im', 'my', 'me', 'you',
  'your', 'we', 'it', 'to', 'of', 'for', 'and', 'or', 'in', 'on', 'at', 'how', 'what', 'when', 'where', 'can', 'could',
  'do', 'does', 'did', 'want', 'need', 'with', 'about', 'this', 'that',
  // tr
  'merhaba', 'selam', 'teşekkürler', 'teşekkür', 'lütfen', 'bir', 've', 'ile', 'için', 'mi', 'mı', 'mu', 'mü', 'ben',
  'sen', 'siz', 'biz', 'bu', 'şu', 'ne', 'nasıl', 'nerede', 'var', 'yok', 'istiyorum',
]);

/**
 * Lower case the way the database's ILIKE folds it: JavaScript turns «İ»
 * (Turkish capital dotted I) into «i» plus a combining dot, which no stored
 * title holds and PostgreSQL never produces (it folds «İ» to «i»), so
 * «İade» found nothing and «İstiyorum» was no stopword. Every other letter
 * keeps its length, so positions found in the folded text are the
 * original's.
 */
export function kbSuggestFold(text: string): string {
  return lowerCaseText(text);
}

/** Arabic-keyboard letters, «ۀ», and the digits of every keyboard (shared/asciiDigits.ts), and what they fold to. */
const KB_FOLD_MAP: Readonly<Record<string, string>> = (() => {
  const map: Record<string, string> = { '\u064a': '\u06cc', '\u0649': '\u06cc', '\u0643': '\u06a9', '\u06c0': '\u0647' };
  for (let d = 0; d < 10; d++) {
    for (const zero of [0x0660, 0x06f0, 0x0966, 0xff10]) map[String.fromCharCode(zero + d)] = String(d);
  }
  return map;
})();
/** The joiners (ZWNJ, ZWJ), the tatweel and the Arabic marks (U+064B..U+065F, U+0670): taken out. */
function kbFoldDrops(ch: string): boolean {
  const c = ch.charCodeAt(0);
  return c === 0x200c || c === 0x200d || c === 0x0640 || c === 0x0670 || (c >= 0x064b && c <= 0x065f);
}

/**
 * The help search's fold (V-30): kbSuggestFold's case, plus «ي ى» → «ی»,
 * «ك» → «ک», «ۀ» → «ه», Persian and Arabic-Indic digits → ASCII, and the
 * joiners, the tatweel and the Arabic marks (the hamza above among them)
 * taken out, so «پيگيري», «كد تخفيف», «میخواهم», «خانۀ» / «خانهٔ» and «۲۰۲۶»
 * meet «پیگیری», «کد تخفیف», «می‌خواهم», «خانه» and «2026».
 * EXACTLY what the database's public.kb_search_fold does (migrations 280a,
 * 379b), save the case, which the search lower-cases there, and the
 * Devanagari and full-width digits, which only this one folds: the database
 * is asked for a number in each of them (foldedSearch.ts kbSearchTerms). The
 * search's words are compared with folded columns.
 */
export function kbFold(text: string): string {
  return kbFoldIndexed(text).text;
}

/**
 * kbFold, and for each folded character the index of the original one it
 * came from (`at`), so a match found in the folded text is cut from the
 * original (kbSnippet, kbMatchedWords).
 */
export function kbFoldIndexed(text: string): { text: string; at: number[] } {
  const source = String(text ?? '');
  const lower = kbSuggestFold(source);
  // The case fold keeps every position (kbSuggestFold), unless the text
  // held an «i» with a separate combining dot; the places are then near.
  const aligned = lower.length === source.length;
  let out = '';
  const at: number[] = [];
  for (let i = 0; i < lower.length; i++) {
    const ch = lower[i];
    if (kbFoldDrops(ch)) continue;
    out += KB_FOLD_MAP[ch] ?? ch;
    at.push(aligned ? i : Math.min(i, source.length - 1));
  }
  return { text: out, at };
}

/** Each folded character with the ones that fold to it («ی» with «ي ى», 5 with «۵ ٥»; «İ» lower-cases to «i»). */
const KB_FOLD_SOURCES: ReadonlyMap<string, string> = (() => {
  const sources = new Map([['i', 'i\u0130']]);
  for (const [from, to] of Object.entries(KB_FOLD_MAP)) sources.set(to, (sources.get(to) ?? to) + from);
  return sources;
})();
/** What kbFoldDrops takes out, as it may stand between two letters of a stored text. */
const KB_FOLD_DROPPED = '[\u200c\u200d\u0640\u064b-\u065f\u0670]*';

/**
 * A regular expression (without case, `~*`) that finds in a stored text what
 * kbFold finds in the folded one: for a table kb_search_folded does not read.
 * Null when nothing is left to look for. Punctuation is itself; it holds no
 * quote and no backslash, so it stands between quotes in a PostgREST filter.
 */
export function kbFoldPattern(text: string): string | null {
  const letters = Array.from(kbFold(text).trim());
  if (!letters.length) return null;
  return letters.map((ch) => {
    const sources = KB_FOLD_SOURCES.get(ch);
    if (sources) return `[${sources}]`;
    if (/["\\^\]]/.test(ch)) return '.';
    return /[\p{P}\p{S}]/u.test(ch) ? `[${ch}]` : ch;
  }).join(KB_FOLD_DROPPED);
}

/** A run of Chinese, Japanese or Korean, and what stands between two of them. */
const DENSE_OR_NOT = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+|[^\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+/gu;
const DENSE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]/u;
/** The words such a run is made of: Katakana, Hangul, and Chinese characters with the Hiragana around them. */
const DENSE_PARTS = /[\p{Script=Katakana}ー]{2,}|\p{Script=Hangul}+|[^\p{Script=Hangul}]+?(?=[\p{Script=Katakana}ー]{2}|\p{Script=Hangul}|$)/gu;
/** KB_SUGGEST_STOPWORDS for the languages that write no space around a word, or an ending onto it: cut out, wherever they stand. */
const DENSE_STOPWORDS = new RegExp([
  // Chinese: hello, please, I would like, can, need, is there, how much, how long, when, how to, thanks …
  '你好', '您好', '请问', '請問', '请帮', '帮忙', '我想', '想要', '想问', '可以', '可否', '是否', '能否', '能不能', '不能', '可能', '需要', '有没有', '没有', '沒有', '知道',
  '多少', '多久', '时候', '時候', '一下', '一个', '一個', '以后', '以後', '现在', '怎样', '怎樣', '方法', '办法', '谢谢', '謝謝', '[的了吗嗎呢啊呀嘛么麼什怎哪谁誰这這那我你您们們是很也何或]',
  // Japanese: please, tell me, I would like to know, I think, in the case of.
  'お願い', '教え', '知り', '下さ', '思い', '思っ', '頂け', '頂き', '場合',
  // Korean: hello, thanks, please, how, how much, possible, how to, a question; and the endings of a verb.
  '안녕하세요', '안녕', '감사합니다', '감사', '부탁', '어떻게', '얼마', '가능한', '가능', '방법', '문의',
  '하나요', '하고', '하는', '하려', '해주세요', '해주', '해요', '주세요', '싶어요', '싶어', '싶은', '싶습니다', '있나요', '있어요', '있습니다', '없어요',
  '인가요', '나요', '까요', '어요', '세요', '습니다', '합니다', '입니다',
].join('|'), 'gu');

/**
 * A run of Chinese, Japanese or Korean as words to search: the AI's pairs of
 * characters (passages.ts tokenize), so 如何退货 finds 退货政策.
 *   - A word in Katakana is searched whole (キャンセル): キャンペーン has its first pairs too.
 *   - Hiragana alone is grammar, and beside a Chinese character (送りたい) half of
 *     it: such a pair is `weak`, searched when the draft has nothing better.
 *   - Of a Korean word the first two pairs: what is left of its endings comes last.
 */
function denseWords(run: string): Array<{ word: string; weak: boolean }> {
  return run.split(DENSE_STOPWORDS).flatMap((rest) => rest.match(DENSE_PARTS) ?? []).flatMap((part) => {
    if (/^[\p{Script=Katakana}ー]{2,}$/u.test(part)) return [{ word: part, weak: false }];
    const pairs = tokenize(part, true).filter((pair) => !/^\p{Script=Hiragana}+$/u.test(pair));
    return (/^\p{Script=Hangul}/u.test(part) ? pairs.slice(0, 2) : pairs)
      .map((pair) => ({ word: pair, weak: /\p{Script=Hiragana}/u.test(pair) }));
  });
}

/**
 * The words of a draft to search: every punctuation mark, symbol and
 * control character taken out (a draft is a sentence: «کفش؟», «سلام،» and
 * "shoes," are the words کفش, سلام and shoes; this also covers every
 * character the filter grammar and LIKE give a meaning, as widgetSearch.ts
 * kbSearchWords does, and a NUL, which the database refuses as text),
 * folded (kbFold: the case as the database folds it, the Arabic-keyboard
 * letters, the digits and the joiners), without stopwords and one-letter
 * words, each once; the four longest (a tie goes
 * to the word typed later: the end of a draft is what is being written), in
 * the order they were typed. No word → nothing is searched. Chinese, Japanese
 * and Korean are pairs of characters instead (denseWords), eight at most.
 */
export function kbSuggestWords(query: string, fold = true): string[] {
  const seen = new Map<string, { index: number; weak: boolean }>();
  let index = 0;
  let dense = false;
  String(query || '')
    .slice(0, KB_SUGGEST_MAX_QUERY)
    .replace(/[\p{P}\p{S}\p{Cc}]/gu, ' ')
    .split(/\s+/)
    .flatMap((w) => w.match(DENSE_OR_NOT) ?? [])
    .flatMap((part) => (DENSE.test(part) ? denseWords(part) : [{ word: part, weak: false }]))
    .forEach(({ word: typed, weak }) => {
      // `fold` false (the plain ILIKE before migration 280a): the words as
      // typed, only lower-cased, as they always were.
      const w = fold ? kbFold(typed) : kbSuggestFold(typed);
      if (w.length < 2 || KB_SUGGEST_STOPWORDS.has(kbFold(typed))) return;
      dense ||= DENSE.test(typed);
      seen.set(w, { index: index++, weak }); // the last place a repeated word was typed
    });
  const words = [...seen.entries()];
  const good = words.filter(([, { weak }]) => !weak);
  return (good.length ? good : words)
    .sort((a, b) => b[0].length - a[0].length || b[1].index - a[1].index)
    .slice(0, dense ? KB_SUGGEST_MAX_PAIRS : KB_SUGGEST_MAX_WORDS)
    .sort((a, b) => a[1].index - b[1].index)
    .map(([w]) => w);
}

/** The PostgREST `or=(...)` filter: any word in the title or the summary (never the text). */
export function kbSuggestOrFilter(words: string[]): string {
  return words.flatMap((w) => [`title.ilike.%${w}%`, `excerpt.ilike.%${w}%`]).join(',');
}

/** 'fa-IR' → 'fa'; a language the help center does not have → null. */
export function kbSuggestLocale(locale: unknown): 'fa' | 'en' | 'tr' | null {
  const short = String(locale ?? '').toLowerCase().split('-')[0];
  return short === 'fa' || short === 'en' || short === 'tr' ? short : null;
}

/**
 * Reading time of an article, in minutes: EXACTLY the formula the widget's
 * article view uses (public/widget/runtime-ext.js, `kbArticleMeta`): the
 * content with tags turned into spaces (stripAngles answers what the
 * widget's `<[^>]*>` does), words split on white space, 200 a minute,
 * rounded, at least 1. src/test/widget/kbSuggest.test.ts runs both on one
 * fixture set.
 */
export function kbReadingMinutes(content: unknown): number {
  const words = stripAngles(String(content || ''), ' ').split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

/** Text without tags, white space collapsed. */
function plain(text: unknown): string {
  return stripAngles(String(text ?? ''), ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Up to `max` characters of `text` around the first of `words` it contains:
 * from at most 30 characters before it, cut at word boundaries, with "…"
 * where something was cut. No match: the start of the text. Null for no text.
 */
export function kbSnippet(text: unknown, words: string[], max = KB_SUGGEST_SNIPPET): string | null {
  const body = plain(text);
  if (!body) return null;
  if (body.length <= max) return body;
  // Found folded (kbFold), cut from the text as written.
  const folded = kbFoldIndexed(body);
  const hits = words.map((w) => folded.text.indexOf(kbFold(w))).filter((i) => i >= 0);
  const first = hits.length ? folded.at[Math.min(...hits)] : 0;
  let start = Math.max(0, first - SNIPPET_LEAD);
  if (start > 0) {
    const space = body.indexOf(' ', start);
    // Start after the space that ends the cut word, unless that skips the match.
    start = space >= 0 && space < first ? space + 1 : start;
  }
  let end = Math.min(body.length, start + max);
  if (end < body.length) {
    const space = body.lastIndexOf(' ', end);
    if (space > start) end = space;
  }
  return `${start > 0 ? '…' : ''}${body.slice(start, end).trim()}${end < body.length ? '…' : ''}`;
}

export interface KbSuggestRow {
  id: string;
  title: string | null;
  slug: string | null;
  excerpt: string | null;
  locale: string | null;
  updated_at: string | null;
}

export interface KbSuggestion {
  slug: string;
  title: string;
  snippet: string | null;
  /**
   * The searched words found in the title or summary, as typed (lower-case),
   * each followed by the way it is written there when that differs by more
   * than case («پيگيري» found «پیگیری»): the widget marks every one.
   */
  matches: string[];
  readingMinutes: number | null;
}

/**
 * Each of `words` (kbFold'ed) that `row`'s title or summary contains, with
 * the forms to mark: the word itself, then each way it is written there
 * that differs by more than case (a title's «پیگیری» for «پيگيري», its
 * «می‌خواهم» for «میخواهم»), at most three. Words that overlap there (优惠
 * and 惠券 in 优惠券) are one word: the first is marked as the whole of it.
 */
export function kbMatchForms(row: { title?: string | null; excerpt?: string | null }, words: string[]): Map<string, string[]> {
  const texts = [String(row.title || ''), String(row.excerpt || '')].map((text) => ({ text, folded: kbFoldIndexed(text) }));
  const out = new Map<string, string[]>();
  for (const raw of words) {
    // The help search's words (kbSearchWords) are folded already; any other caller's are folded here.
    const word = kbFold(raw);
    if (!word) continue;
    const forms = [raw];
    let found = false;
    for (const { text, folded } of texts) {
      for (let i = folded.text.indexOf(word); i >= 0 && forms.length < 4; i = folded.text.indexOf(word, i + word.length)) {
        found = true;
        const written = text.slice(folded.at[i], folded.at[i + word.length - 1] + 1);
        if (kbSuggestFold(written) !== kbSuggestFold(raw) && !forms.includes(written)) forms.push(written);
      }
    }
    if (found) out.set(raw, forms);
  }
  for (const { text, folded } of texts) {
    const placesOf = (raw: string, visit: (at: number, length: number) => void) => {
      const word = kbFold(raw);
      for (let i = folded.text.indexOf(word); i >= 0; i = folded.text.indexOf(word, i + 1)) visit(i, word.length);
    };
    const inside = new Set<number>(); // the characters a word goes on with
    for (const raw of out.keys()) {
      let known = 0;
      placesOf(raw, (at, length) => {
        for (let i = Math.max(at + 1, known); i < at + length; i++) inside.add(i);
        known = at + length;
      });
    }
    for (const [raw, forms] of out) {
      placesOf(raw, (at, length) => {
        if (inside.has(at) || !inside.has(at + length)) return;
        let end = at + length;
        while (inside.has(end)) end++;
        const whole = text.slice(folded.at[at], folded.at[end - 1] + 1);
        if (forms.length < 6 && !forms.includes(whole)) forms.unshift(whole);
      });
    }
  }
  return out;
}

/** The words of `words` that `row`'s title or summary contains, and how they are written there (kbMatchForms). */
export function kbMatchedWords(row: { title?: string | null; excerpt?: string | null }, words: string[]): string[] {
  return [...new Set([...kbMatchForms(row, words).values()].flat())];
}

/** A word in the title counts 2, in the summary 1. */
function wordScore(row: { title?: string | null; excerpt?: string | null }, words: string[]): number {
  const title = kbFold(String(row.title || ''));
  const excerpt = kbFold(String(row.excerpt || ''));
  let score = 0;
  for (const w of words) {
    if (title.includes(w)) score += 2;
    if (excerpt.includes(w)) score += 1;
  }
  return score;
}

/** rankKbSuggestRows' order, for any word score. */
function rankByScore<T extends { locale?: string | null }>(rows: T[], scoreOf: (row: T) => number, limit: number, locale: string | null): T[] {
  return rows
    .map((row, index) => {
      const score = scoreOf(row);
      const bonus = locale && kbSuggestLocale(row.locale) === locale ? 0.5 : 0;
      return { row, index, score, rank: score + bonus };
    })
    .filter((r) => r.score >= KB_SUGGEST_MIN_SCORE)
    .sort((a, b) => b.rank - a.rank || a.index - b.index)
    .slice(0, Math.max(0, limit))
    .map((r) => r.row);
}

/**
 * Orders the matched rows: a word in the title counts 2, in the summary 1;
 * rows under KB_SUGGEST_MIN_SCORE are dropped; then 0.5 for an article in
 * the conversation's language, which only ever breaks a tie between equal
 * word scores; then the database's order (most recently updated first).
 */
export function rankKbSuggestRows<T extends { title?: string | null; excerpt?: string | null; locale?: string | null }>(
  rows: T[],
  words: string[],
  limit: number,
  locale: string | null,
  /** What a translated row was written as: the text that holds more of the words counts. */
  original: (row: T) => { title?: string | null; excerpt?: string | null } = (row) => row,
): T[] {
  return rankByScore(rows, (row) => Math.max(wordScore(row, words), wordScore(original(row), words)), limit, locale);
}

// ─── memos ────────────────────────────────────────────────────────────

const ROWS_TTL_MS = 60_000;
/** Answers that found something; past 60 s an entry is only reloaded, so this is ample at the ceiling's 1,800 a minute. */
const ROWS_MAX = 2_000;
/** Answers that found nothing (most drafts), in their own LRU: they never push a real one out. */
const ROWS_NEGATIVE_MAX = 2_000;
const MINUTES_MAX = 20_000;

/**
 * A matched article as the memo keeps it: what an answer shows of it, its
 * word score, and no summary (its snippet and matched words instead).
 */
interface KbSuggestHit {
  id: string;
  slug: string;
  title: string;
  locale: string | null;
  updated_at: string | null;
  score: number;
  /** Its texts are a translation. */
  translated: boolean;
  snippet: string | null;
  /** Each matched word and the forms to mark for it (kbMatchForms). */
  matches: Array<[string, string[]]>;
}

/** Every language an answer can be ranked for (kbSuggestLocale). */
const RANK_LOCALES = [null, 'fa', 'en', 'tr'] as const;

/**
 * What the memo keeps of the rows `words` matched: only those an answer can
 * show, whatever its language and limit (the first KB_SUGGEST_MAX_LIMIT of
 * the ranking for each language: a language only reorders equal word
 * scores), in the database's order, without their summaries. Ranking these
 * gives exactly the answer ranking every row would (rankKbSuggestRows), and
 * an entry is at most a dozen small records instead of KB_SUGGEST_WINDOW
 * rows with summaries of up to 2,000 characters.
 *
 * `written` are the same rows as they were written, where `rows` are in the
 * visitor's language: the text that holds more of the words counts.
 */
function hitsOf(rows: KbSuggestRow[], words: string[], written: KbSuggestRow[]): KbSuggestHit[] {
  const original = new Map(rows.map((row, i) => [row, written[i]]));
  const shown = new Set<KbSuggestRow>();
  for (const locale of RANK_LOCALES) {
    for (const row of rankKbSuggestRows(rows, words, KB_SUGGEST_MAX_LIMIT, locale, (r) => original.get(r)!)) shown.add(row);
  }
  return rows.filter((row) => shown.has(row)).map((row) => ({
    id: row.id,
    slug: String(row.slug),
    title: String(row.title ?? ''),
    locale: row.locale ?? null,
    updated_at: row.updated_at ?? null,
    score: Math.max(wordScore(row, words), wordScore(original.get(row)!, words)),
    translated: original.get(row) !== row,
    snippet: kbSnippet(row.excerpt, words),
    matches: [...kbMatchForms(row, words).entries()],
  }));
}

/** The answerable articles per (workspace, language of the translations, sorted words) (hitsOf). Errors are never stored. */
const rowsCache = new MemoCache<KbSuggestHit[]>({
  name: 'kb-suggest',
  ttlMs: () => ROWS_TTL_MS,
  max: () => ROWS_MAX,
  isNegative: (hits) => hits.length === 0,
  negativeMax: () => ROWS_NEGATIVE_MAX,
  // A row list is cheap to rebuild and an edit should show: no stale serving.
  serveStale: () => false,
});

/** Reading minutes per `${id}@${updated_at}` (insertion order = age). */
const minutesCache = new Map<string, number>();

function rememberMinutes(key: string, minutes: number): void {
  minutesCache.delete(key);
  minutesCache.set(key, minutes);
  while (minutesCache.size > MINUTES_MAX) minutesCache.delete(minutesCache.keys().next().value as string);
}

/** A translation's reading minutes per `${id}|${language}`; null where the article's text is not translated. */
const translatedMinutes = new MemoCache<number | null>({ name: 'kb-suggest-minutes', ttlMs: () => ROWS_TTL_MS, max: () => ROWS_MAX, serveStale: () => false });

async function readRows(config: ServerConfig, workspaceId: string, language: string | null, words: string[], typed: string[]): Promise<KbSuggestHit[]> {
  const lock = await resolveKbLock(config, workspaceId);
  const columns = 'id, title, slug, excerpt, locale, updated_at';
  // Folded on both sides (migration 280a); without it, the plain ILIKE, each
  // word also as the visitor typed it.
  // One of the few searches that run at one time (searchSlots.ts).
  const found = await withKbSearchSlot(workspaceId, async () => {
    const originals = await kbFoldedSearch(config, workspaceId, columns, lock, words, { content: false, widgetOnly: true }, KB_SUGGEST_WINDOW)
      ?? await publicArticles(config, workspaceId, columns, lock)
        .eq('visible_in_widget', true)
        .or(kbSuggestOrFilter([...new Set([...words, ...typed])]))
        .order('updated_at', { ascending: false })
        .limit(KB_SUGGEST_WINDOW);
    const translated = language && !originals.error
      ? await translatedMatches<KbSuggestRow>(config, workspaceId, language, words, { columns, lock, content: false, widgetOnly: true }, KB_SUGGEST_WINDOW)
      : [];
    return { data: originals.data, error: originals.error, translated };
  });
  if (!found) throw new Error('kb-suggest: too many searches at once');
  const { data, error } = found;
  if (error) throw new Error(`kb-suggest read failed: ${error.message}`);
  const inLanguage = new Set(found.translated.map((r) => r.id));
  const written = [...found.translated, ...((data ?? []) as unknown as KbSuggestRow[]).filter((r) => r && !inLanguage.has(r.id))]
    .filter((r) => r.id && r.slug);
  return hitsOf(await translatedArticles(config, workspaceId, language, written), words, written);
}

/** How long an article's translation takes to read, by the article view's formula; null when its text has none. */
function translatedMinutesOf(config: ServerConfig, workspaceId: string, language: string, id: string): Promise<number | null> {
  return translatedMinutes.get(`${id}|${language}`, async () => {
    const [row] = await readPublishedTexts(config, { workspaceId, language, kinds: ['kb_article'], itemIds: [id], fields: ['content'] }).catch(() => []);
    return row ? kbReadingMinutes(row.published_text) : null;
  });
}

async function readingMinutesOf(config: ServerConfig, workspaceId: string, rows: Array<{ id: string; updated_at: string | null }>): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  const missing: Array<{ id: string; updated_at: string | null }> = [];
  for (const row of rows) {
    const hit = minutesCache.get(`${row.id}@${row.updated_at ?? ''}`);
    if (hit !== undefined) out.set(row.id, hit);
    else missing.push(row);
  }
  if (!missing.length) return out;
  const { data, error } = await getServiceClient(config)
    .from('knowledge_base_articles')
    .select('id, content, updated_at')
    .eq('workspace_id', workspaceId)
    .in('id', missing.map((r) => r.id));
  if (error) return out; // reading time is decoration: the answers stand without it
  for (const r of (data ?? []) as Array<{ id: string; content: string | null; updated_at: string | null }>) {
    const minutes = kbReadingMinutes(r.content);
    rememberMinutes(`${r.id}@${r.updated_at ?? ''}`, minutes);
    out.set(r.id, minutes);
  }
  return out;
}

/**
 * The instant answers for `words` (kbSuggestWords) in a workspace; `typed`
 * (kbSuggestWords(q, false)) only serves a database without migration 280a.
 * Throws on a database error (the route answers `[]`).
 */
export async function suggestKbArticles(
  config: ServerConfig,
  workspaceId: string,
  words: string[],
  limit: number,
  locale: string | null,
  typed: string[] = words,
): Promise<KbSuggestion[]> {
  if (!words.length) return [];
  const language = await kbContentLanguage(config, workspaceId, locale);
  const key = `${workspaceId}|${language ?? ''}|${[...words].sort().join(' ')}`;
  const hits = await rowsCache.get(key, () => readRows(config, workspaceId, language, words, typed));
  const ranked = rankByScore(hits, (hit) => hit.score, Math.min(KB_SUGGEST_MAX_LIMIT, Math.max(1, limit)), kbSuggestLocale(locale));
  if (!ranked.length) return [];
  const own = new Map(await Promise.all(ranked.filter((hit) => language && hit.translated)
    .map(async (hit) => [hit.id, await translatedMinutesOf(config, workspaceId, language!, hit.id)] as const)));
  const minutes = await readingMinutesOf(config, workspaceId, ranked.filter((hit) => own.get(hit.id) == null));
  return ranked.map((hit) => ({
    slug: hit.slug,
    title: hit.title,
    snippet: hit.snippet,
    // In this draft's order (the memo is shared by every order of its words).
    matches: [...new Set(words.flatMap((w) => hit.matches.find(([word]) => word === w)?.[1] ?? []))],
    readingMinutes: own.get(hit.id) ?? minutes.get(hit.id) ?? null,
  }));
}

/** Test-only — forget both memos. */
export function __resetKbSuggestCachesForTests(): void {
  rowsCache.clear();
  minutesCache.clear();
  translatedMinutes.clear();
}

/** Test-only — the memos' sizes. */
export function __kbSuggestCacheSizesForTests(): { rows: number; minutes: number } {
  return { rows: rowsCache.sizes()[0] + rowsCache.sizes()[1], minutes: minutesCache.size };
}

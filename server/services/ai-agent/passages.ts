/**
 * AI Agent — which text of a source the model reads.
 *
 * A source (an article, a file, a page) is longer than what one prompt has
 * room for, so the text that is sent must be the part that answers:
 *
 *   - passageScore: how well one text covers the words of the question, by
 *     which the retriever chooses among the chunks of one source;
 *   - articlePassage: the part of an article, read from the article as it is
 *     now (without its HTML), so an edit counts before the index caught up;
 *   - fitPassages: the room of the prompt, shared out in rank order; what
 *     does not fit is cut around the words that match, never blindly at the
 *     beginning.
 *
 * Pure, no IO.
 */
import { lowerCaseText } from '../../lib/lowerCase.js';
import { chunkText } from './knowledgeIndex/chunker.js';

/** Chinese, Japanese and Korean, written without a space between two words (Korean: between a word and its ending). */
const DENSE_RUN = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+/gu;
const DENSE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}ー]+$/u;

/** «送料無料» → 送料, 料無, 無料: any two characters that stand together. */
function charPairs(run: string): string[] {
  const chars = Array.from(run);
  return chars.slice(1).map((c, i) => chars[i] + c);
}

/**
 * The words of a text that count for matching: letters and digits, three or
 * more, lowercased. `pairs`: a run of Chinese, Japanese or Korean is its pairs
 * of characters instead of one word that no other text would have whole.
 */
export function tokenize(text: string, pairs = false): string[] {
  const words = lowerCaseText(text).replace(/[^\p{L}\p{N}\s]/gu, ' ');
  if (!pairs) return words.split(/\s+/).filter((t) => t.length >= 3);
  const dense = (words.match(DENSE_RUN) ?? []).flatMap(charPairs);
  return [...words.replace(DENSE_RUN, ' ').split(/\s+/).filter((t) => t.length >= 3), ...dense];
}

const LETTER = /[\p{L}\p{N}]/u;

/** Whether a lowercased text has the word on its own, not inside a longer one (a pair of characters: anywhere). */
function hasWord(lower: string, word: string, pairs: boolean): boolean {
  if (pairs && DENSE.test(word)) return lower.includes(word);
  for (let at = lower.indexOf(word); at >= 0; at = lower.indexOf(word, at + 1)) {
    if (!LETTER.test(lower.charAt(at - 1)) && !LETTER.test(lower.charAt(at + word.length))) return true;
  }
  return false;
}

/**
 * The share (0..1) of the query's distinct words the text has, however often
 * it repeats them. The text is searched, not cut into words: whole articles
 * are scored on every question.
 */
export function termCoverage(query: string, text: string, pairs = false): number {
  if (!text) return 0;
  const wanted = new Set(tokenize(query, pairs));
  if (wanted.size === 0) return 0;
  const lower = lowerCaseText(text);
  let matched = 0;
  for (const word of wanted) if (hasWord(lower, word, pairs)) matched += 1;
  return matched / wanted.size;
}

/** What is asked: the visitor's own words, and the query built from them (context and synonyms). */
export interface PassageQuery {
  message: string;
  expanded?: string | null;
  /**
   * What to look for in the languages of the knowledge (understand.ts), while
   * the AI answers in more than the region's languages. Each is a query of its
   * own: beside the visitor's words, which are in another language, it would
   * count for half. Unset: as ever.
   */
  glosses?: readonly string[];
  /** Read Chinese, Japanese and Korean by pairs of characters; with `glosses`. */
  pairs?: boolean;
}

/** The most of the visitor's own score and of each gloss's. */
function bestOf(own: number, query: PassageQuery, text: string): number {
  return (query.glosses ?? []).reduce((best, gloss) => Math.max(best, termCoverage(gloss, text, query.pairs)), own);
}

/** 0..1: the visitor's own words weigh twice what the built query adds. */
export function passageScore(query: PassageQuery, text: string): number {
  return bestOf(
    (2 * termCoverage(query.message, text, query.pairs) + termCoverage(query.expanded || query.message, text, query.pairs)) / 3,
    query, text,
  );
}

/**
 * 0..1, by which sources are ranked: the share of the visitor's own words, or
 * of the built query's where that is more. No text has all the synonyms the
 * query was built with, so they add to a score and never lower it.
 */
export function keywordScore(query: PassageQuery, text: string): number {
  return bestOf(
    Math.max(termCoverage(query.message, text, query.pairs), termCoverage(query.expanded || query.message, text, query.pairs)),
    query, text,
  );
}

/**
 * The part of an article to send, taken from the article as it is now. The
 * index cuts title + text the same way (knowledgeIndex/sync.ts), so the chunk
 * that matched (`matched`) is found as it is; after an edit it is the part
 * that shares most of its words. Without one, the part that covers the
 * question best.
 */
export function articlePassage(
  article: { title?: string | null; content?: string | null },
  query: PassageQuery,
  matched?: string | null,
): string {
  const parts = chunkText([article.title, article.content].filter(Boolean).join('\n\n')).map((c) => c.content);
  if (parts.length <= 1) return parts[0] ?? '';
  if (matched && parts.includes(matched)) return matched;
  const score = (part: string) => (matched ? termCoverage(matched, part, query.pairs) : passageScore(query, part));
  let best = parts[0];
  let bestScore = score(best);
  for (const part of parts.slice(1)) {
    const s = score(part);
    if (s > bestScore) { best = part; bestScore = s; }
  }
  return best;
}

const WORD = /[\p{L}\p{N}]+/gu;
/** The words of a text and where each is; with `pairs`, as tokenize() reads them. */
function* wordsAndPairs(text: string, pairs: boolean): Generator<{ word: string; at: number }> {
  for (const m of text.matchAll(WORD)) {
    if (!pairs) {
      yield { word: m[0], at: m.index };
      continue;
    }
    let from = 0;
    for (const run of m[0].matchAll(DENSE_RUN)) {
      if (run.index > from) yield { word: m[0].slice(from, run.index), at: m.index + from };
      let at = m.index + run.index;
      for (const pair of charPairs(run[0])) {
        yield { word: pair, at };
        at += Array.from(pair)[0].length;
      }
      from = run.index + run[0].length;
    }
    if (from < m[0].length) yield { word: m[0].slice(from), at: m.index + from };
  }
}
/** How far a cut moves to end between two words. */
const WORD_EDGE = 60;

/**
 * At most `max` characters of the text: the window with the most of the
 * question's words (its own words first, then those the built query adds; the
 * earliest of equals), or the beginning when it has none of them.
 */
export function cutPassage(text: string, query: PassageQuery, max: number): string {
  if (text.length <= max) return text;
  const own = new Set([query.message, ...(query.glosses ?? [])].flatMap((q) => tokenize(q, query.pairs)));
  const added = new Set(tokenize(query.expanded || '', query.pairs));
  const hits: Array<{ word: string; start: number; end: number; weight: number }> = [];
  for (const m of wordsAndPairs(text, query.pairs === true)) {
    const word = lowerCaseText(m.word);
    const weight = own.has(word) ? 2 : added.has(word) ? 1 : 0;
    if (weight) hits.push({ word, start: m.at, end: m.at + m.word.length, weight });
  }

  const room = max - 2; // the two ellipses
  let from = 0;
  // What the cut must keep when it moves to a word's edge.
  let keepFrom = Infinity;
  let keepTo = 0;
  if (hits.length) {
    // Two pointers over the hits: the window [left, right] is as long as fits.
    const inWindow = new Map<string, number>();
    let left = 0;
    let weight = 0;
    let best = { weight: 0, count: 0, start: 0, end: 0 };
    for (let right = 0; right < hits.length; right += 1) {
      const add = hits[right];
      const seen = inWindow.get(add.word) || 0;
      inWindow.set(add.word, seen + 1);
      if (!seen) weight += add.weight;
      while (left < right && add.end - hits[left].start > room) {
        const drop = hits[left];
        const n = (inWindow.get(drop.word) || 1) - 1;
        inWindow.set(drop.word, n);
        if (!n) weight -= drop.weight;
        left += 1;
      }
      const count = right - left + 1;
      if (weight > best.weight || (weight === best.weight && count > best.count)) {
        best = { weight, count, start: hits[left].start, end: add.end };
      }
    }
    // The matching words in the middle: what they say is around them.
    const slack = Math.max(0, room - (best.end - best.start));
    from = Math.min(Math.max(0, best.start - Math.floor(slack / 2)), text.length - room);
    keepFrom = best.start;
    keepTo = best.end;
  }
  let to = from + room;
  if (from > 0) {
    const gap = text.slice(from, from + WORD_EDGE).search(/\s/);
    if (gap >= 0 && from + gap + 1 <= keepFrom) from += gap + 1;
  }
  if (to < text.length) {
    const gap = text.slice(to - WORD_EDGE, to).search(/\s\S*$/);
    if (gap >= 0 && to - WORD_EDGE + gap >= keepTo) to = to - WORD_EDGE + gap;
  }
  return `${from > 0 ? '…' : ''}${text.slice(from, to)}${to < text.length ? '…' : ''}`;
}

/** What every source has in the prompt, whatever its rank. */
export const SOURCE_ROOM_CHARS = 1200;
/** One whole chunk of the index (chunker.ts TARGET_CHARS). */
export const WHOLE_PASSAGE_CHARS = 4000;

/**
 * The texts of the ranked sources, each cut to its room. Every source has
 * SOURCE_ROOM_CHARS, and one more whole passage's worth is shared out in rank
 * order together with what short sources leave: the first source is sent
 * whole, up to a chunk, and all of them together stay within
 * n × SOURCE_ROOM_CHARS + (WHOLE_PASSAGE_CHARS - SOURCE_ROOM_CHARS), because
 * every character is paid for on every answer.
 */
export function fitPassages(texts: string[], query: PassageQuery): string[] {
  const base = texts.map((t) => Math.min(t.length, SOURCE_ROOM_CHARS));
  let spare = texts.length * SOURCE_ROOM_CHARS + (WHOLE_PASSAGE_CHARS - SOURCE_ROOM_CHARS)
    - base.reduce((sum, n) => sum + n, 0);
  return texts.map((text, i) => {
    const more = Math.min(spare, Math.min(text.length, WHOLE_PASSAGE_CHARS) - base[i]);
    spare -= more;
    return cutPassage(text, query, base[i] + more);
  });
}

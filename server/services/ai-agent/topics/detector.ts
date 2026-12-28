/**
 * AI Agent — deterministic multilingual topic detector (v1).
 *
 * Self-host. Pure JS, no LLM call by default. An optional LLM classifier
 * can be added later behind AI_AGENT_TOPIC_LLM=1 without changing the
 * public surface of detectTopics().
 *
 * Strategy:
 *  - Normalize message (lower, strip diacritics for fa/ar where safe).
 *  - Score each enabled topic via:
 *      keyword hits (words of the message, with their endings in fa/tr)
 *      example phrase contains
 *  - One sign (a keyword, or an example written as it stands) is worth the
 *    default threshold, 0.65: the plainest question about a topic finds it.
 *    Two are worth 0.85, three 1; a threshold above the default asks for more.
 *  - Two topics need two signs (half a keyword's worth each), because more
 *    hangs on them: one that declines, and `human-request`.
 *  - Return topics whose confidence >= topic.confidence_threshold; a topic
 *    that only labels comes after the others.
 */
import { detectInputLanguage } from '../language.js';
import { lowerCaseText } from '../../../lib/lowerCase.js';
import type { TopicAction, TopicRecord, DetectedTopic, DetectionResult } from './types.js';

function normalize(text: string): string {
  return lowerCaseText(text)
    .normalize('NFC')
    .replace(/\u200c/g, ' ') // Persian ZWNJ -> space
    .replace(/[\u064B-\u0652]/g, '') // Arabic diacritics
    .replace(/ي/g, 'ی')
    .replace(/ك/g, 'ک')
    .replace(/\s+/g, ' ')
    .trim();
}

/** One word of plain Latin letters. */
function isLatinToken(s: string): boolean {
  return /^[a-z0-9'’-]+$/i.test(s);
}

/**
 * What a Persian word may carry and still be that word: a plural, a
 * possessive, "is", or the object marker, written onto it ("قیمتهاتون",
 * "مشکلاتم", "خرابه", "قیمتو"). "جنگل" is not "جنگ" with an ending.
 */
const PERSIAN_ENDING = '(?:ها|ات|ا)?(?:یی|ی?(?:مون|تون|شون|مان|تان|شان|م|ت|ش)|ی)?(?:ه|و|رو|را)?';

/**
 * Whether a keyword is in the message as a word of it, not as letters inside
 * another word:
 *   - a plain Latin word stands alone, or goes on with a Turkish ı or ü
 *     ("planı"); a letter of another script begins a new word ("demoمیخوام");
 *   - a Latin phrase, or a word with Turkish letters, begins a word and stays
 *     open, because Turkish builds on its words ("ücretleri");
 *   - a Persian or Arabic word begins a word (an Arabic article may stand
 *     before it) and carries nothing more than an ending; one of two letters
 *     carries none ("بده" is "give", not "بد");
 *   - other scripts, some of which put no space between words, are searched
 *     as text.
 */
function keywordHit(textNorm: string, kwNorm: string): boolean {
  if (!kwNorm) return false;
  const word = kwNorm.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (isLatinToken(kwNorm)) {
    return new RegExp(`(?<![\\p{Script=Latin}\\d])${word}(?=[ıü]|[^\\p{Script=Latin}\\d]|$)`, 'u').test(textNorm);
  }
  if (/^\p{Script=Latin}/u.test(kwNorm)) {
    return new RegExp(`(?<![\\p{Script=Latin}\\d])${word}`, 'u').test(textNorm);
  }
  if (/^\p{Script=Arabic}/u.test(kwNorm)) {
    return new RegExp(`(?<!\\p{L})(?:ال)?${word}${kwNorm.length > 2 ? PERSIAN_ENDING : ''}(?!\\p{L})`, 'u').test(textNorm);
  }
  return textNorm.includes(kwNorm);
}

/** Tokens that carry no topical meaning on their own. */
const GENERIC_TOKENS = new Set([
  'سلام', 'درود', 'خوبی', 'ممنون', 'لطفا', 'یک', 'یه', 'من', 'شما', 'را', 'رو', 'به', 'با', 'از', 'که', 'هست', 'است', 'دارم', 'کمک',
  'merhaba', 'selam', 'lutfen', 'lütfen', 'bir', 'ben', 'siz', 'var', 'yok',
  'hi', 'hello', 'hey', 'please', 'the', 'a', 'an', 'i', 'you', 'is', 'are', 'to', 'of', 'help',
]);

function meaningfulTokens(norm: string): string[] {
  return norm.split(' ').filter((t) => t.length >= 2 && !GENERIC_TOKENS.has(t));
}

/**
 * Example matching (P0-3).
 *
 * Strong signals ONLY:
 *   - normalized equality, or
 *   - the FULL example phrase appearing inside a longer visitor message, or
 *   - substantial meaningful-token overlap (visitor text covers most of the
 *     example AND contributes enough meaningful tokens itself).
 *
 * Explicitly NOT a match: a short visitor message contained somewhere inside
 * a long example ("سلام" inside "سلام، لطفاً من را به اپراتور وصل کنید").
 * That reverse containment was the dangerous false-positive.
 */
export function exampleHit(textNorm: string, exNorm: string): boolean {
  if (!exNorm || exNorm.length < 3 || !textNorm) return false;
  if (textNorm === exNorm) return true;
  // Full example inside a longer visitor message.
  if (textNorm.length >= exNorm.length && textNorm.includes(exNorm)) return true;

  // Partial overlap — bounded and meaning-aware.
  const exTokens = meaningfulTokens(exNorm);
  const textTokens = meaningfulTokens(textNorm);
  if (exTokens.length < 2 || textTokens.length < 2) return false;
  const exSet = new Set(exTokens);
  const shared = textTokens.filter((t) => exSet.has(t));
  const coverage = shared.length / exTokens.length;
  const contribution = shared.length / textTokens.length;
  return shared.length >= 2 && coverage >= 0.6 && contribution >= 0.5;
}

/** The example as it stands: the message itself, or whole words of it. */
function exampleAsWritten(textNorm: string, exNorm: string): boolean {
  if (exNorm.length < 3) return false;
  const bare = (v: string) => v.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
  if (bare(exNorm) && bare(textNorm) === bare(exNorm)) return true;
  // "how do I…" stands for what follows it.
  const word = exNorm.replace(/[\s.…]+$/, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return !!word && new RegExp(`(?<![\\p{L}\\p{N}])${word}(?![\\p{L}\\p{N}])`, 'u').test(textNorm);
}

const DEFAULT_THRESHOLD = 0.65;

/**
 * The topics that say something about the turn beyond their name: all but a
 * label that one plain sign found, which must not decide whether the
 * knowledge is searched or how the answer is graded.
 */
export function topicEvidence<T extends { oneSign?: boolean; action: TopicAction }>(topics: readonly T[]): T[] {
  return topics.filter((t) => !(t.oneSign && t.action === 'label_only'));
}

/** Whether the turn is checked for being off-topic: one word of a topic ("card", "plan") is no proof that it is not. */
export function needsOffTopicCheck(topics: ReadonlyArray<{ oneSign?: boolean }>): boolean {
  return topics.every((t) => t.oneSign);
}

interface Found { order: [number, number, number]; topic: DetectedTopic }

/**
 * A label after what the message is about ("help, what does it cost?"), and
 * one plain sign after two: a topic that declines keeps its place.
 */
const byOrder = (a: Found, b: Found) => b.order[0] - a.order[0] || b.order[1] - a.order[1] || b.order[2] - a.order[2];

/**
 * `allowedLocales`: the languages the workspace answers in, for the message's
 * own (language.ts DetectOptions). `readable`: the message in English, when a
 * model had to read it (understand.ts); a topic counts when either has it,
 * each by the same rules (one that declines needs its two signs in one).
 */
export function detectTopics(
  message: string, topics: TopicRecord[], allowedLocales?: readonly string[], readable?: string | null,
): DetectionResult {
  const language = detectInputLanguage(message, { allowedLocales });
  const found = topicsIn(message, topics);
  if (readable) {
    // The same topic found in both readings is one topic, by the better of them.
    found.push(...topicsIn(readable, topics));
    const best = new Map<string, Found>();
    for (const f of found) {
      const seen = best.get(f.topic.slug);
      if (!seen || byOrder(f, seen) < 0) best.set(f.topic.slug, f);
    }
    found.splice(0, found.length, ...best.values());
  }
  found.sort(byOrder);
  const out = found.map((f) => f.topic);

  const explanation = out.length === 0
    ? 'No topic matched the visitor message above its confidence threshold.'
    : `Matched ${out.length} topic(s) deterministically using keyword + example signals (no LLM).`;

  return { detectedTopics: out, language, explanation };
}

/** The topics of one text, in the owner's order. */
function topicsIn(message: string, topics: TopicRecord[]): Found[] {
  const textNorm = normalize(message);
  const found: Found[] = [];

  for (const t of topics) {
    if (!t.enabled) continue;
    const matchedKeywords: string[] = [];
    const matchedExamples: string[] = [];

    // A keyword listed twice (one spelling in two languages) is one keyword.
    const seen = new Set<string>();
    let kwHits = 0;
    for (const kw of t.keywords || []) {
      const kn = normalize(kw);
      if (seen.has(kn)) continue;
      seen.add(kn);
      if (keywordHit(textNorm, kn)) {
        kwHits += 1;
        matchedKeywords.push(kw);
      }
    }

    let exHits = 0;
    let asWritten = false;
    for (const ex of t.examples || []) {
      const en = normalize(ex);
      const whole = exampleAsWritten(textNorm, en);
      if (whole || exampleHit(textNorm, en)) {
        exHits += 1;
        asWritten ||= whole;
        matchedExamples.push(ex);
      }
    }

    if (kwHits === 0 && exHits === 0) continue;

    const threshold = t.confidence_threshold ?? DEFAULT_THRESHOLD;
    // Two signs: a keyword is half of 0.65, an example 0.35. Two keywords pass
    // any threshold; one example alone does not ("سلام" is not a request for an
    // operator because an example begins with it).
    const strict = Math.min(1, kwHits / 2) * 0.65 + Math.min(1, exHits) * 0.35;
    const bySigns = strict >= threshold || kwHits >= 2;
    const signs = Math.min(2, kwHits) + Math.min(1, exHits);
    const confidence = t.action === 'decline' || t.slug === 'human-request' ? strict
      : signs === 1 && !kwHits && !asWritten ? strict
      : [0.65, 0.85, 1][signs - 1];
    if (!bySigns && confidence < threshold) continue;

    const labels = t.action === 'label_only';
    found.push({
      order: [labels ? 0 : 1, bySigns ? 1 : 0, strict],
      topic: {
        id: t.id,
        name: t.name,
        slug: t.slug,
        confidence: Math.round(confidence * 100) / 100,
        matchedKeywords,
        matchedExamples,
        action: t.action,
        actionJson: t.action_json || {},
        ...(bySigns ? {} : { oneSign: true }),
      },
    });
  }
  return found;
}

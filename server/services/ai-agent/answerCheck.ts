/**
 * The check after an answer while the AI answers in every visitor language
 * (docs/visitor-widget/P2E.md §6): a price, a link, a code or another fact
 * that is in none of the texts the model was given is not sent. The model
 * gets one chance to write it again; what is still wrong then goes, with its
 * sentence; and when too little is left the caller says its safe line.
 *
 * The turn, "Say now", the Playground, the test cases and Operator Assist use
 * this one function. What it reports names kinds and counts, never a value.
 */
import { checkAnswerFacts, withoutFacts, type AnswerFactCheck } from '../../../shared/answerFacts.js';
import { certainLanguage, sameLanguage } from '../../../shared/translationLanguage.js';
import { replyLanguageName } from './prompt.js';

export interface AnswerCheckReport {
  /** How many facts the first answer stated. */
  checked: number;
  /** The kinds of those that are in no source. */
  missing: string[];
  /** Plain numbers in no source: recorded, never a reason to change the answer. */
  unsure?: number;
  regenerated: boolean;
  /** A sentence was taken out, or the whole answer. */
  dropped: boolean;
  /** It promised a person nobody had called. */
  promise?: true;
  /** The answer sent is in another language than it should be. */
  language?: 'other';
}

export interface CheckedText {
  text: string;
  /** What the model says it wrote in (aiControl.ts replyLanguage). */
  replyLanguage?: string;
  /** It says the visitor is on the way to a person, and nobody was given the chat. */
  untruePromise?: boolean;
}

export interface CheckedAnswer {
  /** null: too little is true to send. */
  text: string | null;
  /** The answer sent comes from the second attempt. */
  second: boolean;
  check: AnswerCheckReport;
}

/** Below this an answer is too short to say its language. */
const ANSWER_LETTERS = 40;

function inAnotherLanguage(answer: CheckedText, locale: string): boolean {
  const text = answer.text.replace(/(?:https?:\/\/|www\.)\S+|\S+@\S+/gu, ' ');
  if ((text.match(/\p{L}/gu) ?? []).length < ANSWER_LETTERS) return false;
  const certain = certainLanguage(text);
  if (certain) return !sameLanguage(certain, locale);
  return !!answer.replyLanguage && !sameLanguage(answer.replyLanguage, locale);
}

/** What the second attempt is told. The wrong values are the model's own. */
function correctionFor(answer: string, facts: AnswerFactCheck, locale: string, untruePromise: boolean): string {
  const language = replyLanguageName(locale);
  const wrong = [...new Set(facts.missing.map((f) => f.text))].slice(0, 12);
  return [
    'TURN DIRECTIVE: your previous reply to this message was NOT sent. Write it again, complete, as the first and only reply the visitor sees; never mention this correction.',
    wrong.length
      ? `- These values in it are in none of the sources, tool results or messages above: ${wrong.map((v) => JSON.stringify(v)).join(', ')}. Use the exact value from above where there is one; otherwise leave it out and say that you cannot confirm it. Never replace it with another guess.`
      : '',
    untruePromise ? '- It says that the visitor is being connected or passed on to a person. That did not happen: nobody was told. Do not say or imply it; you may say that they can ask for a person.' : '',
    `- Write every sentence in ${language}.`,
    `Your previous reply (not a source): ${JSON.stringify(answer.slice(0, 3000))}`,
  ].filter(Boolean).join('\n');
}

export async function checkedAnswer(input: CheckedText & {
  /** The language the answer has to be in. */
  locale: string;
  /** Every text the model was given to state facts from, as it was sent. */
  sources: readonly string[];
  question: string;
  /** False: this turn already generated twice. */
  mayRegenerate: boolean;
  /** One more attempt with the correction at the end of its prompt; null or empty when it failed. */
  regenerate: (correction: string) => Promise<CheckedText | null>;
}): Promise<CheckedAnswer> {
  const { locale, sources, question } = input;
  const read = (answer: CheckedText) => ({
    answer,
    facts: checkAnswerFacts(answer.text, { sources, question, language: locale }),
    other: inAnotherLanguage(answer, locale),
  });
  const first = read({ text: input.text, replyLanguage: input.replyLanguage, untruePromise: input.untruePromise });
  const report: AnswerCheckReport = {
    checked: first.facts.checked,
    missing: [...new Set(first.facts.missing.map((f) => f.kind))],
    ...(first.facts.unsure.length ? { unsure: first.facts.unsure.length } : {}),
    regenerated: false,
    dropped: false,
    ...(first.answer.untruePromise ? { promise: true as const } : {}),
  };
  const done = (text: string | null, from: typeof first | null, dropped: boolean): CheckedAnswer => ({
    text,
    second: from !== null && from !== first,
    check: { ...report, dropped, ...(from?.other ? { language: 'other' as const } : {}) },
  });
  if (!first.answer.text.trim() || (!first.facts.missing.length && !first.other && !first.answer.untruePromise)) return done(first.answer.text, first, false);

  let second: typeof first | null = null;
  if (input.mayRegenerate) {
    const again = await input.regenerate(correctionFor(first.answer.text, first.facts, locale, first.answer.untruePromise === true)).catch(() => null);
    if (again?.text.trim()) {
      second = read(again);
      report.regenerated = true;
    }
  }
  const cut = (from: typeof first): string | null => withoutFacts(from.answer.text, from.facts.missing, locale);
  // A true answer first, then a true part of one; in the visitor's language before another.
  // One that promises a person where no sentence of it could be found is not sent at all.
  const attempts = (second ? [second, first] : [first]).filter((a) => !a.answer.untruePromise);
  for (const languageMatters of [true, false]) {
    for (const attempt of attempts) {
      if (languageMatters && attempt.other) continue;
      const text = cut(attempt);
      if (text) return done(text, attempt, attempt.facts.missing.length > 0);
    }
  }
  return done(null, null, true);
}

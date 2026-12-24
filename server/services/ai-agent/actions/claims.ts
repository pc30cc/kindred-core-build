/**
 * AI Agent — what a reply says was done, and may only say when it was.
 *
 * Two kinds. A completed action («با برچسب فوری علامت زدم», "I've added…") is
 * untrue beside an action the server did not take; without one it may well be
 * a fact of the turn («سفارش شما ثبت شد»), so the pipeline asks for it only
 * then. A visitor on the way to a person ("I'm connecting you now", «موضوع را
 * به همکاران ارجاع کردم») is untrue whenever no handoff was made, whatever the
 * reply proposed: nobody was told, and the visitor waits.
 */
import { folded, isOffer, promisesPerson } from './personPromise.js';

const DONE = [
  /\bi(?:['’]ve| have) (?:marked|tagged|escalated|flagged|created|assigned|added)/i,
  /(?:marked|escalated) (?:this|it) as (?:urgent|high)/i,
  /connecting you (?:now|to)/i,
  // What the assistant says it did itself («ارجاع دادم»), not a fact it repeats («سفارش شما ثبت شد»).
  /(?:علامت|برچسب|ثبت|ارجاع|منتقل|وصل) ?(?:تان|تون)? (?:زدم|کردم|دادم|می ?(?:زنم|کنم|دهم|دم))/,
];

const sentencesOf = (text: string) => text.split(/(?<=[.!?؟])(?=\s)|(?<=\n)/);

function saysDone(sentence: string): boolean {
  const s = folded(sentence);
  return promisesPerson(s) || (!isOffer(s) && DONE.some((re) => re.test(s)));
}

export function containsCompletionClaim(text: string): boolean {
  return sentencesOf(String(text || '')).some(saysDone);
}

/** Line by line, so a list keeps its lines; only the untrue sentence goes. */
function withoutSentences(text: string, untrue: (sentence: string) => boolean, fallback: string): string {
  if (!sentencesOf(text).some(untrue)) return text;
  const lines = text.split('\n').map((line) => {
    const sentences = sentencesOf(line);
    if (!sentences.some(untrue)) return line;
    const kept = sentences.filter((s) => !untrue(s)).join('').trim();
    // «1.» or «- » alone is what was left of a list line.
    return /\p{L}/u.test(kept) ? kept : null;
  });
  return lines.filter((line) => line !== null).join('\n').trim() || fallback;
}

/**
 * The reply without what is not so. `fallback` stands in for a reply that said
 * nothing else; never the reply itself.
 */
export function stripUnverifiedClaims(
  text: string,
  fallback: string,
  turn: {
    /** An action was proposed and none was taken. */
    actionNotDone: boolean;
    /** This turn handed the chat over, or it waits for the team already. */
    handedOver: boolean;
  } = { actionNotDone: true, handedOver: false },
): string {
  return withoutSentences(
    String(text || ''),
    (s) => (promisesPerson(folded(s)) ? !turn.handedOver : turn.actionNotDone && saysDone(s)),
    fallback,
  );
}

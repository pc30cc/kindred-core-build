/**
 * A text longer than one message of its provider, as several messages.
 *
 * Replies are written without a length limit in mind (the composer takes
 * 50,000 characters, the AI writes what the answer needs), and a provider
 * takes a fraction of that per message. The parts together hold the whole
 * text: only the spaces and line breaks at a cut go.
 *
 * The limits are the provider's (`textLimit` in
 * `shared/channels/botProviders.ts`). The cut is the same on every run for the
 * same text, so a retry can go on with the first part that has not gone out.
 */
import type { BotTextLimit } from '../../shared/channels/botProviders.js';

/** Where a text may be cut, best first; each expression ends at the cut. */
const BORDERS: readonly RegExp[] = [
  /\n[^\S\n]*\n/g, // a paragraph
  /\n/g, // a line
  // a sentence (not a list's "1."); a row of marks is read once, from its start
  /(?:(?<![.!?؟؛。…\p{Nd}])|(?<=\p{Nd}[.!?؟؛。…]))[.!?؟؛。…]+[)\]"'»”’]*(?=\s)/gu,
  /\s/g, // a word
];

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

/** How many characters of `text` one message holds, whole code points only. */
function capacity(text: string, limit: BotTextLimit, size: number): number {
  if (limit.unit === 'chars') {
    if (text.length <= size) return text.length;
    // Not between the two halves of a character outside the basic plane.
    return /[\uD800-\uDBFF]/.test(text[size - 1]) ? size - 1 : size;
  }
  let bytes = 0;
  let end = 0;
  for (const char of text) {
    bytes += Buffer.byteLength(char, 'utf8');
    if (bytes > size) return end;
    end += char.length;
  }
  return end;
}

/** The best place to end a message that holds `max` characters of `text`. */
function cutAt(text: string, max: number): number {
  // One more character, so a border right behind a full message counts.
  const window = text.slice(0, max + 1);
  for (const border of BORDERS) {
    let cut = 0;
    for (const match of window.matchAll(border)) cut = Math.min(match.index + match[0].length, max);
    // A better border far back would leave a message mostly empty. The last
    // kind, a word, is taken wherever it is.
    if (cut > 0 && (cut >= max / 2 || border === BORDERS[BORDERS.length - 1])) return cut;
  }
  // One long word: between two characters as people see them (an emoji family,
  // a letter with its marks), or, when one alone is too long, inside it.
  const inside = graphemes.segment(text.slice(0, max + 64)).containing(max);
  return inside && inside.index > 0 ? inside.index : Math.max(max, 1);
}

function split(text: string, limit: BotTextLimit, size: number): string[] {
  const parts: string[] = [];
  let rest = text;
  for (;;) {
    const max = capacity(rest, limit, size);
    if (max >= rest.length) break;
    const cut = cutAt(rest, max);
    const part = rest.slice(0, cut).trimEnd();
    if (part) parts.push(part);
    rest = rest.slice(cut).trimStart();
  }
  if (rest) parts.push(rest);
  return parts;
}

/** The messages a reply goes out in. A text that fits is left as written. */
export function splitOutboundText(text: string, limit: BotTextLimit): string[] {
  return split(text, limit, limit.size);
}

/**
 * The messages a bot screen goes out in. Its buttons go with the last one,
 * which is therefore no longer than a message with buttons may be.
 */
export function splitScreenText(text: string, limit: BotTextLimit, hasButtons: boolean): string[] {
  const parts = splitOutboundText(text, limit);
  const last = parts[parts.length - 1];
  const size = limit.sizeWithButtons ?? limit.size;
  if (!hasButtons || last === undefined || capacity(last, limit, size) >= last.length) return parts;
  const tail = split(last, limit, size).pop()!;
  return [...parts.slice(0, -1), last.slice(0, last.length - tail.length).trimEnd(), tail];
}

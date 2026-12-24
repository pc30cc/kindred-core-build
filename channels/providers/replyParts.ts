/**
 * A reply that is longer than one message of its provider: cut into parts,
 * and sent as one.
 */

import { TelegramApiError } from './apiError.js';

/**
 * Cuts a text into messages the provider takes, in order: between paragraphs
 * where it can, else between lines, else between words, and inside a word only
 * when there is nothing else. `sizeOf` counts one character the way the limit
 * is counted. The last part is always the end of the text as it stands.
 */
export function splitText(text: string, limit: number, sizeOf: (character: string) => number): string[] {
  const parts: string[] = [];
  let rest = text.trim();
  while (rest) {
    let end = 0;
    let size = 0;
    for (const character of rest) {
      size += sizeOf(character);
      if (size > limit) break;
      end += character.length;
    }
    if (end < rest.length) end = lastBoundary(rest, end);
    parts.push(rest.slice(0, end).trimEnd());
    rest = rest.slice(end).trimStart();
  }
  return parts;
}

/** The best place to cut at or before `end` that leaves the part at least half full. */
function lastBoundary(text: string, end: number): number {
  for (const boundary of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(boundary, end);
    if (at >= end / 2) return at;
  }
  return end;
}

/** Pauses before one message of a reply is tried again, and the longest one a provider may ask for. */
const RETRY_AFTER_MS = [1_000, 3_000];
const LONGEST_PAUSE_MS = 20_000;

/**
 * Sends the messages of one reply, one after the other. A retried job starts
 * with the first of them again, so once one is out the others are tried again
 * here, and one that will not go fails for good: nobody reads the same part
 * twice.
 */
export async function sendInOrder<T>(sends: ReadonlyArray<() => Promise<T>>): Promise<T[]> {
  const sent: T[] = [];
  for (const send of sends) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        sent.push(await send());
        break;
      } catch (err) {
        if (!sent.length || !(err instanceof TelegramApiError)) throw err;
        if (!err.retryable || attempt >= RETRY_AFTER_MS.length) {
          const which = `message ${sent.length + 1} of ${sends.length}`;
          throw new TelegramApiError(`${which}: ${err.message}`, err.httpStatus, err.errorCode, null, false, err.reason);
        }
        const asked = Math.min((err.retryAfterSeconds ?? 0) * 1_000, LONGEST_PAUSE_MS);
        await new Promise((resolve) => setTimeout(resolve, Math.max(asked, RETRY_AFTER_MS[attempt])));
      }
    }
  }
  return sent;
}

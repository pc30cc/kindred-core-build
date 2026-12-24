/**
 * A reply that is longer than one message of its provider: cut into parts,
 * and sent as one.
 */

import { LostAnswerError, TelegramApiError } from './apiError.js';

/** One message of a text, and what of the text is still to come after it. */
export type TextPart = { text: string; left: string };

/**
 * Cuts a text into messages the provider takes, in order: between paragraphs
 * where it can, else between lines, else between words, and inside a word only
 * when there is nothing else. `sizeOf` counts one character the way the limit
 * is counted. Cutting what is `left` after a part gives the parts after it.
 */
export function splitText(text: string, limit: number, sizeOf: (character: string) => number): TextPart[] {
  const parts: TextPart[] = [];
  let left = text.trim();
  while (left) {
    let end = 0;
    let size = 0;
    for (const character of left) {
      size += sizeOf(character);
      if (size > limit) break;
      end += character.length;
    }
    if (end < left.length) end = lastBoundary(left, end);
    const part = left.slice(0, end).trimEnd();
    left = left.slice(end).trimStart();
    parts.push({ text: part, left });
  }
  return parts;
}

/** The best place to cut at or before `end`: one that leaves the part at least half full, if there is any. */
function lastBoundary(text: string, end: number): number {
  for (const boundary of ['\n\n', '\n', ' ']) {
    const at = text.lastIndexOf(boundary, end);
    if (at >= end / 2) return at;
  }
  // The word that does not fit is a long one, a link most likely, which opens nothing in two halves.
  const wordsEnd = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf(' ', end));
  if (wordsEnd > 0) return wordsEnd;
  // Not inside an emoji, or between a letter and its marks.
  return new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(text).containing(end)?.index || end;
}

type SentMessage = { message_id: number | string };

/** One message of a reply: how it is sent, and the text that is still to come after it. */
export type ReplyMessage<T extends SentMessage = SentMessage> = { send: () => Promise<T>; left: string };

/**
 * Told when a message is out and more of the text is to come, before that is
 * sent. Whoever keeps `left` goes on from there after a failure or a restart,
 * and nobody reads the same part twice.
 */
export type OnPart = (left: string, sent: SentMessage) => Promise<void>;

/** Pauses before the next message of a reply is tried again. */
const PAUSES_MS = [1_000, 3_000];

/**
 * Sends the messages of one reply, one after the other. A trouble of a few
 * seconds in the middle is waited out here, so that nothing else reaches the
 * customer in between; a longer one is the caller's, who knows from `onPart`
 * where to go on.
 */
export async function sendInOrder<T extends SentMessage>(messages: ReadonlyArray<ReplyMessage<T>>, onPart?: OnPart): Promise<T[]> {
  const sent: T[] = [];
  for (const { send, left } of messages) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        sent.push(await sendOnce(send));
        break;
      } catch (err) {
        const pause = sent.length ? pauseAfter(err, attempt) : null;
        if (pause === null) throw err;
        await new Promise((resolve) => setTimeout(resolve, pause));
      }
    }
    if (left) await onPart?.(left, sent[sent.length - 1]);
  }
  return sent;
}

async function sendOnce<T extends SentMessage>(send: () => Promise<T>): Promise<T> {
  try {
    return await send();
  } catch (err) {
    // It is out; only its id was lost with the rest of the answer.
    if (err instanceof LostAnswerError) return { message_id: 0 } as T;
    throw err;
  }
}

function pauseAfter(err: unknown, attempt: number): number | null {
  if (!(err instanceof TelegramApiError) || !err.retryable || attempt >= PAUSES_MS.length) return null;
  const asked = (err.retryAfterSeconds ?? 0) * 1_000;
  const longest = PAUSES_MS[PAUSES_MS.length - 1];
  return asked > longest ? null : Math.max(asked, PAUSES_MS[attempt]);
}

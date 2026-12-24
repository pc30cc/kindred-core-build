/**
 * WHEN TO LOOK AT X AGAIN, AND WHAT TO SAY WHEN A LOOK FAILED.
 *
 * X answers 15 requests in 15 minutes per account. A look that failed is said
 * to Core in a code the panel explains (shared/plugins/errorCodes.ts), and the
 * next one waits: as long as X asks for, ten minutes where only the owner can
 * put it right, and longer from one failure to the next where it should pass
 * by itself.
 */
import { TelegramApiError } from '../../channels/providers/telegram/client.js';

/** The longest wait there is: Core's `/x/reschedule-poll` takes no longer one. */
const LONGEST_MS = 10 * 60_000;
/** How long one message Core cannot take holds back the mark behind which everything is read. */
export const HOLD_BACK_MS = 60 * 60_000;
/** How long one look may hand messages over, while every other job waits behind it. The next look goes on. */
export const HAND_OVER_MS = 45_000;

/** After a good look: as many intervals as it took requests, which keeps any rush within X's limit. */
export function nextLookAfter(pages: number, intervalMs: number): number {
  return Math.min(pages * intervalMs, LONGEST_MS);
}

export type XPollTrouble = { errorCode: string; delayMs: number };

export function xPollTrouble(err: unknown, failures: number, intervalMs: number): XPollTrouble {
  const refusal = err instanceof TelegramApiError ? err : null;
  const wait = (ms: number) => Math.min(Math.max(ms, intervalMs), LONGEST_MS);
  if (refusal?.reason === 'x_access_withdrawn' || refusal?.reason === 'x_credits_exhausted') {
    return { errorCode: refusal.reason, delayMs: LONGEST_MS };
  }
  switch (refusal?.httpStatus) {
    case 401:
    case 402:
    case 403:
      return { errorCode: `x_poll_${refusal.httpStatus}`, delayMs: LONGEST_MS };
    case 429:
      return { errorCode: 'x_poll_429', delayMs: refusal.retryAfterSeconds ? wait(refusal.retryAfterSeconds * 1000) : LONGEST_MS };
    default:
      return { errorCode: 'x_poll_failed', delayMs: wait(intervalMs * 2 ** (failures - 1)) };
  }
}

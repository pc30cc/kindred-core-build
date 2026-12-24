/**
 * WHEN TO LOOK AT X AGAIN, AND WHAT TO SAY WHEN A LOOK FAILED.
 *
 * X answers 15 looks in 15 minutes per account. A look that failed is said to
 * Core in a code the panel explains (shared/plugins/errorCodes.ts), and the
 * next one waits: as long as X asks for, a quarter of an hour where only the
 * owner can put it right, and longer from one failure to the next where it
 * should pass by itself.
 */
import { TelegramApiError } from '../../channels/providers/telegram/client.js';

const SLOW_MS = 15 * 60_000;
const LONGEST_MS = 60 * 60_000;
/** How long one message Core cannot take holds back the mark behind which everything is read. */
export const HOLD_BACK_MS = 60 * 60_000;

export type XPollTrouble = { errorCode: string; delayMs: number };

export function xPollTrouble(err: unknown, failures: number, intervalMs: number): XPollTrouble {
  const refusal = err instanceof TelegramApiError ? err : null;
  const wait = (ms: number) => Math.min(Math.max(ms, intervalMs), LONGEST_MS);
  if (refusal?.reason === 'x_access_withdrawn' || refusal?.reason === 'x_credits_exhausted') {
    return { errorCode: refusal.reason, delayMs: wait(SLOW_MS) };
  }
  switch (refusal?.httpStatus) {
    case 401:
    case 402:
    case 403:
      return { errorCode: `x_poll_${refusal.httpStatus}`, delayMs: wait(SLOW_MS) };
    case 429:
      return { errorCode: 'x_poll_429', delayMs: wait(refusal.retryAfterSeconds ? refusal.retryAfterSeconds * 1000 : SLOW_MS) };
    default:
      return { errorCode: 'x_poll_failed', delayMs: Math.max(intervalMs, Math.min(intervalMs * 2 ** (failures - 1), SLOW_MS)) };
  }
}

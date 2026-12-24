/**
 * EXPIRED ROWS — once a day (leased, one backend at a time) the database's
 * own cleanup functions delete what can no longer be used:
 *
 *   sessions, reset and verify tokens     a day after they expire
 *   the widget's verification rows        a day after; continuity tokens 7 days
 *   verification codes, with their proofs, attempts and deliveries (411c)
 *                                         7 days after
 *   replay rows of verification and invitation requests
 *                                         when their window has passed
 *
 * What counts as expired is each function's own rule. A function that fails
 * is logged and the others still run; the next day tries again.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { errorMessage } from '../lib/errorMessage.js';
import { acquireTickerLease, releaseTickerLease } from './observability/tickerLease.js';

const LEASE_NAME = 'expired_rows_cleanup';
const TICK_MS = 24 * 60 * 60_000;
const FIRST_RUN_MS = 10 * 60_000;
const BATCH = 1000;
/** Per function and day; a longer backlog goes on the next day. */
const MAX_BATCHES = 50;

const SWEEPS = ['cleanup_expired_auth_tokens', 'cleanup_expired_widget_identity'] as const;
const BATCHED = ['gv_purge_expired_challenges', 'gv_purge_expired_idempotency', 'wi_purge_expired_idempotency'] as const;

let timers: Array<ReturnType<typeof setTimeout>> = [];

/** One pass (exported for its tests; the timer calls it). Never throws. */
export async function runExpiredRowsCleanupOnce(config: ServerConfig): Promise<{ deleted: Record<string, number>; failed: string[] } | null> {
  try {
    if (!(await acquireTickerLease(config, LEASE_NAME))) return null;
  } catch {
    return null;
  }
  const deleted: Record<string, number> = {};
  const failed: string[] = [];
  const call = async (fn: string, args?: Record<string, unknown>): Promise<number | null> => {
    try {
      const { data, error } = await getServiceClient(config).rpc(fn, args);
      if (error) throw new Error(error.message);
      return Number(data ?? 0);
    } catch (err) {
      failed.push(fn);
      console.error(`[expired rows] ${fn} failed:`, errorMessage(err));
      return null;
    }
  };
  try {
    for (const fn of SWEEPS) await call(fn);
    for (const fn of BATCHED) {
      for (let i = 0; i < MAX_BATCHES; i += 1) {
        const n = await call(fn, { _limit: BATCH });
        if (n) deleted[fn] = (deleted[fn] ?? 0) + n;
        if (n === null || n < BATCH) break;
      }
    }
  } finally {
    await releaseTickerLease(config, LEASE_NAME);
  }
  return { deleted, failed };
}

export function startExpiredRowsCleanup(config: ServerConfig): void {
  if (timers.length) return;
  timers = [
    setTimeout(() => void runExpiredRowsCleanupOnce(config), FIRST_RUN_MS),
    setInterval(() => void runExpiredRowsCleanupOnce(config), TICK_MS),
  ];
  for (const t of timers) t.unref?.();
}

export function stopExpiredRowsCleanup(): void {
  timers.forEach((t) => clearTimeout(t));
  timers = [];
}

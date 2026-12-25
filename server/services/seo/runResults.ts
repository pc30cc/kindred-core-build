/**
 * SEO — storing what a paid run (backlink scan, keyword lookup, Site Explorer
 * lookup) got back from its vendor. The data client reports a refused write on
 * `error` and does not throw, so every write here is checked, and a run is
 * `completed` only once its rows are in the database.
 *
 * The answer is paid for, so it is not given up lightly: a row the database
 * refuses for what it says is left out and the rest is kept, and a write that
 * failed for a passing reason is made again before the run is.
 */
import { setTimeout as sleep } from 'node:timers/promises';
import type { getServiceClient } from '../../supabase.js';
import { isRefusedForItsValues } from '../../lib/refusedValues.js';
import { storable } from './storable.js';

type ServiceClient = ReturnType<typeof getServiceClient>;
type DbError = { code?: string; message?: string };

const INSERT_CHUNK = 500;
/** The waits before a write that failed for a passing reason is made again. */
const WRITE_AGAIN_AFTER_MS = [2_000, 10_000, 30_000];

/** The result came, but could not be stored. */
export class RunResultsNotSavedError extends Error {
  /**
   * False when the database refused the values themselves: the same answer
   * would be refused again, and another try pays the vendor for it again.
   */
  readonly retryable: boolean;
  constructor(retryable: boolean) {
    super('results_not_saved');
    this.name = 'RunResultsNotSavedError';
    this.retryable = retryable;
  }
}

function notSaved(table: string, error: DbError): RunResultsNotSavedError {
  console.error(`[seo] ${table} was not saved: ${error.code || 'no code'} ${error.message || ''}`);
  return new RunResultsNotSavedError(!isRefusedForItsValues(error) && !/^23/.test(error.code || ''));
}

/** A write that may be made twice, made again while what stopped it may pass. */
async function untilSaved<T>(write: () => Promise<T>): Promise<T> {
  for (const wait of WRITE_AGAIN_AFTER_MS) {
    try {
      return await write();
    } catch (err) {
      if (!(err instanceof RunResultsNotSavedError) || !err.retryable) throw err;
    }
    await sleep(wait);
  }
  return write();
}

/** One row per value of `uniqueBy` (the table's unique key inside a run), the vendor's first. */
function firstOfEach<T extends Record<string, unknown>>(rows: T[], uniqueBy: ReadonlyArray<keyof T & string>): T[] {
  const byKey = new Map<string, T>();
  for (const row of rows) {
    const key = JSON.stringify(uniqueBy.map((column) => row[column] ?? null));
    if (!byKey.has(key)) byKey.set(key, row);
  }
  return Array.from(byKey.values());
}

/**
 * Inserts the rows and returns the ones stored. A refused statement says
 * nothing about which row it was (an address too long for the index, a number
 * out of range), so its rows are tried again in halves until it is alone.
 */
async function insertStorable<T>(sb: ServiceClient, table: string, rows: T[]): Promise<T[]> {
  const { error } = await sb.from(table).insert(rows);
  if (!error) return rows;
  if (!isRefusedForItsValues(error)) throw notSaved(table, error);
  if (rows.length === 1) {
    console.warn(`[seo] ${table}: a row was left out (${error.code})`);
    return [];
  }
  const half = Math.ceil(rows.length / 2);
  return [
    ...await insertStorable(sb, table, rows.slice(0, half)),
    ...await insertStorable(sb, table, rows.slice(half)),
  ];
}

/**
 * Makes `rows` the run's stored rows and returns the ones stored. A vendor may
 * name one thing twice (a page linking to an address from its header and its
 * footer), which is one row here. Rows an earlier try of the same run left are
 * replaced. When a write fails, or not one row can be stored, none of the
 * run's rows stay.
 */
export async function replaceRunRows<T extends Record<string, unknown>>(
  sb: ServiceClient,
  args: { table: string; runColumn: 'scan_id' | 'run_id'; runId: string; rows: T[]; uniqueBy: ReadonlyArray<keyof T & string> },
): Promise<T[]> {
  const { table, runColumn, runId } = args;
  const rows = firstOfEach(storable(args.rows), args.uniqueBy);
  return untilSaved(async () => {
    const { error: clearError } = await sb.from(table).delete().eq(runColumn, runId);
    if (clearError) throw notSaved(table, clearError);
    const stored: T[] = [];
    try {
      for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
        stored.push(...await insertStorable(sb, table, rows.slice(i, i + INSERT_CHUNK)));
      }
    } catch (err) {
      await sb.from(table).delete().eq(runColumn, runId);
      throw err;
    }
    if (rows.length && !stored.length) {
      console.error(`[seo] ${table}: none of the ${rows.length} rows could be stored`);
      throw new RunResultsNotSavedError(false);
    }
    return stored;
  });
}

/** Closes a run as completed, with its totals. */
export async function completeRun(sb: ServiceClient, table: string, runId: string, totals: Record<string, unknown>): Promise<void> {
  const update = {
    status: 'completed',
    progress: 100,
    progress_stage: 'completed',
    // What an earlier try of the run failed with.
    error_message: null,
    error_category: null,
    ...totals,
    finished_at: new Date().toISOString(),
  };
  await untilSaved(async () => {
    const { error } = await sb.from(table).update(update).eq('id', runId);
    if (error) throw notSaved(table, error);
  });
}

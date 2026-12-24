/**
 * SEO — storing what a paid run (backlink scan, keyword lookup, Site Explorer
 * lookup) got back from its vendor. A result is stored whole or the run fails:
 * the data client reports a refused write on `error` and does not throw, so
 * every write here is checked, and a run is `completed` only once its rows are
 * in the database.
 */
import type { getServiceClient } from '../../supabase.js';

type ServiceClient = ReturnType<typeof getServiceClient>;
type DbError = { code?: string; message?: string };

const INSERT_CHUNK = 500;

/** The result came, but could not be stored. */
export class RunResultsNotSavedError extends Error {
  /**
   * False when the database refused the values themselves (class 22, data; 23,
   * constraints): the same answer would be refused again, and another try
   * pays the vendor for it again.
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
  return new RunResultsNotSavedError(!/^2[23]/.test(error.code || ''));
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
 * Makes `rows` the run's stored rows and returns the ones stored. A vendor may
 * name one thing twice (a page linking to an address from its header and its
 * footer), which is one row here. Rows an earlier try of the same run left are
 * replaced. When a write is refused, none of the run's rows stay.
 */
export async function replaceRunRows<T extends Record<string, unknown>>(
  sb: ServiceClient,
  args: { table: string; runColumn: 'scan_id' | 'run_id'; runId: string; rows: T[]; uniqueBy: ReadonlyArray<keyof T & string> },
): Promise<T[]> {
  const { table, runColumn, runId } = args;
  const rows = firstOfEach(args.rows, args.uniqueBy);
  const { error: clearError } = await sb.from(table).delete().eq(runColumn, runId);
  if (clearError) throw notSaved(table, clearError);
  for (let i = 0; i < rows.length; i += INSERT_CHUNK) {
    const { error } = await sb.from(table).insert(rows.slice(i, i + INSERT_CHUNK));
    if (error) {
      await sb.from(table).delete().eq(runColumn, runId);
      throw notSaved(table, error);
    }
  }
  return rows;
}

/** Closes a run as completed, with its totals. */
export async function completeRun(sb: ServiceClient, table: string, runId: string, totals: Record<string, unknown>): Promise<void> {
  const { error } = await sb.from(table).update({
    status: 'completed',
    progress: 100,
    progress_stage: 'completed',
    // What an earlier try of the run failed with.
    error_message: null,
    error_category: null,
    ...totals,
    finished_at: new Date().toISOString(),
  }).eq('id', runId);
  if (error) throw notSaved(table, error);
}

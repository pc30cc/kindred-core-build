/**
 * Contacts and knowledge base articles are written within the plan's
 * max_contacts / max_kb_articles race-free (migration 394,
 * `insert_within_plan_limit`): the workspace's rows are counted and the new
 * ones written under one lock per workspace, so requests that arrive together
 * cannot each pass the check that ran before them. What the plan allows is
 * still decided by the callers' own checks (contactsLimit.ts,
 * kbArticleQuota.ts), which stay the quick answer in front of this.
 */
import type { ServiceClient } from '../../supabase.js';

type DbError = { code?: string; message?: string };

export type PlanLimitedInsert<T> =
  /** `row` is the written row when one was given. */
  | { verdict: 'inserted'; count: number; row: T | null }
  | { verdict: 'limit_reached'; used: number }
  | { verdict: 'error'; error: DbError };

const TABLE = { contact: 'contacts', kb_article: 'knowledge_base_articles' } as const;

/** A plan limit that counts: a number of zero or more. Negative or missing is no limit. */
export function isCountedLimit(limit: number | null | undefined): limit is number {
  return typeof limit === 'number' && Number.isFinite(limit) && limit >= 0;
}

/** The database is older than migration 394 (PostgREST PGRST202, Postgres 42883). */
export function isPlanLimitFunctionMissing(error: DbError | null | undefined): boolean {
  return error?.code === 'PGRST202' || error?.code === '42883';
}

export async function insertWithinPlanLimit<T = Record<string, unknown>>(
  sb: ServiceClient,
  kind: keyof typeof TABLE,
  workspaceId: string,
  rows: Array<Record<string, unknown>>,
  limit: number | null | undefined,
): Promise<PlanLimitedInsert<T>> {
  if (isCountedLimit(limit)) {
    const { data, error } = await sb.rpc('insert_within_plan_limit', {
      p_kind: kind,
      p_workspace_id: workspaceId,
      p_rows: rows,
      p_limit: Math.floor(limit),
    });
    if (!error) {
      const out = (data ?? {}) as { verdict?: string; used?: number; count?: number; row?: T | null };
      if (out.verdict === 'limit_reached') return { verdict: 'limit_reached', used: Number(out.used ?? 0) };
      if (out.verdict === 'inserted') return { verdict: 'inserted', count: Number(out.count ?? 0), row: out.row ?? null };
      return { verdict: 'error', error: { message: 'insert_returned_no_verdict' } };
    }
    if (!isPlanLimitFunctionMissing(error)) return { verdict: 'error', error };
  }
  if (rows.length === 1) {
    const { data, error } = await sb.from(TABLE[kind]).insert(rows[0]).select().single();
    if (error) return { verdict: 'error', error };
    return { verdict: 'inserted', count: 1, row: data as T };
  }
  const { data, error } = await sb.from(TABLE[kind]).insert(rows).select('id');
  if (error) return { verdict: 'error', error };
  return { verdict: 'inserted', count: data?.length ?? 0, row: null };
}

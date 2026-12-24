/**
 * The newest run of a site (or of a crawl) and the newest one that completed.
 * They differ while a run is on its way and after one that failed or was
 * cancelled: the pages say how the newest stands and keep showing the last
 * result there is.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export interface LatestRuns<Row> {
  latest: Row | null;
  completed: Row | null;
}

export async function readLatestRuns<Row extends { status: string }>(
  config: ServerConfig,
  table: string,
  subject: { workspace_id: string } & Record<string, string>,
): Promise<LatestRuns<Row>> {
  const newest = async (onlyCompleted: boolean): Promise<Row | null> => {
    let query = getServiceClient(config).from(table).select('*');
    for (const [column, value] of Object.entries(subject)) query = query.eq(column, value);
    if (onlyCompleted) query = query.eq('status', 'completed');
    const { data, error } = await query.order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(`latest_run_read_failed: ${table}: ${error.message}`);
    return (data as Row | null) ?? null;
  };
  const latest = await newest(false);
  return { latest, completed: latest && latest.status !== 'completed' ? await newest(true) : latest };
}

/**
 * The visits that began today, for the panel's dashboard: a day from midnight
 * on, in the zone the analytics count their days in (days.ts), so the number
 * is the one Analytics shows for today and only grows until midnight.
 *
 * A visit that began today was last seen today too, so the read goes by the
 * index on (workspace_id, last_seen_at). Dashboards left open ask often: a
 * minute's memory per workspace and day answers them.
 */
import type { ServerConfig } from '../../config.js';
import { MemoCache } from '../../lib/memoCache.js';
import { getServiceClient } from '../../supabase.js';
import { analyticsTimeZone, startOfToday } from './days.js';

const counts = new MemoCache<number>({ name: 'visits-today', ttlMs: () => 60_000, max: () => 5_000, serveStale: () => false });

export async function getVisitsToday(config: ServerConfig, workspaceId: string): Promise<number> {
  const since = startOfToday(await analyticsTimeZone(config));
  return counts.get(`${workspaceId}|${since}`, async () => {
    const { count, error } = await getServiceClient(config)
      .from('visitor_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .gte('last_seen_at', since)
      .gte('started_at', since);
    if (error) throw new Error(`visits_today_query_failed: ${error.message}`);
    return count || 0;
  });
}

/** For tests. */
export function __resetVisitsTodayForTests(): void {
  counts.clear();
}

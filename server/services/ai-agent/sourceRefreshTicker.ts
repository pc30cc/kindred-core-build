/**
 * The clock behind a website source's refresh interval (daily, weekly,
 * monthly; "manual" is never read here).
 *
 * Once an hour, one replica (the lease) queues a sync for every source whose
 * last sync is older than its interval. It is a sync like the button's: the
 * same queue, one job per source at a time, and it counts in the plan's
 * monthly sync jobs; when those are used up the source waits for the next
 * month. A sync that failed or was cancelled is tried again after another
 * interval, not every hour. A paused source is not refreshed, nor one of a
 * workspace whose assistant is off (the plan, the platform's switches).
 *
 * Scheduled jobs stand behind the ones people started (job priority): the
 * worker crawls one site at a time.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { errorMessage } from '../../lib/errorMessage.js';
import { readRowsByKey, keyPage } from '../../lib/pagedRows.js';
import { checkModuleAccess } from '../../middleware/featureGating.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import { assertAiAgentPlatformEnabledForWorkspace, assertFeatureEnabled } from './platformGuards.js';
import { queueWebsiteCrawl } from './sourceJobs.js';
import { recordSourceSyncLog } from './sourceSyncLog.js';

const LEASE_NAME = 'ai_source_refresh';
const HOUR_MS = 60 * 60 * 1000;
const TICK_MS = HOUR_MS;
const FIRST_RUN_MS = 5 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const INTERVAL_MS: Record<string, number> = { daily: DAY_MS, weekly: 7 * DAY_MS, monthly: 30 * DAY_MS };
/** A person's job has the column's default, 100; the lowest number goes first. */
const SCHEDULED_PRIORITY = 200;
/** Syncs queued per pass, within the lease; the rest come with the next pass. */
const MAX_PER_PASS = 100;

interface RefreshingSource {
  id: string;
  workspace_id: string;
  refresh_interval: string;
  last_synced_at: string | null;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startSourceRefreshTicker(config: ServerConfig): void {
  if (timer) return;
  const first = setTimeout(() => void runSourceRefreshOnce(config), FIRST_RUN_MS);
  timer = setInterval(() => void runSourceRefreshOnce(config), TICK_MS);
  first.unref?.();
  timer.unref?.();
}

export function stopSourceRefreshTicker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

/** One pass: the sources it queued a sync for. Exported for its tests; the timer calls it. Never throws. */
export async function runSourceRefreshOnce(config: ServerConfig, now = Date.now()): Promise<string[]> {
  const queued: string[] = [];
  try {
    if (!(await acquireTickerLease(config, LEASE_NAME))) return queued;
  } catch {
    return queued; // another replica, or a database blip: skip this pass
  }
  try {
    const mayRefresh = new Map<string, boolean>();
    for (const source of await sourcesPastTheirInterval(config, now)) {
      if (queued.length >= MAX_PER_PASS) break;
      try {
        if (await refresh(config, source, now, mayRefresh)) queued.push(source.id);
      } catch (err) {
        // This one waits for the next pass; the others do not.
        console.error('[ai-source-refresh] source skipped:', source.id, errorMessage(err));
      }
    }
  } catch (err) {
    console.error('[ai-source-refresh] pass failed:', errorMessage(err));
  } finally {
    await releaseTickerLease(config, LEASE_NAME).catch(() => {});
  }
  if (queued.length) console.info(`[ai-source-refresh] queued ${queued.length} website sync(s)`);
  return queued;
}

/** Queues the source's sync, or leaves it: `mayRefresh` is what this pass knows of each workspace. */
async function refresh(config: ServerConfig, source: RefreshingSource, now: number, mayRefresh: Map<string, boolean>): Promise<boolean> {
  if (await jobSince(config, source, now)) return false;
  if (!mayRefresh.has(source.workspace_id)) {
    mayRefresh.set(source.workspace_id, await assistantReadsWebsites(config, source.workspace_id));
  }
  if (!mayRefresh.get(source.workspace_id)) return false;
  const crawl = await queueWebsiteCrawl(config, {
    workspaceId: source.workspace_id,
    sourceId: source.id,
    jobType: 'website_sync',
    createdBy: null,
    priority: SCHEDULED_PRIORITY,
    metadata: { trigger: 'schedule', refresh_interval: source.refresh_interval },
  });
  if (crawl.ok === false) {
    mayRefresh.set(source.workspace_id, false); // the month's sync jobs are used up
    return false;
  }
  if (crawl.reused) return false;
  await recordSourceSyncLog(config, {
    workspaceId: source.workspace_id,
    sourceId: source.id,
    status: 'queued',
    message: `Sync job queued (${source.refresh_interval} refresh)`,
    metadata: { job_id: crawl.job.id, trigger: 'schedule' },
  });
  return true;
}

/** One tick short of the interval, so a daily sync does not slip an hour a day. */
const intervalBefore = (source: RefreshingSource, now: number): number => now - (INTERVAL_MS[source.refresh_interval] - TICK_MS);

async function sourcesPastTheirInterval(config: ServerConfig, now: number): Promise<RefreshingSource[]> {
  const { data, error } = await readRowsByKey<RefreshingSource>('id', (after, size) => keyPage(getServiceClient(config)
    .from('ai_data_sources')
    .select('id, workspace_id, refresh_interval, last_synced_at')
    .eq('source_type', 'website')
    .in('refresh_interval', Object.keys(INTERVAL_MS))
    .in('status', ['active', 'failed']), 'id', after, size));
  if (error) throw new Error(`refreshing_sources_read_failed: ${error.message}`);
  return data.filter((source) => !source.last_synced_at || Date.parse(source.last_synced_at) <= intervalBefore(source, now));
}

/** Whether the source has had a job within its interval, however that one ended. */
async function jobSince(config: ServerConfig, source: RefreshingSource, now: number): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('ai_source_sync_jobs')
    .select('id')
    .eq('source_id', source.id)
    .gte('created_at', new Date(intervalBefore(source, now)).toISOString())
    .limit(1);
  if (error) throw new Error(`source_job_lookup_failed: ${error.message}`);
  return !!data?.length;
}

/** What the website routes ask before a sync (platformGuards' aiAgentPlatformGuard), for a workspace nobody is signed in to. */
async function assistantReadsWebsites(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const platform = await assertAiAgentPlatformEnabledForWorkspace(config, workspaceId, { customerFacing: true });
  if (!platform.ok) return false;
  if (!(await assertFeatureEnabled(config, 'websites')).ok) return false;
  return (await checkModuleAccess(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, 'ai_assistant')).allowed;
}

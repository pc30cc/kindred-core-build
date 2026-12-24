/**
 * When a keyword's position was last asked for (`seo_rank_check_times`,
 * migration 390c), per workspace, host, keyword and device. A tracked
 * keyword's row and its checks go when it, or its website, is removed; this
 * stays, so a keyword removed and added again keeps the clock of its last
 * paid check.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { emitLog } from '../observability/metrics.js';
import { cooldownRetryAfterSeconds } from './cooldown.js';

const TABLE = 'seo_rank_check_times';
/** Longer than any interval a plan checks at; older rows say nothing. */
const KEEP_DAYS = 60;

export interface RankCheckSubject {
  workspaceId: string;
  /** Normalized host (normalizeHost). */
  host: string;
  keyword: string;
  device: 'desktop' | 'mobile';
}

const keyOf = (s: RankCheckSubject) => ({
  workspace_id: s.workspaceId,
  host: s.host,
  keyword: s.keyword.trim().replace(/\s+/g, ' ').toLowerCase(),
  device: s.device,
});

/**
 * Seconds until this keyword may be asked for again, 0 when it may now, and
 * whose clock says so: the keyword's own or the website's.
 * `maxPerCooldown` also bounds the website: within the cooldown it asks for no
 * more keywords than that, whichever keywords they are.
 */
export async function rankCheckWaitSeconds(
  config: ServerConfig,
  subject: RankCheckSubject,
  opts: { cooldownHours: number; maxPerCooldown?: number },
): Promise<{ seconds: number; clock: 'keyword' | 'site' }> {
  const sb = getServiceClient(config);
  const key = keyOf(subject);
  const { data, error } = await sb
    .from(TABLE)
    .select('checked_at')
    .eq('workspace_id', key.workspace_id)
    .eq('host', key.host)
    .eq('keyword', key.keyword)
    .eq('device', key.device)
    .maybeSingle();
  if (error) throw new Error(`rank_check_times_read_failed: ${error.message}`);
  const wait = cooldownRetryAfterSeconds((data as { checked_at: string } | null)?.checked_at, opts.cooldownHours);
  if (wait > 0 || opts.maxPerCooldown === undefined || opts.maxPerCooldown < 0) return { seconds: wait, clock: 'keyword' };

  const { data: recent, count, error: recentError } = await sb
    .from(TABLE)
    .select('checked_at', { count: 'exact' })
    .eq('workspace_id', key.workspace_id)
    .eq('host', key.host)
    .gt('checked_at', new Date(Date.now() - opts.cooldownHours * 3_600_000).toISOString())
    .order('checked_at', { ascending: true })
    .limit(1);
  if (recentError) throw new Error(`rank_check_times_read_failed: ${recentError.message}`);
  const seconds = (count || 0) < opts.maxPerCooldown
    ? 0
    : cooldownRetryAfterSeconds((recent as Array<{ checked_at: string }> | null)?.[0]?.checked_at, opts.cooldownHours);
  return { seconds, clock: 'site' };
}

/** The vendor answered for this keyword just now. */
export async function recordRankCheck(config: ServerConfig, subject: RankCheckSubject): Promise<void> {
  const { error } = await getServiceClient(config)
    .from(TABLE)
    .upsert({ ...keyOf(subject), checked_at: new Date().toISOString() }, { onConflict: 'workspace_id,host,keyword,device' });
  // The answer is paid for and is stored either way.
  if (error) emitLog(config, 'warn', 'seo_rank_check_time_not_saved', { workspaceId: subject.workspaceId, error: error.message });
}

export async function pruneRankCheckTimes(config: ServerConfig): Promise<void> {
  await getServiceClient(config).from(TABLE).delete().lt('checked_at', new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString());
}

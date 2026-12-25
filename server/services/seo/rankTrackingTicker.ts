/**
 * SEO Rank Tracking ticker — in-process scheduler, same pattern as
 * server/services/observability/alertingTicker.ts (no pg_cron dependency,
 * cluster-wide lease so N API replicas never double-check the same
 * keyword — each check costs the platform real money via the configured
 * rank-tracking vendor).
 *
 * Runs every TICK_MS, finds `seo_tracked_keywords` rows due for a check
 * (`is_active = true AND next_check_at <= now()`), calls the resolved
 * rank-tracking provider for each (bounded per tick — BATCH_SIZE), records
 * a `seo_rank_checks` row, and reschedules `next_check_at` using the
 * keyword's workspace plan's `seo_rank_tracking_check_frequency_hours`. A
 * keyword the plan in force does not cover is not checked: it stays on the
 * list and is looked at again a day later, so tracking resumes with the plan.
 *
 * Started from server/index.ts alongside every other ticker — this is
 * deliberately NOT a worker/background_jobs job type: a rank check is a
 * scheduled background refresh, not a user-triggered run the UI polls for
 * completion (see docs/SEO_AUDIT.md's Rank Tracking section).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { emitLog } from '../observability/metrics.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import { getRankTrackingProviderInfo, checkKeywordRank } from './rankTracking/index.js';
import { rankTrackingRefusal, resolveRankTrackingLimits, type RankTrackingRefusal } from './rankTrackingLimits.js';
import { pruneRankCheckTimes, rankCheckWaitSeconds, recordRankCheck } from './rankCheckTimes.js';
import { normalizeHost } from '../ai-agent/crawler/urlRules.js';

const LEASE_NAME = 'seo_rank_tracking';
const TICK_MS = 15 * 60 * 1000; // 15 minutes
const BATCH_SIZE = 20;
const RETRY_AFTER_HOURS_ON_ERROR = 1;
const LOOK_AGAIN_HOURS_WITHOUT_PLAN = 24;
/** A manual "check now": once per keyword in this time (docs/SEO_AUDIT.md, Rank Tracking). */
export const MANUAL_RANK_CHECK_COOLDOWN_HOURS = 1;

const inHours = (hours: number) => new Date(Date.now() + hours * 3_600_000).toISOString();

let timer: ReturnType<typeof setInterval> | null = null;

export function startRankTrackingTicker(config: ServerConfig): void {
  if (timer) return;
  setTimeout(() => runOnce(config), 60_000);
  timer = setInterval(() => runOnce(config), TICK_MS);
  (timer as { unref?: () => void }).unref?.();
}

export function __stopRankTrackingTickerForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

export const __runRankTrackingTickForTests = (config: ServerConfig): Promise<void> => runOnce(config);

export interface DueKeywordRow {
  id: string;
  workspace_id: string;
  website_id: string;
  keyword: string;
  device: 'desktop' | 'mobile';
  location_code: number | null;
  created_at: string;
  /** Null until this row was checked once, whatever its keyword was asked for under an earlier one. */
  last_checked_at: string | null;
}

export type RankCheckOutcome =
  | { outcome: 'checked' | RankTrackingRefusal }
  /** Asked for within the interval already, under this or an earlier row. */
  | { outcome: 'checked_recently'; retryAfterSeconds: number }
  /** Never asked for, but the website has asked for as many keywords as its plan tracks within the interval. */
  | { outcome: 'site_checks_used'; retryAfterSeconds: number };

/**
 * Read-only gates, checked BEFORE the lease. The lease is a database write
 * (acquire + release, every tick) and it exists only so that N replicas
 * never pay the vendor twice for one keyword. With no provider configured, or
 * no keyword due, there is nothing for it to guard — yet taking it first cost
 * every install ~192 lease writes a day, including installs that never set up
 * rank tracking at all.
 */
async function hasWorkToDo(config: ServerConfig): Promise<boolean> {
  const providerInfo = await getRankTrackingProviderInfo(config);
  if (!providerInfo.enabled) return false;
  const { data, error } = await getServiceClient(config)
    .from('seo_tracked_keywords')
    .select('id')
    .eq('is_active', true)
    .lte('next_check_at', new Date().toISOString())
    .limit(1);
  if (error) throw new Error(error.message);
  return (data || []).length > 0;
}

async function runOnce(config: ServerConfig): Promise<void> {
  try {
    if (!(await hasWorkToDo(config))) return;
  } catch (err) {
    emitLog(config, 'warn', 'seo_rank_ticker_cycle_threw', { error: err?.message || 'unknown' });
    return;
  }

  let leased = false;
  try {
    leased = await acquireTickerLease(config, LEASE_NAME);
  } catch (err) {
    emitLog(config, 'warn', 'seo_rank_ticker_lease_unavailable', { error: err?.message || 'unknown' });
    return;
  }
  if (!leased) return;

  try {
    const providerInfo = await getRankTrackingProviderInfo(config);
    if (!providerInfo.enabled) return; // nothing configured platform-wide — nothing to do this cycle

    const sb = getServiceClient(config);
    const nowIso = new Date().toISOString();
    const { data: due, error } = await sb
      .from('seo_tracked_keywords')
      .select('id, workspace_id, website_id, keyword, device, location_code, created_at, last_checked_at')
      .eq('is_active', true)
      .lte('next_check_at', nowIso)
      .order('next_check_at', { ascending: true })
      .limit(BATCH_SIZE);
    if (error) {
      emitLog(config, 'warn', 'seo_rank_ticker_query_failed', { error: error.message });
      return;
    }
    const rows = (due || []) as DueKeywordRow[];
    if (rows.length === 0) return;

    let checked = 0;
    let failed = 0;
    let notInPlan = 0;
    const withoutPlan = new Set<string>();
    for (const row of rows) {
      if (withoutPlan.has(row.workspace_id)) continue;
      try {
        // Moved on before the vendor is paid: whatever fails from here on is
        // tried again in an hour, not at every tick.
        const { data: claimed, error: claimError } = await sb
          .from('seo_tracked_keywords')
          .update({ next_check_at: inHours(RETRY_AFTER_HOURS_ON_ERROR) })
          .eq('id', row.id)
          .eq('is_active', true)
          .select('id');
        if (claimError) throw new Error(`seo_rank_check_claim_failed: ${claimError.message}`);
        if (!claimed?.length) continue; // removed meanwhile

        const result = await checkOneKeyword(config, row);
        if (result.outcome === 'checked') {
          checked++;
        } else if (result.outcome === 'checked_recently' || result.outcome === 'site_checks_used') {
          await sb.from('seo_tracked_keywords').update({ next_check_at: inHours(result.retryAfterSeconds / 3600) }).eq('id', row.id);
        } else {
          notInPlan++;
          const lookAgain = inHours(LOOK_AGAIN_HOURS_WITHOUT_PLAN);
          const later = sb.from('seo_tracked_keywords').update({ next_check_at: lookAgain }).eq('is_active', true);
          if (result.outcome === 'module_not_available') {
            // The whole workspace at once, so its list takes no more places in the batch.
            withoutPlan.add(row.workspace_id);
            await later.eq('workspace_id', row.workspace_id).lt('next_check_at', lookAgain);
          } else {
            await later.eq('id', row.id);
          }
        }
      } catch (err) {
        failed++;
        emitLog(config, 'warn', 'seo_rank_check_failed', { trackedKeywordId: row.id, error: err?.message || 'unknown' });
      }
    }
    await pruneRankCheckTimes(config);
    if (checked > 0 || failed > 0 || notInPlan > 0) {
      emitLog(config, 'info', 'seo_rank_ticker_cycle', { checked, failed, notInPlan, batchSize: rows.length });
    }
  } catch (err) {
    emitLog(config, 'warn', 'seo_rank_ticker_cycle_threw', { error: err?.message || 'unknown' });
  } finally {
    await releaseTickerLease(config, LEASE_NAME);
  }
}

/**
 * One paid check of one keyword, when the plan covers it and it was not asked
 * for within the interval: the plan's for a scheduled check, an hour for a
 * manual one. The scheduled and the manual check are this one function.
 *
 * Within the interval a website asks for no more keywords than its plan
 * tracks, so another keyword in the place of one just checked waits for its
 * turn. A keyword checked under this row has waited its own interval already.
 */
export async function checkOneKeyword(
  config: ServerConfig,
  row: DueKeywordRow,
  opts: { manual?: boolean } = {},
): Promise<RankCheckOutcome> {
  const sb = getServiceClient(config);

  const { data: site } = await sb.from('workspace_domains').select('domain').eq('id', row.website_id).maybeSingle();
  const domain = (site as { domain: string } | null)?.domain;
  if (!domain) throw new Error('site_not_found');
  const targetHost = normalizeHost(domain);

  const { limits } = await resolveRankTrackingLimits(config, row.workspace_id);
  const refusal = await rankTrackingRefusal(config, row, limits);
  if (refusal) return { outcome: refusal };

  const subject = { workspaceId: row.workspace_id, host: targetHost, keyword: row.keyword, device: row.device };
  const wait = await rankCheckWaitSeconds(config, subject, {
    cooldownHours: opts.manual ? MANUAL_RANK_CHECK_COOLDOWN_HOURS : limits.seo_rank_tracking_check_frequency_hours,
    maxPerCooldown: opts.manual || !row.last_checked_at ? limits.seo_rank_tracking_max_keywords : undefined,
  });
  if (wait.seconds > 0) {
    return { outcome: wait.clock === 'site' ? 'site_checks_used' : 'checked_recently', retryAfterSeconds: wait.seconds };
  }

  const { provider, result } = await checkKeywordRank(config, {
    keyword: row.keyword,
    targetHost,
    device: row.device,
    locationCode: row.location_code,
  });
  await recordRankCheck(config, subject);

  const { data: insertedCheck, error: insertError } = await sb
    .from('seo_rank_checks')
    .insert({
      tracked_keyword_id: row.id,
      workspace_id: row.workspace_id,
      website_id: row.website_id,
      position: result.position,
      ranking_url: result.rankingUrl,
      provider,
    })
    .select('id')
    .single();
  if (insertError) throw new Error(`seo_rank_check_insert_failed: ${insertError.message}`);

  if (result.competitors.length > 0) {
    const rankCheckId = (insertedCheck as { id: string }).id;
    const { error: competitorsError } = await sb.from('seo_rank_check_competitors').insert(
      result.competitors.map((c) => ({
        rank_check_id: rankCheckId,
        tracked_keyword_id: row.id,
        workspace_id: row.workspace_id,
        website_id: row.website_id,
        domain: c.domain,
        url: c.url,
        position: c.position,
      })),
    );
    // The position itself is stored, so the check counts and is not paid for again.
    if (competitorsError) {
      emitLog(config, 'warn', 'seo_rank_check_competitors_insert_failed', { trackedKeywordId: row.id, error: competitorsError.message });
    }
  }

  const { error: saveError } = await sb
    .from('seo_tracked_keywords')
    .update({
      last_position: result.position,
      last_ranking_url: result.rankingUrl,
      last_checked_at: new Date().toISOString(),
      next_check_at: inHours(limits.seo_rank_tracking_check_frequency_hours),
    })
    .eq('id', row.id);
  if (saveError) throw new Error(`seo_rank_check_save_failed: ${saveError.message}`);
  return { outcome: 'checked' };
}

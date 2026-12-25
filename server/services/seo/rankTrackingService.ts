/**
 * SEO Rank Tracking — business logic. Owns `seo_tracked_keywords` and
 * `seo_rank_checks`. Unlike backlinks/keyword-research, this module has NO
 * background_jobs job type — a tracked keyword is a persistent watchlist
 * entry, and its rank is refreshed by server/services/seo/rankTrackingTicker.ts
 * on a schedule, not by a one-shot user-triggered run.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveWorkspaceSite, SiteResolutionError } from './siteResolver.js';
import { resolveRankTrackingLimits } from './rankTrackingLimits.js';
import { checkOneKeyword, MANUAL_RANK_CHECK_COOLDOWN_HOURS } from './rankTrackingTicker.js';
import { cooldownRetryAfterSeconds } from './cooldown.js';
import { readRows } from '../../lib/pagedRows.js';
import { readCountedPage } from '../../lib/pageParams.js';
import { hasWord } from '../../../shared/sameWord.js';

export type TrackedKeywordLimitReason =
  | 'module_not_available'
  | 'max_keywords_reached'
  | 'duplicate_keyword'
  | 'keyword_not_found'
  | 'frequency_limit'
  | 'site_checks_used';

export class TrackedKeywordLimitError extends Error {
  reason: TrackedKeywordLimitReason;
  retryAfterSeconds?: number;
  constructor(reason: TrackedKeywordLimitReason, message: string, retryAfterSeconds?: number) {
    super(message);
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

/**
 * A manual "check now" of one tracked keyword is a synchronous paid SERP
 * call, so it is throttled (audit ai-3): once per keyword per hour, counted
 * from its last check (the ticker's included), and never two at once. The
 * keyword is its text on this website and device, not its row: removed and
 * added again it is the same keyword (rankCheckTimes.ts). The schedule
 * (`seo_rank_tracking_check_frequency_hours`) stays the ticker's.
 */
const manualChecksInFlight = new Set<string>();

export interface SeoTrackedKeywordRow {
  id: string;
  workspace_id: string;
  website_id: string;
  keyword: string;
  device: 'desktop' | 'mobile';
  location_code: number | null;
  is_active: boolean;
  last_position: number | null;
  last_ranking_url: string | null;
  last_checked_at: string | null;
  next_check_at: string;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

export async function addTrackedKeyword(
  config: ServerConfig,
  args: { workspaceId: string; siteId: string; userId: string; keyword: string; device?: 'desktop' | 'mobile' },
): Promise<SeoTrackedKeywordRow> {
  const site = await resolveWorkspaceSite(config, args.workspaceId, args.siteId);
  const { limits } = await resolveRankTrackingLimits(config, args.workspaceId);

  if (limits.seo_rank_tracking_max_keywords <= 0) {
    throw new TrackedKeywordLimitError('module_not_available', 'Rank tracking is not available on this plan');
  }

  const keyword = args.keyword.trim().slice(0, 200);
  if (!keyword) throw new TrackedKeywordLimitError('duplicate_keyword', 'Keyword is required');
  const device = args.device === 'mobile' ? 'mobile' : 'desktop';

  // The same keyword in another spelling is tracked already; the unique index
  // holds back only the very same text.
  const sb = getServiceClient(config);
  const { data: tracked, error: trackedError } = await readRows<{ id: string; keyword: string }>((from, to) => sb
    .from('seo_tracked_keywords').select('id, keyword')
    .eq('workspace_id', args.workspaceId).eq('website_id', site.id).eq('device', device)
    .order('id').range(from, to));
  if (trackedError) throw new Error(`tracked_keywords_read_failed: ${trackedError.message}`);
  if (hasWord(tracked.map((row) => row.keyword), keyword)) {
    throw new TrackedKeywordLimitError('duplicate_keyword', 'This keyword is already tracked for this site and device');
  }

  // Counted and written in one step, under the website's lock (migration 390c).
  const { data, error } = await sb.rpc('seo_tracked_keyword_add', {
    p_workspace_id: args.workspaceId,
    p_website_id: site.id,
    p_keyword: keyword,
    p_device: device,
    p_created_by: args.userId,
    p_max_keywords: limits.seo_rank_tracking_max_keywords,
  });
  if (error) {
    if ((error as { code?: string }).code === '23505') {
      throw new TrackedKeywordLimitError('duplicate_keyword', 'This keyword is already tracked for this site and device');
    }
    throw new Error(`add_tracked_keyword_failed: ${error.message}`);
  }
  const answer = data as { verdict?: string; keyword?: SeoTrackedKeywordRow } | null;
  if (answer?.verdict === 'max_keywords_reached') {
    throw new TrackedKeywordLimitError('max_keywords_reached', `This plan allows up to ${limits.seo_rank_tracking_max_keywords} tracked keywords per site`);
  }
  if (!answer?.keyword) throw new Error('add_tracked_keyword_failed: no row');
  return answer.keyword;
}

/**
 * On-demand rank check for one tracked keyword. Uses the exact same code
 * path as the scheduled ticker so a manual refresh and a scheduled refresh
 * can never diverge.
 */
export async function checkTrackedKeywordNow(
  config: ServerConfig,
  workspaceId: string,
  keywordId: string,
): Promise<SeoTrackedKeywordRow> {
  const sb = getServiceClient(config);
  const { data: row } = await sb
    .from('seo_tracked_keywords')
    .select('*')
    .eq('id', keywordId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!row) throw new TrackedKeywordLimitError('keyword_not_found', 'Tracked keyword not found');
  const kw = row as SeoTrackedKeywordRow;
  const wait = cooldownRetryAfterSeconds(kw.last_checked_at, MANUAL_RANK_CHECK_COOLDOWN_HOURS);
  if (wait > 0) {
    throw new TrackedKeywordLimitError('frequency_limit', 'This keyword was checked too recently', wait);
  }
  const subject = `${kw.website_id}|${kw.device}|${kw.keyword.toLowerCase()}`;
  if (manualChecksInFlight.has(subject)) {
    throw new TrackedKeywordLimitError('frequency_limit', 'This keyword is being checked', 60);
  }
  manualChecksInFlight.add(subject);
  try {
    const result = await checkOneKeyword(config, kw, { manual: true });
    switch (result.outcome) {
      case 'checked':
        break;
      case 'checked_recently':
        throw new TrackedKeywordLimitError('frequency_limit', 'This keyword was checked too recently', result.retryAfterSeconds);
      case 'site_checks_used':
        throw new TrackedKeywordLimitError('site_checks_used', "This site's rank checks for now are used", result.retryAfterSeconds);
      case 'max_keywords_reached':
        throw new TrackedKeywordLimitError('max_keywords_reached', 'This keyword is beyond the number the plan tracks for this site');
      default:
        throw new TrackedKeywordLimitError('module_not_available', 'Rank tracking is not available on this plan');
    }
  } finally {
    manualChecksInFlight.delete(subject);
  }
  const { data: fresh } = await sb.from('seo_tracked_keywords').select('*').eq('id', keywordId).maybeSingle();
  return (fresh || kw) as SeoTrackedKeywordRow;
}

export async function removeTrackedKeyword(config: ServerConfig, workspaceId: string, keywordId: string): Promise<{ ok: boolean }> {
  const sb = getServiceClient(config);
  const { error } = await sb.from('seo_tracked_keywords').delete().eq('id', keywordId).eq('workspace_id', workspaceId);
  // Thrown, so the request fails: an answer of 200 reads as removed.
  if (error) throw new Error(`remove_tracked_keyword_failed: ${error.message}`);
  return { ok: true };
}

export async function listTrackedKeywordsForSite(
  config: ServerConfig,
  workspaceId: string,
  siteId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ keywords: SeoTrackedKeywordRow[]; total: number }> {
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(opts.limit ?? 100, 1), 500);
  const offset = Math.max(opts.offset ?? 0, 0);
  const { data, count, error } = await readCountedPage(sb
    .from('seo_tracked_keywords')
    .select('*', { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .eq('website_id', siteId)
    .order('created_at', { ascending: false })
    .order('id'), offset, limit);
  if (error) throw new Error(`list_tracked_keywords_failed: ${error.message}`);
  return { keywords: (data || []) as SeoTrackedKeywordRow[], total: count || 0 };
}

export async function listRankChecksForKeyword(
  config: ServerConfig,
  workspaceId: string,
  keywordId: string,
  opts: { limit?: number } = {},
) {
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(opts.limit ?? 90, 1), 365);
  const { data, error } = await sb
    .from('seo_rank_checks')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('tracked_keyword_id', keywordId)
    .order('checked_at', { ascending: false })
    .limit(limit);
  if (error) throw new Error(`list_rank_checks_failed: ${error.message}`);
  return { checks: (data || []).reverse() };
}

// ─── Overview ────────────────────────────────────────────────────────────
// Pure rollup over already-persisted seo_tracked_keywords + seo_rank_checks
// — no new provider call. Every read is paged (readRows) or added up in the
// database: one read returns DATABASE_MAX_ROWS rows at most, without a word.

interface KeywordWithChecks {
  id: string;
  keyword: string;
  last_position: number | null;
  last_checked_at: string | null;
  /** Its two most recent checks, newest first. */
  checks: Array<{ id: string; position: number | null }>;
}

/** The site's active keywords, each with its own two most recent checks. */
async function readKeywordsWithChecks(config: ServerConfig, workspaceId: string, siteId: string): Promise<KeywordWithChecks[]> {
  const sb = getServiceClient(config);
  const { data, error } = await readRows<KeywordWithChecks>((from, to) => sb
    .from('seo_tracked_keywords')
    .select('id, keyword, last_position, last_checked_at, checks:seo_rank_checks(id, position)')
    .eq('workspace_id', workspaceId)
    .eq('website_id', siteId)
    .eq('is_active', true)
    .order('checked_at', { referencedTable: 'checks', ascending: false })
    .limit(2, { referencedTable: 'checks' })
    .order('id', { ascending: true })
    .range(from, to));
  if (error) throw new Error(`rank_tracking_keywords_failed: ${error.message}`);
  return data;
}

export interface RankTrackingMover {
  keywordId: string;
  keyword: string;
  previousPosition: number | null;
  currentPosition: number | null;
  delta: number | null;
}

export interface RankTrackingOverviewStats {
  totalKeywords: number;
  avgPosition: number | null;
  distribution: { top3: number; top10: number; top50: number; top100: number; notRanked: number; /** Waiting for the first check. */ notChecked: number };
  improved: number;
  declined: number;
  unchanged: number;
  topMovers: RankTrackingMover[];
}

export async function getRankTrackingOverview(config: ServerConfig, workspaceId: string, siteId: string): Promise<RankTrackingOverviewStats> {
  const keywords = await readKeywordsWithChecks(config, workspaceId, siteId);

  const empty: RankTrackingOverviewStats = {
    totalKeywords: 0,
    avgPosition: null,
    distribution: { top3: 0, top10: 0, top50: 0, top100: 0, notRanked: 0, notChecked: 0 },
    improved: 0,
    declined: 0,
    unchanged: 0,
    topMovers: [],
  };
  if (keywords.length === 0) return empty;

  const distribution = { top3: 0, top10: 0, top50: 0, top100: 0, notRanked: 0, notChecked: 0 };
  let positionSum = 0;
  let positionCount = 0;
  let improved = 0;
  let declined = 0;
  let unchanged = 0;
  const movers: RankTrackingMover[] = [];

  for (const kw of keywords) {
    const current = kw.last_position;
    if (current === null && !kw.last_checked_at) distribution.notChecked += 1;
    else if (current === null) distribution.notRanked += 1;
    else {
      positionSum += current;
      positionCount += 1;
      if (current <= 3) distribution.top3 += 1;
      else if (current <= 10) distribution.top10 += 1;
      else if (current <= 50) distribution.top50 += 1;
      else distribution.top100 += 1;
    }

    // A keyword checked once has no earlier position to compare with, which is
    // not the same as an earlier check that did not find it.
    if (kw.checks.length < 2) continue;
    const previous = kw.checks[1].position;

    if (previous === null && current === null) unchanged += 1;
    else if (previous === null && current !== null) improved += 1;
    else if (previous !== null && current === null) declined += 1;
    else if (previous !== null && current !== null) {
      if (current < previous) improved += 1;
      else if (current > previous) declined += 1;
      else unchanged += 1;
    }

    if (previous !== null && current !== null && previous !== current) {
      movers.push({ keywordId: kw.id, keyword: kw.keyword, previousPosition: previous, currentPosition: current, delta: previous - current });
    }
  }

  movers.sort((a, b) => Math.abs(b.delta || 0) - Math.abs(a.delta || 0));

  return {
    totalKeywords: keywords.length,
    avgPosition: positionCount > 0 ? Math.round((positionSum / positionCount) * 10) / 10 : null,
    distribution,
    improved,
    declined,
    unchanged,
    topMovers: movers.slice(0, 10),
  };
}

// ─── Landscape ───────────────────────────────────────────────────────────

export interface RankTrackingLandscapePoint {
  date: string;
  avgPosition: number | null;
  keywordsChecked: number;
  top10Count: number;
}

export async function getRankTrackingLandscape(
  config: ServerConfig, workspaceId: string, siteId: string, opts: { days?: number } = {},
): Promise<{ points: RankTrackingLandscapePoint[] }> {
  const sb = getServiceClient(config);
  const days = Math.min(Math.max(opts.days ?? 90, 1), 365);
  const since = new Date();
  since.setUTCDate(since.getUTCDate() - (days - 1));

  // Added up per day in the database (migration 390): a year of checks of a
  // full watchlist is far more rows than a read returns.
  const { data, error } = await sb.rpc('seo_rank_days', {
    p_workspace_id: workspaceId,
    p_website_id: siteId,
    p_since: since.toISOString(),
  });
  if (error) throw new Error(`rank_tracking_landscape_failed: ${error.message}`);

  const points = ((data || []) as Array<{ day: string; checks: number; avg_position: number | null; top10: number }>)
    .map((row) => ({
      date: row.day,
      avgPosition: row.avg_position === null ? null : Number(row.avg_position),
      keywordsChecked: row.checks,
      top10Count: row.top10,
    }))
    .sort((a, b) => (a.date < b.date ? -1 : 1));

  return { points };
}

// ─── Competitors ─────────────────────────────────────────────────────────
// Reads seo_rank_check_competitors (populated by rankTrackingTicker.ts from
// the SAME DataForSEO SERP response already fetched for each tracked
// keyword's own position — see providers/dataforseo.ts::checkRank). Uses
// each keyword's MOST RECENT check only, so "Competitors" always reflects
// current rankings, not a lifetime accumulation.

export interface RankTrackingCompetitorRow {
  domain: string;
  sharedKeywordCount: number;
  avgPosition: number;
  bestPosition: number;
  keywords: string[];
}

export async function getRankTrackingCompetitors(config: ServerConfig, workspaceId: string, siteId: string): Promise<{ rows: RankTrackingCompetitorRow[] }> {
  const sb = getServiceClient(config);
  const keywords = await readKeywordsWithChecks(config, workspaceId, siteId);
  const keywordById = new Map(keywords.map((k) => [k.id, k.keyword]));
  const latestCheckIds = keywords.flatMap((k) => k.checks.slice(0, 1).map((check) => check.id));
  if (latestCheckIds.length === 0) return { rows: [] };

  const { data: compRows, error: compError } = await readRows<{ id: string; tracked_keyword_id: string; domain: string; position: number }>((from, to) => sb
    .from('seo_rank_check_competitors')
    .select('id, tracked_keyword_id, domain, position')
    .in('rank_check_id', latestCheckIds)
    .order('id', { ascending: true })
    .range(from, to));
  if (compError) throw new Error(`rank_tracking_competitors_rows_failed: ${compError.message}`);

  const byDomain = new Map<string, { positions: number[]; keywordIds: Set<string> }>();
  for (const row of compRows) {
    const bucket = byDomain.get(row.domain) || { positions: [], keywordIds: new Set<string>() };
    bucket.positions.push(row.position);
    bucket.keywordIds.add(row.tracked_keyword_id);
    byDomain.set(row.domain, bucket);
  }

  const rows = Array.from(byDomain.entries())
    .map(([domain, v]) => ({
      domain,
      sharedKeywordCount: v.keywordIds.size,
      avgPosition: Math.round((v.positions.reduce((a, b) => a + b, 0) / v.positions.length) * 10) / 10,
      bestPosition: Math.min(...v.positions),
      keywords: Array.from(v.keywordIds).slice(0, 5).map((id) => keywordById.get(id) || ''),
    }))
    .sort((a, b) => b.sharedKeywordCount - a.sharedKeywordCount || a.avgPosition - b.avgPosition);

  return { rows: rows.slice(0, 50) };
}

export { SiteResolutionError };

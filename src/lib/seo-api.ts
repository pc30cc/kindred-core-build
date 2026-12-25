/**
 * SEO / Website Audit — workspace-scoped API client. Auth is the first-party
 * gs_session HttpOnly cookie (credentials: 'include'). The client NEVER
 * sends a URL to the backend — only `workspace_id` + `site_id`; the backend
 * resolves the canonical crawl URL itself from `workspace_domains`.
 */
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = RESOLVED_API_BASE || '';

export type SeoJobStatus = 'queued' | 'running' | 'processing' | 'completed' | 'failed' | 'cancelled';

export interface SeoSite {
  id: string;
  domain: string;
  verified: boolean;
  is_primary: boolean;
  created_at: string;
}

export interface SeoCrawl {
  id: string;
  job_id: string;
  workspace_id: string;
  website_id: string;
  canonical_url: string;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  pages_discovered: number;
  pages_crawled: number;
  pages_failed: number;
  pages_skipped: number;
  score: number | null;
  score_version: string | null;
  score_breakdown: { totalPenalty: number; entries: Array<{ issueType: string; category: string; severity: string; affectedCount: number; percentOfSite: number; penalty: number; label: string }> } | null;
  robots_summary: { exists: boolean; fetchStatus: number | null; allowDirectiveCount: number; disallowDirectiveCount: number; sitemaps: string[] } | null;
  sitemap_summary: { sitemapCount: number; validSitemapCount: number; invalidSitemapCount: number; totalSitemapUrls: number; crawledButMissingFromSitemap: number; sitemapUrlsNotCrawled: number } | null;
  /** The limit that left a part of the site out of the audit: null when none did, and absent before migration 399b. */
  truncated_by?: 'max_pages' | 'max_depth' | 'max_duration' | 'max_total_bytes' | 'max_sitemaps' | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface SeoPage {
  id: string;
  url: string;
  final_url: string | null;
  http_status: number | null;
  is_indexable: boolean;
  title: string | null;
  meta_description: string | null;
  canonical_status: string | null;
  /** Clicks from the home page; null for a page no link leads to (found through the sitemap). */
  depth: number | null;
  response_time_ms: number | null;
  word_count: number;
}

export interface SeoIssue {
  id: string;
  issue_type: string;
  category: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  title: string;
  description: string;
  recommendation: string;
  affected_count: number;
  status: 'new' | 'persistent' | 'resolved';
  first_detected_at: string;
  last_detected_at: string;
}

export interface SeoLink {
  id: string;
  target_url: string;
  is_external: boolean;
  is_broken: boolean;
  http_status: number | null;
  anchor_text: string | null;
  source_page?: { url: string } | null;
}

export interface SeoSitemap {
  id: string;
  url: string;
  discovered_via: string;
  status: 'valid' | 'invalid' | 'unreachable';
  http_status: number | null;
  url_count: number;
  error_message: string | null;
}

export interface SeoLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_max_pages_per_crawl: number;
    seo_max_depth: number;
    seo_max_duration_seconds: number;
    seo_crawl_frequency_hours: number;
    [key: string]: number;
  };
}

export class SeoApiError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  /**
   * Set when this response came from the `requireModule` gating middleware
   * (server/middleware/featureGating.ts) rejecting the request because the
   * plan's module flag itself is off — a distinct failure from any
   * in-service limit check (which reports its own `code`, e.g.
   * 'module_not_available' from a *_limit <= 0 check). Both mean "this
   * plan can't use this module," so callers should treat them the same way.
   */
  upgradeRequired?: boolean;
  /** Credential-free technical explanation from the server, when available. */
  detail?: string;
  constructor(status: number, body: { error?: unknown; retryAfterSeconds?: number; upgrade_required?: boolean; detail?: unknown } | null) {
    const code = typeof body?.error === 'string' ? body.error : 'seo_request_failed';
    super(code);
    this.name = 'SeoApiError';
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = body?.retryAfterSeconds;
    this.upgradeRequired = body?.upgrade_required === true;
    this.detail = typeof body?.detail === 'string' ? body.detail : undefined;
  }

}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) throw new SeoApiError(res.status, body as ConstructorParameters<typeof SeoApiError>[1]);
  return body as T;
}

function safeJson(t: string): unknown {
  try { return JSON.parse(t); } catch { return null; }
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (!entries.length) return '';
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
}

export function listSeoSites(workspaceId: string) {
  return api<{ sites: SeoSite[] }>(`/api/seo/${workspaceId}/sites`);
}

export function getSeoLimits(workspaceId: string) {
  return api<SeoLimits>(`/api/seo/${workspaceId}/limits`);
}

/** The newest run, and the newest that completed (null when none did; absent from a server that does not say). */
type LatestRun<Key extends string, Run> = Record<Key, Run | null> & { completed?: Run | null };

export function getLatestCrawl(workspaceId: string, siteId: string) {
  return api<LatestRun<'crawl', SeoCrawl>>(`/api/seo/${workspaceId}/sites/${siteId}/latest-crawl`);
}

export function listCrawlHistory(workspaceId: string, siteId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ crawls: SeoCrawl[]; total: number }>(`/api/seo/${workspaceId}/sites/${siteId}/crawls${qs(opts)}`);
}

export function startCrawl(workspaceId: string, siteId: string) {
  return api<{ crawl: SeoCrawl }>(`/api/seo/${workspaceId}/crawls`, {
    method: 'POST',
    body: JSON.stringify({ siteId }),
  });
}

export function cancelCrawl(workspaceId: string, crawlId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/crawls/${crawlId}/cancel`, { method: 'POST' });
}

export function listCrawlPages(workspaceId: string, crawlId: string, opts: { httpStatusClass?: string; indexable?: boolean; search?: string; limit?: number; offset?: number } = {}) {
  return api<{ pages: SeoPage[]; total: number }>(`/api/seo/${workspaceId}/crawls/${crawlId}/pages${qs(opts)}`);
}

export function listCrawlIssues(workspaceId: string, crawlId: string, opts: { severity?: string; category?: string; status?: string; limit?: number; offset?: number } = {}) {
  /** `checks_total`: how many checks a crawl's report runs, one per kind of issue. */
  return api<{ issues: SeoIssue[]; total: number; checks_total?: number }>(`/api/seo/${workspaceId}/crawls/${crawlId}/issues${qs(opts)}`);
}

export function listIssueAffectedUrls(workspaceId: string, crawlId: string, issueId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ urls: Array<{ url: string; page_id: string | null }>; total: number }>(`/api/seo/${workspaceId}/crawls/${crawlId}/issues/${issueId}/pages${qs(opts)}`);
}

export function listCrawlLinks(workspaceId: string, crawlId: string, opts: { external?: boolean; broken?: boolean; limit?: number; offset?: number } = {}) {
  return api<{ links: SeoLink[]; total: number }>(`/api/seo/${workspaceId}/crawls/${crawlId}/links${qs(opts)}`);
}

export function listCrawlSitemaps(workspaceId: string, crawlId: string) {
  return api<{ sitemaps: SeoSitemap[] }>(`/api/seo/${workspaceId}/crawls/${crawlId}/sitemaps`);
}

export interface SeoComparison {
  hasPrevious: boolean;
  previousCrawlId?: string;
  previousCrawledAt?: string;
  previousScore?: number | null;
  newIssues: Array<{ issue_type: string; title: string; severity: string }>;
  resolvedIssues: Array<{ issue_type: string; title: string; severity: string }>;
  persistentIssues: Array<{ issue_type: string; title: string; severity: string }>;
}

export function compareCrawl(workspaceId: string, crawlId: string) {
  return api<SeoComparison>(`/api/seo/${workspaceId}/crawls/${crawlId}/compare`);
}

export const TERMINAL_SEO_STATUSES: ReadonlySet<SeoJobStatus> = new Set(['completed', 'failed', 'cancelled']);

// ─── SEO Backlinks ─────────────────────────────────────────────────────

export interface SeoBacklinksLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_backlinks_max_per_scan: number;
    seo_backlinks_workspace_concurrent_scans: number;
    seo_backlinks_scan_frequency_hours: number;
    [key: string]: number;
  };
}

export interface SeoBacklinkScan {
  id: string;
  job_id: string;
  workspace_id: string;
  website_id: string;
  target_url: string;
  provider: string;
  max_backlinks: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  total_backlinks: number | null;
  referring_domains: number | null;
  dofollow_count: number | null;
  nofollow_count: number | null;
  new_backlinks: number | null;
  lost_backlinks: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface SeoBacklink {
  id: string;
  source_url: string;
  source_domain: string;
  target_url: string;
  anchor_text: string | null;
  is_dofollow: boolean;
  is_new: boolean;
  is_lost: boolean;
  page_rank: number | null;
  domain_rank: number | null;
  spam_score: number | null;
  first_seen: string | null;
  last_seen: string | null;
}

export function getBacklinksLimits(workspaceId: string) {
  return api<SeoBacklinksLimits>(`/api/seo/${workspaceId}/backlinks/limits`);
}

export function getLatestBacklinkScan(workspaceId: string, siteId: string) {
  return api<LatestRun<'scan', SeoBacklinkScan>>(`/api/seo/${workspaceId}/sites/${siteId}/backlink-scans/latest`);
}

export function listBacklinkScanHistory(workspaceId: string, siteId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ scans: SeoBacklinkScan[]; total: number }>(`/api/seo/${workspaceId}/sites/${siteId}/backlink-scans${qs(opts)}`);
}

export function startBacklinkScan(workspaceId: string, siteId: string) {
  return api<{ scan: SeoBacklinkScan }>(`/api/seo/${workspaceId}/backlink-scans`, {
    method: 'POST',
    body: JSON.stringify({ siteId }),
  });
}

export function getBacklinkScan(workspaceId: string, scanId: string) {
  return api<{ scan: SeoBacklinkScan }>(`/api/seo/${workspaceId}/backlink-scans/${scanId}`);
}

export function cancelBacklinkScan(workspaceId: string, scanId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/backlink-scans/${scanId}/cancel`, { method: 'POST' });
}

export function listBacklinks(workspaceId: string, scanId: string, opts: { dofollow?: boolean; isNew?: boolean; search?: string; limit?: number; offset?: number } = {}) {
  return api<{ backlinks: SeoBacklink[]; total: number }>(`/api/seo/${workspaceId}/backlink-scans/${scanId}/backlinks${qs(opts)}`);
}

// ─── SEO Keyword Research ──────────────────────────────────────────────

export interface SeoKeywordsLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_keywords_max_per_lookup: number;
    seo_keywords_workspace_concurrent_runs: number;
    seo_keywords_lookup_frequency_hours: number;
    [key: string]: number;
  };
}

export interface SeoKeywordRun {
  id: string;
  job_id: string;
  workspace_id: string;
  website_id: string;
  seed_keywords: string[];
  provider: string;
  max_keywords: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  total_keywords: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  started_at: string | null;
  finished_at: string | null;
}

export interface SeoKeywordResult {
  id: string;
  keyword: string;
  search_volume: number | null;
  cpc: number | null;
  competition: number | null;
  competition_level: 'low' | 'medium' | 'high' | null;
  difficulty: number | null;
  is_seed: boolean;
}

export function getKeywordsLimits(workspaceId: string) {
  return api<SeoKeywordsLimits>(`/api/seo/${workspaceId}/keywords/limits`);
}

export function getLatestKeywordRun(workspaceId: string, siteId: string) {
  return api<LatestRun<'run', SeoKeywordRun>>(`/api/seo/${workspaceId}/sites/${siteId}/keyword-runs/latest`);
}

export function listKeywordRunHistory(workspaceId: string, siteId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ runs: SeoKeywordRun[]; total: number }>(`/api/seo/${workspaceId}/sites/${siteId}/keyword-runs${qs(opts)}`);
}

export function startKeywordRun(workspaceId: string, siteId: string, seedKeywords: string[]) {
  return api<{ run: SeoKeywordRun }>(`/api/seo/${workspaceId}/keyword-runs`, {
    method: 'POST',
    body: JSON.stringify({ siteId, seedKeywords }),
  });
}

export function getKeywordRun(workspaceId: string, runId: string) {
  return api<{ run: SeoKeywordRun }>(`/api/seo/${workspaceId}/keyword-runs/${runId}`);
}

export function listKeywordResults(workspaceId: string, runId: string, opts: { search?: string; seedOnly?: boolean; limit?: number; offset?: number } = {}) {
  return api<{ results: SeoKeywordResult[]; total: number }>(`/api/seo/${workspaceId}/keyword-runs/${runId}/results${qs(opts)}`);
}

// ─── SEO Rank Tracking ──────────────────────────────────────────────────

export interface SeoRankTrackingLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_rank_tracking_max_keywords: number;
    seo_rank_tracking_check_frequency_hours: number;
    [key: string]: number;
  };
}

export interface SeoTrackedKeyword {
  id: string;
  keyword: string;
  device: 'desktop' | 'mobile';
  is_active: boolean;
  last_position: number | null;
  last_ranking_url: string | null;
  last_checked_at: string | null;
  next_check_at: string;
  created_at: string;
}

export interface SeoRankCheck {
  id: string;
  position: number | null;
  ranking_url: string | null;
  provider: string;
  checked_at: string;
}

export function getRankTrackingLimits(workspaceId: string) {
  return api<SeoRankTrackingLimits>(`/api/seo/${workspaceId}/rank-tracking/limits`);
}

export function listTrackedKeywords(workspaceId: string, siteId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ keywords: SeoTrackedKeyword[]; total: number }>(`/api/seo/${workspaceId}/sites/${siteId}/tracked-keywords${qs(opts)}`);
}

export function addTrackedKeyword(workspaceId: string, siteId: string, keyword: string, device?: 'desktop' | 'mobile') {
  return api<{ keyword: SeoTrackedKeyword }>(`/api/seo/${workspaceId}/tracked-keywords`, {
    method: 'POST',
    body: JSON.stringify({ siteId, keyword, device }),
  });
}

export function removeTrackedKeyword(workspaceId: string, keywordId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/tracked-keywords/${keywordId}`, { method: 'DELETE' });
}

export function checkTrackedKeywordNow(workspaceId: string, keywordId: string) {
  return api<{ keyword: SeoTrackedKeyword }>(`/api/seo/${workspaceId}/tracked-keywords/${keywordId}/check`, { method: 'POST' });
}

export function listRankChecks(workspaceId: string, keywordId: string, opts: { limit?: number } = {}) {
  return api<{ checks: SeoRankCheck[] }>(`/api/seo/${workspaceId}/tracked-keywords/${keywordId}/checks${qs(opts)}`);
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
  distribution: { top3: number; top10: number; top50: number; top100: number; notRanked: number; /** Absent from an older server. */ notChecked?: number };
  improved: number;
  declined: number;
  unchanged: number;
  topMovers: RankTrackingMover[];
}

export function getRankTrackingOverview(workspaceId: string, siteId: string) {
  return api<RankTrackingOverviewStats>(`/api/seo/${workspaceId}/sites/${siteId}/rank-tracking/overview`);
}

export interface RankTrackingLandscapePoint {
  date: string;
  avgPosition: number | null;
  keywordsChecked: number;
  top10Count: number;
}

export function getRankTrackingLandscape(workspaceId: string, siteId: string, opts: { days?: number } = {}) {
  return api<{ points: RankTrackingLandscapePoint[] }>(`/api/seo/${workspaceId}/sites/${siteId}/rank-tracking/landscape${qs(opts)}`);
}

export interface RankTrackingCompetitorRow {
  domain: string;
  sharedKeywordCount: number;
  avgPosition: number;
  bestPosition: number;
  keywords: string[];
}

export function getRankTrackingCompetitors(workspaceId: string, siteId: string) {
  return api<{ rows: RankTrackingCompetitorRow[] }>(`/api/seo/${workspaceId}/sites/${siteId}/rank-tracking/competitors`);
}

export interface SeoPerformanceLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_performance_max_pages_per_audit: number;
    seo_performance_audit_frequency_hours: number;
    [key: string]: number;
  };
}

export interface SeoPerformanceAudit {
  id: string;
  crawl_id: string;
  provider: string;
  max_pages: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  pages_audited: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SeoPerformanceResult {
  id: string;
  url: string;
  status: 'pending' | 'completed' | 'unavailable';
  performance_score: number | null;
  accessibility_score: number | null;
  best_practices_score: number | null;
  seo_score: number | null;
  lcp_ms: number | null;
  cls: number | null;
  inp_ms: number | null;
  fcp_ms: number | null;
  tbt_ms: number | null;
}

export function getPerformanceLimits(workspaceId: string) {
  return api<SeoPerformanceLimits>(`/api/seo/${workspaceId}/performance/limits`);
}

export function getLatestPerformanceAudit(workspaceId: string, crawlId: string) {
  // `ofAnotherCrawl`: this crawl was not measured yet; the site's last completed audit and when the crawl it measured began.
  return api<LatestRun<'audit', SeoPerformanceAudit> & { ofAnotherCrawl?: (SeoPerformanceAudit & { crawl_created_at: string }) | null }>(`/api/seo/${workspaceId}/crawls/${crawlId}/performance-audits/latest`);
}

export function startPerformanceAudit(workspaceId: string, crawlId: string) {
  return api<{ audit: SeoPerformanceAudit }>(`/api/seo/${workspaceId}/crawls/${crawlId}/performance-audits`, { method: 'POST' });
}

export function getPerformanceAudit(workspaceId: string, auditId: string) {
  return api<{ audit: SeoPerformanceAudit }>(`/api/seo/${workspaceId}/performance-audits/${auditId}`);
}

export function listPerformanceResults(workspaceId: string, auditId: string) {
  return api<{ results: SeoPerformanceResult[] }>(`/api/seo/${workspaceId}/performance-audits/${auditId}/results`);
}

// ─── GSC Insights ──────────────────────────────────────────────────────
// Unlike the four modules above, GSC has no crawl/scan/run — a workspace
// connects its own Google account (OAuth), links a Search Console
// property, and every view below just queries that property's Search
// Analytics data live (cached briefly server-side).

export interface SeoGscLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_gsc_max_properties: number;
    seo_gsc_sync_frequency_hours: number;
    [key: string]: number;
  };
  platformConfigured: boolean;
}

export interface SeoGscConnection {
  connected: boolean;
  googleAccountEmail: string | null;
  status: 'active' | 'revoked' | 'error' | null;
  lastError: string | null;
  connectedAt: string | null;
}

export interface SeoGscProperty {
  id: string;
  siteUrl: string;
  permissionLevel: string | null;
  isPrimary: boolean;
  websiteId: string | null;
  createdAt: string;
}

export interface SeoGscAvailableSite {
  siteUrl: string;
  permissionLevel: string | null;
}

export type SeoGscDimension = 'query' | 'page' | 'device' | 'country' | 'date' | 'searchAppearance';

export interface SeoGscSearchAnalyticsRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}

export interface SeoGscSearchAnalyticsResult {
  rows: SeoGscSearchAnalyticsRow[];
  responseAggregationType: string | null;
  cached: boolean;
  fetchedAt: string;
}

export function getGscLimits(workspaceId: string) {
  return api<SeoGscLimits>(`/api/seo/${workspaceId}/gsc/limits`);
}

export function getGscConnection(workspaceId: string) {
  return api<{ connection: SeoGscConnection; platformConfigured: boolean }>(`/api/seo/${workspaceId}/gsc/connection`);
}

export function startGscOAuth(workspaceId: string) {
  return api<{ url: string }>(`/api/seo/${workspaceId}/gsc/oauth/start`, { method: 'POST' });
}

/**
 * Finishes a connect after Google's consent: the server's callback hands the
 * code and state to the page, and the connect completes with the signed-in
 * member's session, for the member who started it only.
 */
export function completeGscOAuth(workspaceId: string, state: string, code: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/gsc/oauth/complete`, {
    method: 'POST',
    body: JSON.stringify({ state, code }),
  });
}

export function disconnectGsc(workspaceId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/gsc/disconnect`, { method: 'POST' });
}

export function listGscProperties(workspaceId: string) {
  return api<{ properties: SeoGscProperty[] }>(`/api/seo/${workspaceId}/gsc/properties`);
}

export function listGscAvailableSites(workspaceId: string) {
  return api<{ sites: SeoGscAvailableSite[] }>(`/api/seo/${workspaceId}/gsc/available-sites`);
}

/** With `replacePropertyId`, the site takes that linked property's place, also on a full plan. */
export function linkGscProperty(workspaceId: string, siteUrl: string, websiteId?: string, replacePropertyId?: string) {
  return api<{ property: SeoGscProperty }>(`/api/seo/${workspaceId}/gsc/properties`, {
    method: 'POST',
    body: JSON.stringify({ siteUrl, websiteId, replacePropertyId }),
  });
}

export function unlinkGscProperty(workspaceId: string, propertyId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/gsc/properties/${propertyId}`, { method: 'DELETE' });
}

export function setPrimaryGscProperty(workspaceId: string, propertyId: string) {
  return api<{ ok: boolean }>(`/api/seo/${workspaceId}/gsc/properties/${propertyId}/primary`, { method: 'POST' });
}

// ─── Site Explorer (arbitrary/competitor domains) ─────────────────────────
// No siteId anywhere below — every call takes a raw `domain` string. This is
// the ONLY SEO surface that operates on a domain the workspace never
// registered in workspace_domains.

export interface SeoExplorerLimits {
  planSlug: string | null;
  planName: string | null;
  /** The keys of `limits` the plan does not limit; their number is the most the platform does. */
  unlimited?: string[];
  limits: {
    seo_explorer_max_backlinks_per_scan: number;
    seo_explorer_max_keywords_per_scan: number;
    seo_explorer_workspace_concurrent_scans: number;
    seo_explorer_scan_frequency_hours: number;
    [key: string]: number;
  };
}

export interface SeoExplorerHistoryEntry {
  domain: string;
  lastLookedUpAt: string;
}

export interface SeoExplorerBacklinkScan {
  id: string;
  target_domain: string;
  target_url: string;
  provider: string;
  max_backlinks: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  total_backlinks: number | null;
  referring_domains: number | null;
  dofollow_count: number | null;
  nofollow_count: number | null;
  new_backlinks: number | null;
  lost_backlinks: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SeoExplorerBacklink {
  id: string;
  source_url: string;
  source_domain: string;
  target_url: string;
  anchor_text: string | null;
  is_dofollow: boolean;
  is_new: boolean;
  is_lost: boolean;
  page_rank: number | null;
  domain_rank: number | null;
  spam_score: number | null;
  first_seen: string | null;
  last_seen: string | null;
}

export interface SeoExplorerKeywordScan {
  id: string;
  target_domain: string;
  provider: string;
  max_keywords: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  total_keywords: number | null;
  total_traffic_estimate: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SeoExplorerKeyword {
  id: string;
  keyword: string;
  search_volume: number | null;
  cpc: number | null;
  competition: number | null;
  position: number | null;
  ranking_url: string | null;
  traffic_estimate: number | null;
}

export function getExplorerLimits(workspaceId: string) {
  return api<SeoExplorerLimits>(`/api/seo/${workspaceId}/explorer/limits`);
}

export function getExplorerHistory(workspaceId: string) {
  return api<{ history: SeoExplorerHistoryEntry[] }>(`/api/seo/${workspaceId}/explorer/history`);
}

export function getLatestExplorerBacklinkScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerBacklinkScan | null; completed?: SeoExplorerBacklinkScan | null }>(`/api/seo/${workspaceId}/explorer/backlink-scans/latest${qs({ domain })}`);
}

export function startExplorerBacklinkScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerBacklinkScan }>(`/api/seo/${workspaceId}/explorer/backlink-scans`, {
    method: 'POST',
    body: JSON.stringify({ domain }),
  });
}

export function getExplorerBacklinkScan(workspaceId: string, scanId: string) {
  return api<{ scan: SeoExplorerBacklinkScan }>(`/api/seo/${workspaceId}/explorer/backlink-scans/${scanId}`);
}

export function listExplorerBacklinks(workspaceId: string, scanId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ backlinks: SeoExplorerBacklink[]; total: number }>(`/api/seo/${workspaceId}/explorer/backlink-scans/${scanId}/backlinks${qs(opts)}`);
}

export interface SeoExplorerReferringDomain {
  domain: string;
  backlinkCount: number;
  dofollowCount: number;
  topDomainRank: number | null;
}

export function listExplorerReferringDomains(workspaceId: string, scanId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ rows: SeoExplorerReferringDomain[]; total: number }>(`/api/seo/${workspaceId}/explorer/backlink-scans/${scanId}/referring-domains${qs(opts)}`);
}

export interface SeoExplorerTopPage {
  url: string;
  backlinkCount: number;
  referringDomainCount: number;
  topPageRank: number | null;
}

export function listExplorerTopPages(workspaceId: string, scanId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ rows: SeoExplorerTopPage[]; total: number }>(`/api/seo/${workspaceId}/explorer/backlink-scans/${scanId}/top-pages${qs(opts)}`);
}

export function getLatestExplorerKeywordScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerKeywordScan | null; completed?: SeoExplorerKeywordScan | null }>(`/api/seo/${workspaceId}/explorer/keyword-scans/latest${qs({ domain })}`);
}

export function startExplorerKeywordScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerKeywordScan }>(`/api/seo/${workspaceId}/explorer/keyword-scans`, {
    method: 'POST',
    body: JSON.stringify({ domain }),
  });
}

export function getExplorerKeywordScan(workspaceId: string, scanId: string) {
  return api<{ scan: SeoExplorerKeywordScan }>(`/api/seo/${workspaceId}/explorer/keyword-scans/${scanId}`);
}

export function listExplorerKeywords(workspaceId: string, scanId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ results: SeoExplorerKeyword[]; total: number }>(`/api/seo/${workspaceId}/explorer/keyword-scans/${scanId}/keywords${qs(opts)}`);
}

export interface SeoExplorerCompetitorScan {
  id: string;
  target_domain: string;
  provider: string;
  max_domains: number;
  status: SeoJobStatus;
  progress: number;
  progress_stage: string | null;
  total_domains: number | null;
  error_message: string | null;
  error_category: string | null;
  created_at: string;
  finished_at: string | null;
}

export interface SeoExplorerCompetitor {
  id: string;
  domain: string;
  avg_position: number | null;
  intersections: number | null;
  traffic_estimate: number | null;
}

export function getLatestExplorerCompetitorScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerCompetitorScan | null; completed?: SeoExplorerCompetitorScan | null }>(`/api/seo/${workspaceId}/explorer/competitor-scans/latest${qs({ domain })}`);
}

export function startExplorerCompetitorScan(workspaceId: string, domain: string) {
  return api<{ scan: SeoExplorerCompetitorScan }>(`/api/seo/${workspaceId}/explorer/competitor-scans`, {
    method: 'POST',
    body: JSON.stringify({ domain }),
  });
}

export function getExplorerCompetitorScan(workspaceId: string, scanId: string) {
  return api<{ scan: SeoExplorerCompetitorScan }>(`/api/seo/${workspaceId}/explorer/competitor-scans/${scanId}`);
}

export function listExplorerCompetitors(workspaceId: string, scanId: string, opts: { limit?: number; offset?: number } = {}) {
  return api<{ results: SeoExplorerCompetitor[]; total: number }>(`/api/seo/${workspaceId}/explorer/competitor-scans/${scanId}/competitors${qs(opts)}`);
}

export function queryGscSearchAnalytics(
  workspaceId: string,
  propertyId: string,
  params: { startDate: string; endDate: string; dimensions: SeoGscDimension[]; rowLimit?: number; forceRefresh?: boolean },
) {
  return api<SeoGscSearchAnalyticsResult>(`/api/seo/${workspaceId}/gsc/properties/${propertyId}/search-analytics`, {
    method: 'POST',
    body: JSON.stringify(params),
  });
}

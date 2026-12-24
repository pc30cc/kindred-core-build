/**
 * SEO crawl worker — polls `background_jobs` for SEVEN job types and
 * dispatches each to its own processor, all in one poller/one process:
 *   - `seo_crawl` — runs the crawl, normalizes results, evaluates SEO
 *     rules, computes the score, finalizes `seo_crawls`.
 *   - `seo_backlink_scan` — calls the pluggable backlinks provider,
 *     finalizes `seo_backlink_scans` (worker/seo-backlinks/processScan.ts).
 *   - `seo_keyword_research` — calls the pluggable keyword-data provider,
 *     finalizes `seo_keyword_research_runs` (worker/seo-keywords/processRun.ts).
 *   - `seo_performance_audit` — calls the pluggable performance provider once
 *     per selected page, finalizes `seo_performance_audits`
 *     (worker/seo-performance/processAudit.ts).
 *   - `seo_explorer_backlink_scan` / `seo_explorer_keyword_scan` /
 *     `seo_explorer_competitor_scan` — Site Explorer's arbitrary-domain
 *     lookups (worker/seo-explorer/process{BacklinkScan,KeywordScan,CompetitorScan}.ts).
 * Backlink scans and keyword lookups are a single vendor HTTP call, and a
 * performance audit is a small bounded batch of them — all far lighter than
 * a multi-page crawl, so they share this worker rather than needing their
 * own container. (Rank Tracking has no job type at all — it's a ticker, see
 * server/services/seo/rankTrackingTicker.ts.)
 *
 * Deployment: one Coolify service built from the SAME shared Dockerfile.worker
 * image as every other worker kind, with WORKER_KIND=seo-crawler. No public
 * port, no HTTP healthcheck — see docs/SEO_AUDIT.md for the full deployment
 * contract (env vars, resource limits, graceful shutdown).
 *
 * SECRETS: this process only ever needs SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY
 * (same as every other worker) — it never receives platform secrets it
 * doesn't use. Core (the Express API) remains the actual authorization
 * boundary; this worker trusts the `seo_crawls`/`seo_backlink_scans` row it
 * claims because Core is the only thing that ever creates one.
 */
import { randomUUID } from 'node:crypto';
import { loadConfig } from '../../server/config.js';
import { claimNextJob, heartbeatJob, completeJob, failJob, acknowledgeJobCancel } from '../../server/services/jobs/queue.js';
import { keepLease } from '../../server/services/jobs/lease.js';
import type { BackgroundJob } from '../../server/services/jobs/types.js';
import { getServiceClient } from '../../server/supabase.js';
import { crawlSite } from '../../server/services/seo/crawler/crawlSite.js';
import { SiteUnreadableError } from '../../server/services/seo/crawler/unreadableSite.js';
import { finalizeLinkGraph } from '../../server/services/seo/crawler/linkGraph.js';
import { finalizeCrawlUrlModel } from '../../server/services/seo/urlRepository.js';
import { finalizeCanonicalLinkGraph, persistCrawlSummary, getCrawlLinks, legacyWritesEnabled } from '../../server/services/seo/canonicalRepository.js';
import { mustSucceed } from '../../server/services/seo/everyRow.js';
import { storable } from '../../server/services/seo/storable.js';
import { evaluateAndPersistIssues } from '../../server/services/seo/rules/engine.js';
import { computeSeoScore } from '../../server/services/seo/scoring/score.js';
import type { SeoCrawlLimits } from '../../server/services/seo/limits.js';
import type { SeoCrawlRow } from '../../server/services/seo/crawlService.js';
import { processBacklinkScan, classifyBacklinkScanError } from '../seo-backlinks/processScan.js';
import type { SeoBacklinkScanRow } from '../../server/services/seo/backlinkService.js';
import { processKeywordResearchRun, classifyKeywordRunError } from '../seo-keywords/processRun.js';
import type { SeoKeywordResearchRunRow } from '../../server/services/seo/keywordResearchService.js';
import { processPerformanceAudit, classifyPerformanceAuditError } from '../seo-performance/processAudit.js';
import type { SeoPerformanceAuditRow } from '../../server/services/seo/performanceAuditService.js';
import { processExplorerBacklinkScan, classifyExplorerBacklinkScanError } from '../seo-explorer/processBacklinkScan.js';
import { processExplorerKeywordScan, classifyExplorerKeywordScanError } from '../seo-explorer/processKeywordScan.js';
import { processExplorerCompetitorScan, classifyExplorerCompetitorScanError } from '../seo-explorer/processCompetitorScan.js';
import type { SeoExplorerBacklinkScanRow, SeoExplorerKeywordScanRow, SeoExplorerCompetitorScanRow } from '../../server/services/seo/siteExplorerService.js';
import { IdleBackoff, IdleIntervalSkipper, intFromEnv } from '../../server/services/jobs/idleBackoff.js';

const POLL_INTERVAL_MS = intFromEnv(process.env.SEO_WORKER_INTERVAL_MS || process.env.WORKER_INTERVAL_MS, 5000, 1000, 60_000);
/** Ceiling for the idle poll: how long a new job may wait after a quiet spell. */
const MAX_IDLE_POLL_MS = intFromEnv(process.env.SEO_WORKER_MAX_IDLE_POLL_MS, 30_000, POLL_INTERVAL_MS, 300_000);
// NaN here made every claim's lock expiry an Invalid Date, which throws.
const LOCK_TTL_SECONDS = intFromEnv(process.env.SEO_WORKER_LOCK_TTL_SECONDS, 120, 30, 3600);
const WORKER_ID = process.env.WORKER_ID || `seo-crawler-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
/**
 * Jobs this process runs at once. The interval claims a new job while earlier
 * ones still run; without a ceiling a burst of queued crawls all ran in one
 * process over a 3-connection pool, their heartbeats queued behind each
 * other's queries and their 120 s leases lapsed (server/services/jobs/inFlight.ts).
 */
const MAX_CONCURRENT_JOBS = intFromEnv(process.env.SEO_WORKER_MAX_CONCURRENT, 2, 1, 10);
/** The kinds of job this worker takes, each with the table of its runs. */
const RUN_TABLES: Record<string, string> = {
  seo_crawl: 'seo_crawls',
  seo_backlink_scan: 'seo_backlink_scans',
  seo_keyword_research: 'seo_keyword_research_runs',
  seo_performance_audit: 'seo_performance_audits',
  seo_explorer_backlink_scan: 'seo_explorer_backlink_scans',
  seo_explorer_keyword_scan: 'seo_explorer_keyword_scans',
  seo_explorer_competitor_scan: 'seo_explorer_competitor_scans',
};
const JOB_TYPES = Object.keys(RUN_TABLES);

function log(event: string, data: Record<string, unknown> = {}) {
  try { console.log(`[seo-crawler-worker] ${event}`, JSON.stringify(data)); }
  catch { console.log(`[seo-crawler-worker] ${event}`); }
}

/** Normalizes any thrown/returned failure into the fixed observability categories. */
function classifyError(err: unknown): { category: string; message: string; retryable: boolean } {
  const message = (err as Error)?.message || String(err) || 'unknown_error';
  if (err instanceof SiteUnreadableError) return { category: err.category, message, retryable: err.retryable };
  if (message.includes('site_not_found') || message.includes('invalid_site_domain')) {
    return { category: 'invalid_target', message, retryable: false };
  }
  if (message.includes('blocked_host') || message.includes('unsafe_url')) {
    return { category: 'blocked_target', message, retryable: false };
  }
  if (message.includes('dns_failure')) return { category: 'dns_failure', message, retryable: true };
  if (message.includes('timeout')) return { category: 'timeout', message, retryable: true };
  if (message.includes('ECONNREFUSED') || message.includes('fetch_error')) return { category: 'connection_failure', message, retryable: true };
  return { category: 'internal_error', message, retryable: true };
}

export async function processCrawl(config: ReturnType<typeof loadConfig>, jobId: string, crawl: SeoCrawlRow, workerId = WORKER_ID): Promise<void> {
  const sb = getServiceClient(config);
  // This attempt's own start: the row was loaded before it had one, and on a
  // retry it holds the first attempt's.
  const startedAt = new Date();
  const store = async (patch: Record<string, unknown>) => {
    const { error } = await sb.from('seo_crawls').update(storable(patch)).eq('id', crawl.id);
    mustSucceed('seo_crawls', error);
  };
  await store({
    status: 'running', started_at: startedAt.toISOString(), progress_stage: 'preparing',
    error_message: null, error_category: null, finished_at: null,
  });

  /** Another worker that took the job over writes these results; this run stops. */
  const reachStage = async (progress: number, progressStage: string) => {
    const beat = await heartbeatJob(config, { jobId, workerId, lockTtlSeconds: LOCK_TTL_SECONDS, progress, progressStage, status: 'processing', run: { table: 'seo_crawls', id: crawl.id } });
    if (beat.leaseLost) throw new Error('lease_lost');
  };

  const limits = crawl.limits as unknown as SeoCrawlLimits;
  const result = await crawlSite({
    config,
    crawlId: crawl.id,
    workspaceId: crawl.workspace_id,
    websiteId: crawl.website_id,
    canonicalUrl: crawl.canonical_url,
    userAgent: crawl.user_agent,
    respectRobots: crawl.respect_robots,
    limits,
    jobId,
    workerId,
  });

  await store({
    pages_discovered: result.pagesDiscovered,
    pages_crawled: result.pagesCrawled,
    pages_failed: result.pagesFailed,
    pages_skipped: result.pagesSkipped,
    robots_summary: result.robotsSummary,
    sitemap_summary: result.sitemapSummary,
    truncated_by: result.truncatedBy,
  });

  if (result.cancelled) {
    await store({ status: 'cancelled', finished_at: new Date().toISOString(), progress_stage: 'cancelled' });
    await acknowledgeJobCancel(config, jobId, workerId);
    log('crawl cancelled', { crawlId: crawl.id, jobId });
    return;
  }

  // No page was read: there is nothing to score, and the pages this site had
  // are not gone.
  if (result.pagesCrawled === 0) throw new SiteUnreadableError(result.firstFailure ?? result.truncatedBy ?? 'fetch_failed');

  await reachStage(92, 'analyzing');
  // Canonical link graph is authoritative; the legacy finalizer only runs when
  // legacy duplicate writes were deliberately re-enabled as a rollback lever.
  await finalizeCanonicalLinkGraph(config, { crawlId: crawl.id, workspaceId: crawl.workspace_id, siteId: crawl.website_id, startUrl: result.startUrl });
  if (legacyWritesEnabled()) await finalizeLinkGraph(config, crawl.id);
  // Canonical URL model: flag URLs that were active for this site but absent
  // from this crawl as `removed` (never deletes the canonical seo_urls row).
  // Only a crawl of the whole site knows: after one a limit cut short, a page
  // may just not have been reached.
  if (result.truncatedBy === null) {
    await finalizeCrawlUrlModel(config, { crawlId: crawl.id, workspaceId: crawl.workspace_id, siteId: crawl.website_id });
  }

  await reachStage(95, 'calculating_score');
  const evalResult = await evaluateAndPersistIssues(config, {
    crawlId: crawl.id,
    workspaceId: crawl.workspace_id,
    websiteId: crawl.website_id,
    crawlCreatedAt: crawl.created_at,
    sitemapSampleUrls: (result.sitemapSummary as unknown as { sampleUrls?: string[] }).sampleUrls || [],
    crawledButMissingFromSitemapCount: result.sitemapSummary.crawledButMissingFromSitemap,
    sitemapUrlsNotCrawledCount: result.sitemapSummary.sitemapUrlsNotCrawled,
  });

  const scoreResult = computeSeoScore(evalResult.scoreInputIssues as Parameters<typeof computeSeoScore>[0], evalResult.totalPages);

  await reachStage(99, 'saving');
  // Compact per-crawl summary: survives detail pruning and powers history.
  const edges = await getCrawlLinks(config, { crawlId: crawl.id, workspaceId: crawl.workspace_id, siteId: crawl.website_id });
  await persistCrawlSummary(config, {
    crawlId: crawl.id,
    workspaceId: crawl.workspace_id,
    siteId: crawl.website_id,
    urlsDiscovered: result.pagesDiscovered,
    urlsCrawled: result.pagesCrawled,
    urlsFailed: result.pagesFailed,
    internalLinks: edges.filter((e) => !e.isExternal).length,
    externalLinks: edges.filter((e) => e.isExternal).length,
    issueCounts: { total: evalResult.issueCount },
    durationMs: Date.now() - startedAt.getTime(),
  });

  // Only now: an audit is completed once all of it is stored.
  await store({
    status: 'completed',
    progress: 100,
    progress_stage: 'completed',
    score: scoreResult.score,
    score_version: scoreResult.scoreVersion,
    score_breakdown: { totalPenalty: scoreResult.totalPenalty, entries: scoreResult.breakdown },
    finished_at: new Date().toISOString(),
  });

  await completeJob(config, { jobId, workerId });
  log('crawl completed', { crawlId: crawl.id, jobId, score: scoreResult.score, pagesCrawled: result.pagesCrawled, issues: evalResult.issueCount });
}

/**
 * False when this worker no longer held the job's lease (another worker
 * reclaimed it after it lapsed): that worker owns the domain row now, so the
 * failure is not written onto it. A job already terminal (cancelled, failed)
 * still gets its domain row closed, as before.
 */
function ownedFailure(r: { updated: boolean; finalStatus?: string }): boolean {
  return r.updated || r.finalStatus !== undefined;
}

/**
 * What the row people see says after a failed attempt. A job that is queued
 * again is not over: its row waits with it, without an error, and the page
 * keeps following it. Only the last attempt's failure is a failure.
 */
async function recordFailedAttempt(
  sb: ReturnType<typeof getServiceClient>,
  table: string,
  jobId: string,
  jobStatus: string | undefined,
  error: { category: string; message: string },
): Promise<void> {
  const row = jobStatus === 'queued'
    ? { status: 'queued', progress: 0, progress_stage: null, error_message: null, error_category: null, finished_at: null }
    : { status: 'failed', error_message: error.message.slice(0, 1000), error_category: error.category, finished_at: new Date().toISOString() };
  await sb.from(table).update(row).eq('job_id', jobId).in('status', ['queued', 'running', 'processing']);
}

/**
 * The row a job works on. Null when there is none to work on now, the job
 * being dealt with: it has no row, or the read failed, which says nothing of
 * the row, so the job is queued again and its row waits with it.
 */
async function runRow<T>(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, table: string, jobId: string, workerId: string): Promise<T | null> {
  const { data, error } = await sb.from(table).select('*').eq('job_id', jobId).maybeSingle();
  if (data) return data as T;
  const message = error ? `seo_storage_failed: ${table}: ${error.message}` : `${table}_row_missing`;
  const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: 'internal_error', retryable: !!error, workerId });
  if (error && ownedFailure(failed)) await recordFailedAttempt(sb, table, jobId, failed.finalStatus, { category: 'internal_error', message });
  return null;
}

/** The pages an audit that failed did not get to. */
async function closePendingPages(sb: ReturnType<typeof getServiceClient>, auditId: string): Promise<void> {
  await sb.from('seo_performance_results').update({ status: 'unavailable' }).eq('audit_id', auditId).eq('status', 'pending');
}

/**
 * Closes the run of a job the queue gave up: the workers that had it died
 * without writing how it ended, and an open run takes one of the workspace's
 * places.
 */
async function closeGivenUpRun(sb: ReturnType<typeof getServiceClient>, job: BackgroundJob): Promise<void> {
  const table = RUN_TABLES[job.job_type];
  log('job given up', { jobId: job.id, jobType: job.job_type, attempts: job.attempts });
  await recordFailedAttempt(sb, table, job.id, job.status, { category: 'internal_error', message: job.error_message || 'max_attempts_exceeded' });
  if (table !== 'seo_performance_audits') return;
  const { data: audit } = await sb.from(table).select('id').eq('job_id', job.id).maybeSingle();
  if (audit) await closePendingPages(sb, (audit as { id: string }).id);
}

let shuttingDown = false;
let inFlight = 0;

async function tickCrawl(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const crawl = await runRow<SeoCrawlRow>(config, sb, 'seo_crawls', jobId, workerId);
  if (!crawl) return;
  try {
    await processCrawl(config, jobId, crawl, workerId);
  } catch (err) {
    const { category, message, retryable } = classifyError(err);
    log('crawl failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_crawls', jobId, failed.finalStatus, { category, message });
  }
}

async function tickBacklinkScan(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const scan = await runRow<SeoBacklinkScanRow>(config, sb, 'seo_backlink_scans', jobId, workerId);
  if (!scan) return;
  try {
    await processBacklinkScan(config, jobId, scan, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyBacklinkScanError(err);
    log('backlink scan failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_backlink_scans', jobId, failed.finalStatus, { category, message });
  }
}

async function tickKeywordResearch(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const run = await runRow<SeoKeywordResearchRunRow>(config, sb, 'seo_keyword_research_runs', jobId, workerId);
  if (!run) return;
  try {
    await processKeywordResearchRun(config, jobId, run, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyKeywordRunError(err);
    log('keyword research failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_keyword_research_runs', jobId, failed.finalStatus, { category, message });
  }
}

async function tickPerformanceAudit(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const audit = await runRow<SeoPerformanceAuditRow>(config, sb, 'seo_performance_audits', jobId, workerId);
  if (!audit) return;
  try {
    await processPerformanceAudit(config, jobId, audit, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyPerformanceAuditError(err);
    log('performance audit failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_performance_audits', jobId, failed.finalStatus, { category, message });
    // A job that is queued again still has these pages to audit.
    if (failed.finalStatus !== 'queued') await closePendingPages(sb, audit.id);
  }
}

async function tickExplorerBacklinkScan(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const scan = await runRow<SeoExplorerBacklinkScanRow>(config, sb, 'seo_explorer_backlink_scans', jobId, workerId);
  if (!scan) return;
  try {
    await processExplorerBacklinkScan(config, jobId, scan, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyExplorerBacklinkScanError(err);
    log('explorer backlink scan failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_explorer_backlink_scans', jobId, failed.finalStatus, { category, message });
  }
}

async function tickExplorerKeywordScan(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const scan = await runRow<SeoExplorerKeywordScanRow>(config, sb, 'seo_explorer_keyword_scans', jobId, workerId);
  if (!scan) return;
  try {
    await processExplorerKeywordScan(config, jobId, scan, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyExplorerKeywordScanError(err);
    log('explorer keyword scan failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_explorer_keyword_scans', jobId, failed.finalStatus, { category, message });
  }
}

async function tickExplorerCompetitorScan(config: ReturnType<typeof loadConfig>, sb: ReturnType<typeof getServiceClient>, jobId: string, workerId: string): Promise<void> {
  const scan = await runRow<SeoExplorerCompetitorScanRow>(config, sb, 'seo_explorer_competitor_scans', jobId, workerId);
  if (!scan) return;
  try {
    await processExplorerCompetitorScan(config, jobId, scan, workerId, LOCK_TTL_SECONDS);
  } catch (err) {
    const { category, message, retryable } = classifyExplorerCompetitorScanError(err);
    log('explorer competitor scan failed', { jobId, category, message });
    const failed = await failJob(config, { jobId, errorMessage: message, errorCategory: category, retryable, workerId });
    if (!ownedFailure(failed)) return;
    await recordFailedAttempt(sb, 'seo_explorer_competitor_scans', jobId, failed.finalStatus, { category, message });
  }
}

/** One poll of the SEO queue. Resolves true when a job was claimed. */
export async function tick(config: ReturnType<typeof loadConfig>): Promise<boolean> {
  if (shuttingDown) return false;
  // Every slot busy: counts as work, so the poll does not back off meanwhile.
  if (inFlight >= MAX_CONCURRENT_JOBS) return true;
  const sb = getServiceClient(config);
  // The slot is taken before the claim, so two intervals cannot both pass the
  // check while one claim is still in flight.
  inFlight++;
  // An id per claim, not per process: the same process may claim the job again.
  const workerId = `${WORKER_ID}:${randomUUID()}`;
  let job: Awaited<ReturnType<typeof claimNextJob>>;
  try {
    job = await claimNextJob(config, {
      jobTypes: JOB_TYPES, workerId, lockTtlSeconds: LOCK_TTL_SECONDS,
      onGivenUp: (givenUp) => closeGivenUpRun(sb, givenUp),
    });
  } catch (err) {
    inFlight--;
    throw err;
  }
  if (!job) {
    inFlight--;
    return false;
  }

  const letGo = keepLease(config, { jobId: job.id, workerId, lockTtlSeconds: LOCK_TTL_SECONDS });
  try {
    if (job.job_type === 'seo_backlink_scan') await tickBacklinkScan(config, sb, job.id, workerId);
    else if (job.job_type === 'seo_keyword_research') await tickKeywordResearch(config, sb, job.id, workerId);
    else if (job.job_type === 'seo_performance_audit') await tickPerformanceAudit(config, sb, job.id, workerId);
    else if (job.job_type === 'seo_explorer_backlink_scan') await tickExplorerBacklinkScan(config, sb, job.id, workerId);
    else if (job.job_type === 'seo_explorer_keyword_scan') await tickExplorerKeywordScan(config, sb, job.id, workerId);
    else if (job.job_type === 'seo_explorer_competitor_scan') await tickExplorerCompetitorScan(config, sb, job.id, workerId);
    else await tickCrawl(config, sb, job.id, workerId);
  } finally {
    letGo();
    inFlight--;
  }
  return true;
}

let started = false;
let timer: NodeJS.Timeout | null = null;

export function startSeoCrawlerWorker(): void {
  if (started) return;
  started = true;
  const config = loadConfig();
  log('started', { workerId: WORKER_ID, pollIntervalMs: POLL_INTERVAL_MS, maxIdlePollMs: MAX_IDLE_POLL_MS, maxConcurrentJobs: MAX_CONCURRENT_JOBS });

  // setInterval, not a self-rescheduling timeout: a crawl runs for minutes
  // inside tick() while the next interval still claims the next queued job.
  // Only an idle queue eases off, skipping a growing number of intervals up
  // to MAX_IDLE_POLL_MS; any claimed job resets it.
  const idle = new IdleIntervalSkipper(
    POLL_INTERVAL_MS,
    new IdleBackoff({ busyMs: POLL_INTERVAL_MS, idleMs: POLL_INTERVAL_MS, maxIdleMs: MAX_IDLE_POLL_MS }),
  );
  const run = () => {
    if (idle.skip()) return;
    void tick(config)
      .catch((e) => {
        log('tick error', { error: (e as Error)?.message });
        return false;
      })
      .then((found) => idle.record(found));
  };
  run();
  timer = setInterval(run, POLL_INTERVAL_MS);

  const shutdown = async (signal: string) => {
    log('shutdown requested', { signal, inFlight });
    shuttingDown = true;
    if (timer) clearInterval(timer);
    const deadline = Date.now() + 30_000;
    while (inFlight > 0 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 500));
    }
    log('shutdown complete', { inFlight });
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
}

const isMain = (() => {
  try {
    const u = new URL(import.meta.url);
    return process.argv[1] && u.pathname.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() || '');
  } catch { return false; }
})();
if (isMain) startSeoCrawlerWorker();

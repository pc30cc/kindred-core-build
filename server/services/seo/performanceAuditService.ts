/**
 * SEO Performance Auditing — business logic. Owns `seo_performance_audits`
 * and `seo_performance_results`; mirrors server/services/seo/backlinkService.ts's
 * shape (resolve crawl → resolve limits → select candidate pages → start
 * the audit with its background_jobs row in one step → insert one pending
 * result row per selected page → return the created audit row).
 *
 * Unlike Backlinks (one vendor call per scan), a performance audit fetches
 * Core Web Vitals for up to the plan's `seo_performance_max_pages_per_audit`
 * pages of the crawl, so it pre-creates one `seo_performance_results` row
 * per selected page (status='pending') for the worker to fill in.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { requestJobCancel, cancelQueuedJob, getJob, hasJobEnded } from '../jobs/queue.js';
import { getCrawl } from './crawlService.js';
import { getCrawlPages } from './canonicalRepository.js';
import { resolvePerformanceLimits } from './performanceLimits.js';
import { startSeoRun } from './startRun.js';
import { readLatestRuns, type LatestRuns } from './latestRun.js';

export type PerformanceAuditLimitReason = 'crawl_not_found' | 'frequency_limit' | 'module_not_available';

export class PerformanceAuditLimitError extends Error {
  reason: PerformanceAuditLimitReason;
  retryAfterSeconds?: number;
  constructor(reason: PerformanceAuditLimitReason, message: string, retryAfterSeconds?: number) {
    super(message);
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface SeoPerformanceAuditRow {
  id: string;
  job_id: string;
  workspace_id: string;
  website_id: string;
  crawl_id: string;
  provider: string;
  max_pages: number;
  status: string;
  progress: number;
  progress_stage: string | null;
  pages_audited: number | null;
  cancel_requested: boolean;
  error_message: string | null;
  error_category: string | null;
  created_by: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Candidate pages come from the canonical repository, so an audit never needs
 * a legacy `seo_pages` row to exist. Results are keyed by canonical `url_id`;
 * the legacy `page_id` stays null for canonical-era crawls.
 */
async function selectCandidatePages(
  config: ServerConfig,
  crawlId: string,
  maxPages: number,
): Promise<{ urlId: string | null; legacyPageId: string | null; url: string }[]> {
  const pages = await getCrawlPages(config, crawlId);
  const rows = pages
    .filter((p) => {
      const status = p.page.http_status as number | null;
      return !p.page.fetch_error && p.page.is_indexable !== false && typeof status === 'number' && status >= 200 && status < 300;
    });
  // The start page, or the page it redirects to when the crawl found that one first.
  const home = rows.find((r) => r.page.discovered_via === 'start') ?? rows.find((r) => r.page.depth === 0);
  rows.sort((a, b) => {
    if (a === home || b === home) return a === home ? -1 : 1;
    return ((b.page.incoming_internal_links_count as number) || 0) - ((a.page.incoming_internal_links_count as number) || 0);
  });
  return rows.slice(0, maxPages).map((r) => ({ urlId: r.urlId || null, legacyPageId: r.legacyPageId, url: r.url }));
}

export async function createPerformanceAudit(
  config: ServerConfig,
  args: { workspaceId: string; crawlId: string; userId: string },
): Promise<SeoPerformanceAuditRow> {
  const crawl = await getCrawl(config, args.workspaceId, args.crawlId);
  if (!crawl) throw new PerformanceAuditLimitError('crawl_not_found', 'Crawl not found');

  const { limits } = await resolvePerformanceLimits(config, args.workspaceId);
  if (limits.seo_performance_max_pages_per_audit <= 0) {
    throw new PerformanceAuditLimitError('module_not_available', 'Performance auditing is not available on this plan');
  }

  const sb = getServiceClient(config);
  const candidates = await selectCandidatePages(config, args.crawlId, limits.seo_performance_max_pages_per_audit);

  const started = await startSeoRun<SeoPerformanceAuditRow>(config, {
    kind: 'seo_performance_audit',
    run: {
      workspace_id: args.workspaceId,
      website_id: crawl.website_id,
      crawl_id: args.crawlId,
      provider: 'pagespeed',
      max_pages: limits.seo_performance_max_pages_per_audit,
      created_by: args.userId,
    },
    cooldownHours: limits.seo_performance_audit_frequency_hours,
  });
  if (started.verdict === 'frequency_limit') {
    throw new PerformanceAuditLimitError('frequency_limit', 'This crawl was audited for performance too recently', started.retryAfterSeconds);
  }
  if (started.verdict !== 'started') throw new Error(`create_performance_audit_failed: ${started.verdict}`);
  const auditRow = started.run;

  if (candidates.length > 0) {
    const rows = candidates.map((p) => ({
      crawl_id: args.crawlId,
      workspace_id: args.workspaceId,
      page_id: p.legacyPageId,
      url_id: p.urlId,
      url: p.url,
      status: 'pending',
      audit_id: auditRow.id,
    }));
    const { error: pagesError } = await sb.from('seo_performance_results').insert(rows);
    if (pagesError) {
      // Without its pages the audit would end as completed with nothing in it.
      await cancelQueuedJob(config, auditRow.job_id);
      await sb.from('seo_performance_audits').update({ status: 'failed', error_category: 'internal_error', finished_at: new Date().toISOString() }).eq('id', auditRow.id);
      throw new Error(`create_performance_audit_pages_failed: ${pagesError.message}`);
    }
  }

  return auditRow;
}

export async function getPerformanceAudit(config: ServerConfig, workspaceId: string, auditId: string): Promise<SeoPerformanceAuditRow | null> {
  const sb = getServiceClient(config);
  const { data } = await sb.from('seo_performance_audits').select('*').eq('id', auditId).eq('workspace_id', workspaceId).maybeSingle();
  return (data as SeoPerformanceAuditRow | null) ?? null;
}

export function getLatestPerformanceAuditForCrawl(config: ServerConfig, workspaceId: string, crawlId: string): Promise<LatestRuns<SeoPerformanceAuditRow>> {
  return readLatestRuns<SeoPerformanceAuditRow>(config, 'seo_performance_audits', { workspace_id: workspaceId, crawl_id: crawlId });
}

/**
 * For a crawl with no completed audit of its own: the last completed one of
 * the same website, with the start of the crawl whose pages it measured.
 */
export async function getSitePerformanceAudit(
  config: ServerConfig,
  workspaceId: string,
  websiteId: string,
): Promise<(SeoPerformanceAuditRow & { crawl_created_at: string }) | null> {
  const { completed } = await readLatestRuns<SeoPerformanceAuditRow>(config, 'seo_performance_audits', { workspace_id: workspaceId, website_id: websiteId });
  if (!completed) return null;
  const crawl = await getCrawl(config, workspaceId, completed.crawl_id);
  return { ...completed, crawl_created_at: crawl?.created_at ?? completed.created_at };
}

export async function listPerformanceResults(config: ServerConfig, workspaceId: string, auditId: string) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_performance_results')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('audit_id', auditId)
    .order('performance_score', { ascending: true, nullsFirst: false });
  if (error) throw new Error(`list_performance_results_failed: ${error.message}`);
  return data || [];
}

/** Cooperative cancel: flags both the seo_performance_audits row and its underlying job. */
export async function requestPerformanceAuditCancel(config: ServerConfig, workspaceId: string, auditId: string): Promise<{ ok: boolean }> {
  const audit = await getPerformanceAudit(config, workspaceId, auditId);
  if (!audit) return { ok: false };
  const sb = getServiceClient(config);
  await sb.from('seo_performance_audits').update({ cancel_requested: true }).eq('id', auditId).in('status', ['queued', 'running', 'processing']);
  await requestJobCancel(config, audit.job_id);
  await cancelQueuedJob(config, audit.job_id);
  const job = await getJob(config, audit.job_id);
  if (job && hasJobEnded(job)) {
    await sb.from('seo_performance_audits').update({ status: 'cancelled', finished_at: new Date().toISOString() }).eq('id', auditId).in('status', ['queued', 'running', 'processing']);
  }
  return { ok: true };
}

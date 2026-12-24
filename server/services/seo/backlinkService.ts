/**
 * SEO Backlinks — business logic. Owns `seo_backlink_scans` and
 * `seo_backlinks`; mirrors server/services/seo/crawlService.ts's shape
 * exactly (resolve site → resolve limits → start the run with its
 * background_jobs row in one step, startRun.ts → return the scan row).
 *
 * The generic `background_jobs` row names the site only (`{ siteId, host }`):
 * the worker finds the scan by its job and reads everything else from the
 * `seo_backlink_scans` row.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { requestJobCancel, cancelQueuedJob, getJob, hasJobEnded } from '../jobs/queue.js';
import { resolveWorkspaceSite, SiteResolutionError } from './siteResolver.js';
import { resolveBacklinksLimits } from './backlinksLimits.js';
import { startSeoRun } from './startRun.js';
import { readCountedPage } from '../../lib/pageParams.js';

export type BacklinkScanLimitReason = 'workspace_concurrency_limit' | 'frequency_limit' | 'module_not_available';

export class BacklinkScanLimitError extends Error {
  reason: BacklinkScanLimitReason;
  retryAfterSeconds?: number;
  constructor(reason: BacklinkScanLimitReason, message: string, retryAfterSeconds?: number) {
    super(message);
    this.reason = reason;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

export interface SeoBacklinkScanRow {
  id: string;
  job_id: string;
  workspace_id: string;
  website_id: string;
  target_url: string;
  provider: string;
  max_backlinks: number;
  status: string;
  progress: number;
  progress_stage: string | null;
  total_backlinks: number | null;
  referring_domains: number | null;
  dofollow_count: number | null;
  nofollow_count: number | null;
  new_backlinks: number | null;
  lost_backlinks: number | null;
  cancel_requested: boolean;
  error_message: string | null;
  error_category: string | null;
  created_by: string | null;
  started_at: string | null;
  finished_at: string | null;
  created_at: string;
  updated_at: string;
}

export async function createBacklinkScan(
  config: ServerConfig,
  args: { workspaceId: string; siteId: string; userId: string },
): Promise<SeoBacklinkScanRow> {
  const site = await resolveWorkspaceSite(config, args.workspaceId, args.siteId);
  const { limits } = await resolveBacklinksLimits(config, args.workspaceId);

  if (limits.seo_backlinks_max_per_scan <= 0) {
    throw new BacklinkScanLimitError('module_not_available', 'Backlink analysis is not available on this plan');
  }

  const started = await startSeoRun<SeoBacklinkScanRow>(config, {
    kind: 'seo_backlink_scan',
    run: {
      workspace_id: args.workspaceId,
      website_id: site.id,
      target_url: site.canonicalUrl,
      provider: 'dataforseo',
      max_backlinks: limits.seo_backlinks_max_per_scan,
      created_by: args.userId,
    },
    host: site.canonicalHost,
    maxWorkspace: limits.seo_backlinks_workspace_concurrent_scans,
    cooldownHours: limits.seo_backlinks_scan_frequency_hours,
  });
  if (started.verdict === 'started') return started.run;
  if (started.verdict === 'frequency_limit') {
    throw new BacklinkScanLimitError('frequency_limit', 'This site was scanned too recently', started.retryAfterSeconds);
  }
  throw new BacklinkScanLimitError('workspace_concurrency_limit', 'Workspace has reached its concurrent backlink scan limit');
}

export async function getBacklinkScan(config: ServerConfig, workspaceId: string, scanId: string): Promise<SeoBacklinkScanRow | null> {
  const sb = getServiceClient(config);
  const { data } = await sb.from('seo_backlink_scans').select('*').eq('id', scanId).eq('workspace_id', workspaceId).maybeSingle();
  return (data as SeoBacklinkScanRow | null) ?? null;
}

export async function getLatestBacklinkScanForSite(config: ServerConfig, workspaceId: string, siteId: string): Promise<SeoBacklinkScanRow | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('seo_backlink_scans')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('website_id', siteId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (data as SeoBacklinkScanRow | null) ?? null;
}

export async function listBacklinkScansForSite(
  config: ServerConfig,
  workspaceId: string,
  siteId: string,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ scans: SeoBacklinkScanRow[]; total: number }> {
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const offset = Math.max(opts.offset ?? 0, 0);
  const { data, count, error } = await readCountedPage(sb
    .from('seo_backlink_scans')
    .select('*', { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .eq('website_id', siteId)
    .order('created_at', { ascending: false }), offset, limit);
  if (error) throw new Error(`list_backlink_scans_failed: ${error.message}`);
  return { scans: (data || []) as SeoBacklinkScanRow[], total: count || 0 };
}

export interface BacklinkListFilters {
  dofollowOnly?: boolean;
  isNew?: boolean;
  search?: string;
  limit?: number;
  offset?: number;
}

export async function listBacklinks(config: ServerConfig, workspaceId: string, scanId: string, filters: BacklinkListFilters = {}) {
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(filters.limit ?? 50, 1), 200);
  const offset = Math.max(filters.offset ?? 0, 0);
  let query = sb.from('seo_backlinks').select('*', { count: 'exact' }).eq('workspace_id', workspaceId).eq('scan_id', scanId);
  if (filters.dofollowOnly) query = query.eq('is_dofollow', true);
  if (typeof filters.isNew === 'boolean') query = query.eq('is_new', filters.isNew);
  if (filters.search) query = query.ilike('source_domain', `%${filters.search}%`);
  const { data, count, error } = await readCountedPage(query.order('domain_rank', { ascending: false, nullsFirst: false }), offset, limit);
  if (error) throw new Error(`list_backlinks_failed: ${error.message}`);
  return { backlinks: data || [], total: count || 0 };
}

/** Cooperative cancel: flags both the seo_backlink_scans row and its underlying job. */
export async function requestBacklinkScanCancel(config: ServerConfig, workspaceId: string, scanId: string): Promise<{ ok: boolean }> {
  const scan = await getBacklinkScan(config, workspaceId, scanId);
  if (!scan) return { ok: false };
  const sb = getServiceClient(config);
  await sb.from('seo_backlink_scans').update({ cancel_requested: true }).eq('id', scanId).in('status', ['queued', 'running', 'processing']);
  await requestJobCancel(config, scan.job_id);
  await cancelQueuedJob(config, scan.job_id);
  const job = await getJob(config, scan.job_id);
  if (job && hasJobEnded(job)) {
    await sb.from('seo_backlink_scans').update({ status: 'cancelled', finished_at: new Date().toISOString() }).eq('id', scanId).in('status', ['queued', 'running', 'processing']);
  }
  return { ok: true };
}

export { SiteResolutionError };

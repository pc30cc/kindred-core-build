/**
 * SEO Site Explorer keyword-scan processing — calls
 * fetchRankedKeywordsForTarget (DataForSEO Labs Ranked Keywords, the real
 * "what does this domain rank for" report), normalizes the result into
 * `seo_explorer_keywords`, and finalizes `seo_explorer_keyword_scans`.
 * Mirrors worker/seo-keywords/processRun.ts's shape.
 */
import type { loadConfig } from '../../server/config.js';
import { heartbeatJob, completeJob, acknowledgeJobCancel } from '../../server/services/jobs/queue.js';
import { getServiceClient } from '../../server/supabase.js';
import { fetchRankedKeywordsForTarget } from '../../server/services/seo/keywords/index.js';
import { isKeywordsError } from '../../server/services/seo/keywords/types.js';
import { completeRun, replaceRunRows, RunResultsNotSavedError } from '../../server/services/seo/runResults.js';
import type { SeoExplorerKeywordScanRow } from '../../server/services/seo/siteExplorerService.js';

/** The largest value of Postgres' `integer`, which the total is stored in. */
const MAX_INTEGER = 2_147_483_647;

function log(event: string, data: Record<string, unknown> = {}) {
  try { console.log(`[seo-explorer-keywords] ${event}`, JSON.stringify(data)); }
  catch { console.log(`[seo-explorer-keywords] ${event}`); }
}

export function classifyExplorerKeywordScanError(err: unknown): { category: string; message: string; retryable: boolean } {
  const message = (err as Error)?.message || String(err) || 'unknown_error';
  if (isKeywordsError(err)) {
    const retryable = err.code === 'keywords_timeout' || err.code === 'keywords_network_error' || err.code === 'keywords_rate_limited';
    return { category: err.code, message, retryable };
  }
  if (err instanceof RunResultsNotSavedError) return { category: 'internal_error', message, retryable: err.retryable };
  return { category: 'internal_error', message, retryable: true };
}

export async function processExplorerKeywordScan(
  config: ReturnType<typeof loadConfig>,
  jobId: string,
  scan: SeoExplorerKeywordScanRow,
  workerId: string,
  lockTtlSeconds: number,
): Promise<void> {
  const sb = getServiceClient(config);
  const shown = { table: 'seo_explorer_keyword_scans', id: scan.id };
  await sb.from('seo_explorer_keyword_scans').update({ status: 'running', started_at: new Date().toISOString(), progress_stage: 'fetching' }).eq('id', scan.id);

  const hb = await heartbeatJob(config, { jobId, workerId, lockTtlSeconds, progress: 20, progressStage: 'fetching', status: 'processing', run: shown });
  if (hb.cancelRequested) {
    await sb.from('seo_explorer_keyword_scans').update({ status: 'cancelled', finished_at: new Date().toISOString(), progress_stage: 'cancelled' }).eq('id', scan.id);
    await acknowledgeJobCancel(config, jobId, workerId);
    log('scan cancelled', { scanId: scan.id, jobId });
    return;
  }

  const { result } = await fetchRankedKeywordsForTarget(config, scan.target_domain, scan.max_keywords);

  const saving = await heartbeatJob(config, { jobId, workerId, lockTtlSeconds, progress: 80, progressStage: 'saving', status: 'processing', run: shown });
  if (saving.leaseLost) {
    // Another worker runs this job now, and what it stores is the result.
    log('scan taken over', { scanId: scan.id, jobId });
    return;
  }

  const found = result.items.map((item) => ({
    scan_id: scan.id,
    workspace_id: scan.workspace_id,
    keyword: item.keyword,
    search_volume: item.searchVolume,
    cpc: item.cpc,
    competition: item.competition,
    position: item.position,
    ranking_url: item.rankingUrl,
    traffic_estimate: item.trafficEstimate,
  }));
  const rows = await replaceRunRows(sb, {
    table: 'seo_explorer_keywords', runColumn: 'scan_id', runId: scan.id, rows: found, uniqueBy: ['keyword', 'ranking_url'],
  });

  const totalTrafficEstimate = rows.reduce((sum, r) => sum + (r.traffic_estimate || 0), 0);

  await completeRun(sb, 'seo_explorer_keyword_scans', scan.id, {
    // The domain's own number of keywords; the rows, and the traffic, are of the plan's part of them.
    total_keywords: result.totalCount > result.items.length ? Math.min(Math.round(result.totalCount), MAX_INTEGER) : rows.length,
    total_traffic_estimate: Math.min(totalTrafficEstimate, MAX_INTEGER),
  });

  await completeJob(config, { jobId, workerId });
  log('scan completed', { scanId: scan.id, jobId, totalKeywords: rows.length });
}

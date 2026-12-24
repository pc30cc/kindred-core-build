/**
 * Data Hub source-sync worker.
 *
 * Two execution modes (DB-backed jobs are the source of truth in BOTH):
 *   1. In-process polling (AI_SOURCE_SYNC_WORKER_INPROC=1, or the deprecated
 *      AI_KB_WORKER_INPROC=1) — convenient for dev/Coolify single-container
 *      setups. Started from server/index.ts.
 *   2. Standalone (future) — same code can run from a worker container; no
 *      frontend or HTTP dependency.
 *
 * Worker only triggers internal crawler/indexer flows. No MCP/webhook/external
 * tool execution.
 */

import os from 'node:os';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { recordSourceSyncLog } from './sourceSyncLog.js';
import {
  claimNextSourceSyncJob, completeSourceSyncJob, failSourceSyncJob,
  cancelSourceSyncJob, renewSourceSyncJobLease, releaseStrandedSources, type SourceSyncJob,
} from './sourceJobs.js';
import { ANSWERING_SOURCE_STATUSES } from './sourcePolicy.js';
import { resolveAiAgentDataLimits } from './limits.js';
import { crawlWebsiteSource } from './crawler/crawlWebsiteSource.js';
import { enqueueKnowledgeBaseCatchup } from './knowledgeIndex/kbEvents.js';
import { normalizeHost, DEFAULT_INCLUDE, DEFAULT_EXCLUDE } from './crawler/urlRules.js';
import { runFileIngestJob, IngestError, logFileEvent } from './files/fileIngestion.js';
import { underPlanLimit } from '../../../shared/planLimits.js';

const WORKER_ID =
  process.env.AI_KB_WORKER_ID ||
  `${os.hostname?.() || 'host'}-${process.pid}-${Math.random().toString(16).slice(2, 8)}`;
const POLL_INTERVAL_MS = clampInt(process.env.AI_KB_WORKER_INTERVAL_MS, 5000, 1000, 60_000);
const LOCK_TTL_SECONDS = clampInt(process.env.AI_KB_WORKER_LOCK_TTL_SECONDS, 180, 30, 1800);

function clampInt(v: string | undefined, def: number, min: number, max: number): number {
  const n = parseInt(v || '', 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** How often an idle worker looks for sources a stopped one left syncing. */
const STRANDED_CHECK_MS = 5 * 60_000;
let strandedCheckedAt = 0;

let started = false;
let stopping = false;

/**
 * Whether this API process runs source-sync jobs itself: the flag of its own,
 * or the deprecated one it shares with the intelligence worker. Read here and
 * nowhere else, and never set by code: AI_KB_WORKER_INPROC also starts the
 * intelligence worker (server/index.ts).
 */
export function sourceSyncRunsInProcess(): boolean {
  return process.env.AI_SOURCE_SYNC_WORKER_INPROC === '1' || process.env.AI_KB_WORKER_INPROC === '1';
}

export function startInProcessSourceWorker(config: ServerConfig): void {
  if (started) return;
  const legacy = process.env.AI_KB_WORKER_INPROC === '1';
  const websiteInproc = process.env.AI_SOURCE_SYNC_WORKER_INPROC === '1';
  const fileInproc = process.env.AI_FILE_INGEST_WORKER_INPROC === '1';
  if (!legacy && !websiteInproc && !fileInproc) return;
  started = true;

  // Resolve job-type filter. Explicit env override wins.
  let jobTypes: string[] | undefined;
  const envOverride = (process.env.AI_SOURCE_JOB_TYPES || '')
    .split(',').map(s => s.trim()).filter(Boolean);
  if (envOverride.length > 0 && !envOverride.includes('all')) {
    jobTypes = envOverride;
  } else if (envOverride.includes('all')) {
    jobTypes = undefined;
  } else if (websiteInproc && fileInproc) {
    jobTypes = ['website_sync', 'website_rebuild', 'file_ingest'];
  } else if (fileInproc) {
    jobTypes = ['file_ingest'];
  } else if (websiteInproc) {
    jobTypes = ['website_sync', 'website_rebuild'];
  } else if (legacy) {
    // Legacy AI_KB_WORKER_INPROC: do NOT silently claim file_ingest in
    // production. Default to website jobs only and warn loudly.
    console.warn('[ai-kb worker] AI_KB_WORKER_INPROC=1 is legacy. Defaulting to website jobs only. Set AI_SOURCE_JOB_TYPES=file_ingest or AI_FILE_INGEST_WORKER_INPROC=1 to also process file ingestion in-process (NOT recommended in production).');
    jobTypes = ['website_sync', 'website_rebuild'];
  }

  console.log('[ai-kb worker] started in-process', {
    workerId: WORKER_ID, pollMs: POLL_INTERVAL_MS, lockTtl: LOCK_TTL_SECONDS,
    jobTypes: jobTypes || 'all',
  });
  const tick = async () => {
    if (stopping) return;
    try { await processOne(config, { jobTypes }); } catch (e: unknown) {
      console.warn('[ai-kb worker] tick error:', e instanceof Error ? e.message : String(e));
    } finally {
      setTimeout(tick, POLL_INTERVAL_MS).unref?.();
    }
  };
  setTimeout(tick, 1500).unref?.();
}

export function stopInProcessSourceWorker(): void { stopping = true; }

/** Public: try to process one job; safe to call from anywhere (route, worker). */
export async function processOne(
  config: ServerConfig,
  opts: { jobTypes?: string[] } = {},
): Promise<{ processed: boolean }> {
  const job = await claimNextSourceSyncJob(config, {
    workerId: WORKER_ID, lockTtlSeconds: LOCK_TTL_SECONDS, jobTypes: opts.jobTypes,
  });
  if (!job) {
    if (Date.now() - strandedCheckedAt >= STRANDED_CHECK_MS) {
      strandedCheckedAt = Date.now();
      await releaseStrandedSources(config);
    }
    return { processed: false };
  }
  console.log('[ai-kb worker] source job claimed', { workerId: WORKER_ID, jobId: job.id, workspaceId: job.workspace_id, sourceId: job.source_id });
  const stopHeartbeat = startLeaseHeartbeat(config, job.id);
  try {
    await runJob(config, job);
    return { processed: true };
  } catch (e: unknown) {
    if (e instanceof SyncStopped) {
      await endStoppedSync(config, job, e.reason);
      return { processed: true };
    }
    const msg = (e instanceof Error && e.message) || 'worker_error';
    console.warn('[ai-kb worker] source job failed', { jobId: job.id, error: msg });
    const r = await failSourceSyncJob(config, { jobId: job.id, error: msg, retryable: true, workerId: WORKER_ID });
    if (!r.updated) {
      console.warn('[ai-kb worker] failSourceSyncJob skipped (terminal state)', {
        jobId: job.id, finalStatus: r.finalStatus,
      });
    }
    return { processed: true };
  } finally {
    stopHeartbeat();
  }
}

/**
 * Renews the job's lease every third of its TTL while it runs (audit ai-6),
 * so a long crawl is never re-claimed by another poller. Returns the stop.
 */
export function startLeaseHeartbeat(
  config: ServerConfig,
  jobId: string,
  opts: { workerId?: string; lockTtlSeconds?: number } = {},
): () => void {
  const workerId = opts.workerId || WORKER_ID;
  const lockTtlSeconds = opts.lockTtlSeconds || LOCK_TTL_SECONDS;
  let lost = false;
  const timer = setInterval(() => {
    if (lost) return;
    renewSourceSyncJobLease(config, { jobId, workerId, lockTtlSeconds })
      .then((held) => {
        if (!held) {
          lost = true;
          console.warn('[ai-kb worker] source job lease lost', { jobId, workerId });
        }
      })
      .catch(() => { /* transient: the next beat retries */ });
  }, Math.max(1000, Math.floor((lockTtlSeconds * 1000) / 3)));
  timer.unref?.();
  return () => clearInterval(timer);
}

type StopReason = 'source_deleted' | 'source_paused' | 'job_not_held';

/** A sync ended by what happened to its source or its job, not by a failure. */
class SyncStopped extends Error {
  constructor(readonly reason: StopReason) { super(reason); }
}

/**
 * Why this website sync must not go on, or null: its source was paused or
 * deleted, or its job was cancelled or taken over by another worker. A row
 * that cannot be read stops nothing.
 */
async function syncStopReason(config: ServerConfig, job: SourceSyncJob): Promise<StopReason | null> {
  const sb = getServiceClient(config);
  const [source, held] = await Promise.all([
    sb.from('ai_data_sources').select('status').eq('id', job.source_id).maybeSingle(),
    sb.from('ai_source_sync_jobs').select('status, locked_by').eq('id', job.id).maybeSingle(),
  ]);
  if (source.error || held.error) return null;
  const status = (source.data as { status: string } | null)?.status;
  if (!status || status === 'deleted') return 'source_deleted';
  if (status === 'paused') return 'source_paused';
  const row = held.data as { status: string; locked_by: string | null } | null;
  return row?.status === 'running' && row.locked_by === WORKER_ID ? null : 'job_not_held';
}

/**
 * How a sync ends whose write found no source to answer for: as its owner put
 * the source. When that cannot be told (it was resumed since, or the read
 * failed) nothing is retired and the job is tried again.
 */
async function sourceNotWritten(config: ServerConfig, job: SourceSyncJob): Promise<Error> {
  const reason = await syncStopReason(config, job);
  return reason ? new SyncStopped(reason) : new Error('source_status_changed');
}

/**
 * Leaves a source as its owner put it: what the sync wrote after a pause or a
 * delete goes the way of the source's other chunks, and the job is cancelled.
 * A job this worker no longer holds is left to the one that does, or to the
 * cancel that ended it.
 */
async function endStoppedSync(config: ServerConfig, job: SourceSyncJob, reason: StopReason): Promise<void> {
  console.log('[ai-kb worker] source job stopped', { jobId: job.id, sourceId: job.source_id, reason });
  if (reason === 'job_not_held') return;
  const sb = getServiceClient(config);
  const chunks = sb.from('ai_knowledge_chunks')
    .update({ status: reason === 'source_paused' ? 'stale' : 'deleted' })
    .eq('workspace_id', job.workspace_id)
    .eq('source_type', 'web_page')
    .like('source_id', `${job.source_id}:%`);
  await (reason === 'source_paused' ? chunks.eq('status', 'active') : chunks.neq('status', 'deleted'));
  await cancelSourceSyncJob(config, { jobId: job.id });
}

async function runJob(config: ServerConfig, job: SourceSyncJob): Promise<void> {
  // Dispatch by job_type. file_ingest jobs do parse+index; legacy jobs crawl.
  if (job.job_type === 'file_ingest') {
    return runFileIngestJobWrapper(config, job);
  }
  const sb = getServiceClient(config);

  // Load source.
  const { data: source, error: sourceError } = await sb
    .from('ai_data_sources')
    .select('*')
    .eq('id', job.source_id)
    .maybeSingle();
  if (sourceError) throw new Error('sync_interrupted');
  if (!source) throw new Error('source_not_found');
  if (source.workspace_id !== job.workspace_id) throw new Error('workspace_mismatch');
  if (source.status === 'deleted') throw new SyncStopped('source_deleted');
  if (source.status === 'paused') throw new SyncStopped('source_paused');

  // Resolve workspace registered domain (must exist for any website crawl).
  const { data: domainRow, error: domainError } = await sb
    .from('workspace_domains')
    .select('domain')
    .eq('workspace_id', job.workspace_id)
    .order('is_primary', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (domainError) throw new Error('sync_interrupted');
  const registeredHost = domainRow?.domain
    ? normalizeHost(String(domainRow.domain).replace(/^https?:\/\//, '').replace(/\/.*$/, ''))
    : null;
  if (!registeredHost) throw new Error('no_workspace_domain');

  // Resolve plan limits and cap source config.
  const { limits } = await resolveAiAgentDataLimits(config, job.workspace_id);
  // A source keeps a positive page count and depth; one that has neither gets the defaults.
  const maxPages = Math.max(1, underPlanLimit(source.max_pages > 0 ? source.max_pages : 50, limits.ai_kb_max_pages));
  const maxDepth = Math.max(1, underPlanLimit(source.crawl_depth > 0 ? source.crawl_depth : 2, limits.ai_kb_max_depth));

  // last_error stays until the sync succeeds: a cancel must find it as it was.
  const { data: begun, error: beginError } = await sb.from('ai_data_sources')
    .update({ status: 'syncing' })
    .eq('id', source.id).in('status', [...ANSWERING_SOURCE_STATUSES])
    .select('id').maybeSingle();
  if (beginError) throw new Error(beginError.message);
  if (!begun) throw await sourceNotWritten(config, job);
  await recordSourceSyncLog(config, {
    workspaceId: job.workspace_id,
    sourceId: source.id,
    status: 'started',
    message: 'Worker started',
    metadata: { worker_id: WORKER_ID, job_id: job.id, max_pages: maxPages, max_depth: maxDepth },
  }, sb);

  const include = (source.include_rules?.length ? source.include_rules : DEFAULT_INCLUDE) as string[];
  const exclude = ([...(source.exclude_rules || []), ...DEFAULT_EXCLUDE].filter(Boolean)) as string[];

  const summary = await crawlWebsiteSource(config, {
    workspaceId: job.workspace_id,
    sourceId: source.id,
    baseUrl: source.base_url,
    rootHost: registeredHost,
    include,
    exclude,
    maxPages,
    maxDepth,
    workerId: WORKER_ID,
    jobId: job.id,
    stopReason: () => syncStopReason(config, job),
  });
  const stopped = await syncStopReason(config, job);
  if (stopped) throw new SyncStopped(stopped);

  // Nothing could be read, or the AI credit ended before the site did: the
  // sync did not succeed, and what is known of the site stays in use.
  const failure = summary.billing_denied ? 'ai_billing_denied'
    : summary.pages_fetched === 0 && summary.errors.length > 0 ? summary.errors[0]
    : null;
  if (!failure) {
    const { data: settled, error: settleError } = await sb.from('ai_data_sources').update({
      status: 'active',
      last_synced_at: new Date().toISOString(),
      pages_found: summary.pages_seen,
      chunks_created: summary.chunks_created,
      embedded_chunks: summary.embedded_chunks,
      last_warning: summary.warnings[0] || null,
      last_error: null,
    }).eq('id', source.id).in('status', [...ANSWERING_SOURCE_STATUSES]).select('id').maybeSingle();
    if (settleError) throw new Error(settleError.message);
    if (!settled) throw await sourceNotWritten(config, job);
  }

  await recordSourceSyncLog(config, {
    workspaceId: job.workspace_id,
    sourceId: source.id,
    status: failure ? 'failed' : 'completed',
    message: failure ? `Crawl failed: ${summary.billing_denied ? summary.errors[summary.errors.length - 1] : failure}` : 'Sync completed',
    pagesFound: summary.pages_seen,
    chunksCreated: summary.chunks_created,
    embeddedChunks: summary.embedded_chunks,
    errors: summary.pages_failed,
    metadata: {
      worker_id: WORKER_ID, job_id: job.id,
      truncated: summary.truncated,
      warnings: summary.warnings.slice(0, 20),
      pages_fetched: summary.pages_fetched,
      pages_skipped: summary.pages_skipped,
      pages_failed: summary.pages_failed,
    },
  }, sb);

  // What the provider or the AI credit left without a vector is embedded from
  // the stored text by the worker's next pass, once the source is let go.
  const embedTheRest = async () => {
    if (summary.embedding_failures > 0) await enqueueKnowledgeBaseCatchup(config, job.workspace_id);
  };

  if (failure) {
    // Lets the source go too, with the error (sourceJobs.ts). Not retried on
    // its own: neither a site that is down nor the credit is back in seconds.
    await failSourceSyncJob(config, { jobId: job.id, error: failure, retryable: false, workerId: WORKER_ID });
    console.warn('[ai-kb worker] source job failed', { jobId: job.id, sourceId: source.id, error: failure });
    await embedTheRest();
    return;
  }

  const compRes = await completeSourceSyncJob(config, {
    jobId: job.id,
    workerId: WORKER_ID,
    summary: {
      pages_seen: summary.pages_seen,
      pages_fetched: summary.pages_fetched,
      pages_failed: summary.pages_failed,
      chunks_created: summary.chunks_created,
      embedded_chunks: summary.embedded_chunks,
      truncated: summary.truncated,
    },
  });
  if (!compRes.updated) {
    console.warn('[ai-kb worker] completeSourceSyncJob skipped (job not running)', {
      jobId: job.id, finalStatus: compRes.finalStatus,
    });
  }
  await embedTheRest();

  console.log('[ai-kb worker] source job completed', {
    workerId: WORKER_ID, jobId: job.id, sourceId: source.id,
    pages_fetched: summary.pages_fetched, chunks_created: summary.chunks_created,
    embeddings_generated: summary.embeddings_generated,
  });
}

async function runFileIngestJobWrapper(config: ServerConfig, job: SourceSyncJob): Promise<void> {
  try {
    const result = await runFileIngestJob(config, {
      workspaceId: job.workspace_id, sourceId: job.source_id,
      jobId: job.id, workerId: WORKER_ID,
    });
    // Race-safe pre-completion guards. Admin may have paused/deleted/cancelled
    // between finalizeIndex returning and our complete call.
    const sb = getServiceClient(config);
    // A row that cannot be read stops nothing: completing holds on its own to
    // the job this worker still runs.
    const { data: jobRow, error: jobError } = await sb
      .from('ai_source_sync_jobs').select('status').eq('id', job.id).maybeSingle();
    const jobStatus = (jobRow as { status?: string } | null)?.status;
    if (!jobError && jobStatus !== 'running') {
      await logFileEvent(config, {
        workspaceId: job.workspace_id, sourceId: job.source_id,
        status: 'file_ingest_completion_skipped_job_cancelled',
        message: `job_status=${jobStatus || 'missing'}`,
        metadata: { job_id: job.id, worker_id: WORKER_ID, job_status: jobStatus || null },
      });
      console.warn('[ai-kb worker] file_ingest completion skipped — job not running', {
        jobId: job.id, jobStatus,
      });
      return;
    }
    const { data: srcRow, error: srcError } = await sb
      .from('ai_data_sources').select('status').eq('id', job.source_id).maybeSingle();
    const srcStatus = (srcRow as { status?: string } | null)?.status;
    if (!srcError && srcStatus !== 'active') {
      const evt = srcStatus === 'deleted' ? 'file_ingest_completion_skipped_source_deleted'
               : srcStatus === 'paused'  ? 'file_ingest_completion_skipped_source_paused'
               : 'file_ingest_completion_skipped_source_not_active';
      await cancelSourceSyncJob(config, { jobId: job.id });
      await logFileEvent(config, {
        workspaceId: job.workspace_id, sourceId: job.source_id,
        status: evt,
        message: `source_status=${srcStatus || 'missing'}`,
        metadata: {
          job_id: job.id, worker_id: WORKER_ID,
          source_status: srcStatus || null, job_status: jobStatus,
        },
      });
      console.warn('[ai-kb worker] file_ingest completion skipped — source not active', {
        jobId: job.id, sourceId: job.source_id, srcStatus,
      });
      return;
    }
    const compRes = await completeSourceSyncJob(config, {
      jobId: job.id,
      workerId: WORKER_ID,
      summary: {
        chunks_created: result.chunks_created,
        embedded_chunks: result.embedded_chunks,
        parser: result.parser,
        page_count: result.page_count ?? null,
        warnings: result.warnings.slice(0, 10),
      },
    });
    if (!compRes.updated) {
      await logFileEvent(config, {
        workspaceId: job.workspace_id, sourceId: job.source_id,
        status: 'file_ingest_completion_skipped_job_cancelled',
        message: `complete_lost_race:${compRes.finalStatus || 'unknown'}`,
        metadata: { job_id: job.id, worker_id: WORKER_ID, job_status: compRes.finalStatus || null },
      });
      console.warn('[ai-kb worker] file_ingest complete lost race', {
        jobId: job.id, finalStatus: compRes.finalStatus,
      });
      return;
    }
    console.log('[ai-kb worker] file_ingest job completed', {
      workerId: WORKER_ID, jobId: job.id, sourceId: job.source_id,
      chunks_created: result.chunks_created,
    });
  } catch (e: unknown) {
    const code = e instanceof IngestError ? e.code : ((e instanceof Error && e.message) || 'file_ingest_failed');
    // Cancellation codes — pause/delete/race. NOT a worker failure.
    const cancelled = new Set(['source_paused', 'source_deleted', 'source_cancelled', 'job_cancelled']);
    // Transient errors that may succeed on retry.
    const transient = new Set(['download_failed', 'storage_temporary_failure', 'embedder_temporary_failure']);
    if (cancelled.has(code)) {
      await cancelSourceSyncJob(config, { jobId: job.id });
      const evt = code === 'source_deleted' ? 'file_ingest_skipped_source_deleted'
               : code === 'source_paused'  ? 'file_ingest_skipped_source_paused'
               : 'file_ingest_skipped_job_cancelled';
      await logFileEvent(config, {
        workspaceId: job.workspace_id, sourceId: job.source_id,
        status: evt, message: code, metadata: { job_id: job.id, worker_id: WORKER_ID },
      });
      console.log('[ai-kb worker] file_ingest job cancelled', { jobId: job.id, sourceId: job.source_id, reason: code });
      return;
    }
    const retryable = transient.has(code) || (e instanceof IngestError && e.retryable);
    const failRes = await failSourceSyncJob(config, { jobId: job.id, error: code, retryable, workerId: WORKER_ID });
    if (!failRes.updated) {
      await logFileEvent(config, {
        workspaceId: job.workspace_id, sourceId: job.source_id,
        status: 'file_ingest_completion_skipped_job_cancelled',
        message: `fail_lost_race:${failRes.finalStatus || 'unknown'}`,
        metadata: { job_id: job.id, worker_id: WORKER_ID, job_status: failRes.finalStatus || null },
      });
      console.warn('[ai-kb worker] file_ingest fail skipped (terminal state)', {
        jobId: job.id, finalStatus: failRes.finalStatus, error: code,
      });
      return;
    }
    await logFileEvent(config, {
      workspaceId: job.workspace_id, sourceId: job.source_id,
      status: retryable ? 'file_job_retry_queued' : 'file_job_failed_non_retryable',
      message: code, errors: 1, metadata: { job_id: job.id, worker_id: WORKER_ID, retryable },
    });
    console.warn('[ai-kb worker] file_ingest job failed', {
      jobId: job.id, sourceId: job.source_id, error: code, retryable,
    });
  }
}

export function getWorkerInfo() {
  return {
    workerId: WORKER_ID,
    inProcess: sourceSyncRunsInProcess(),
    pollIntervalMs: POLL_INTERVAL_MS,
    lockTtlSeconds: LOCK_TTL_SECONDS,
    started,
  };
}
/**
 * DB-backed sync-job queue for AI Agent Data Hub website sources.
 *
 * Single source of truth: ai_source_sync_jobs. Atomic claim uses a
 * conditional UPDATE so two workers can never claim the same job. Lock
 * expiry lets us recover crashed runners.
 *
 * No in-memory queue. No external HTTP/MCP/webhook dispatch — workers only
 * trigger internal crawler/indexer flows.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { countSourceJobsThisMonth, resolveAiAgentDataLimits } from './limits.js';
import { ANSWERING_SOURCE_STATUSES } from './sourcePolicy.js';

export type SourceJobStatus = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface SourceSyncJob {
  id: string;
  workspace_id: string;
  source_id: string;
  job_type: string;
  status: SourceJobStatus;
  priority: number;
  locked_by: string | null;
  locked_at: string | null;
  lock_expires_at: string | null;
  attempts: number;
  max_attempts: number;
  started_at: string | null;
  finished_at: string | null;
  last_error: string | null;
  metadata: Record<string, unknown>;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

/** The queue place a job has unless it is given another (the column's default). */
const DEFAULT_PRIORITY = 100;

type ServiceClient = ReturnType<typeof getServiceClient>;
interface EndedJob { source_id: string; workspace_id: string }

/**
 * A job that ended without success lets its source go, in the same step.
 * After a failure the source is 'active' when it had synced before (its
 * chunks answer on, sourcePolicy.ts), else 'failed'; last_error says why.
 * After a cancel it is what it was: last_error is kept while a sync runs, so
 * it still tells. A source paused or deleted meanwhile stays so, and one
 * with another job queued or running is that job's.
 */
async function releaseSource(sb: ServiceClient, job: EndedJob, end: { error: string } | 'cancelled'): Promise<void> {
  const { data: live, error: liveError } = await sb
    .from('ai_source_sync_jobs').select('id')
    .eq('source_id', job.source_id).in('status', ['queued', 'running']).limit(1);
  if (liveError || live?.length) return;
  const { data } = await sb
    .from('ai_data_sources').select('source_type, last_synced_at, last_error, metadata')
    .eq('id', job.source_id).eq('workspace_id', job.workspace_id).maybeSingle();
  const source = data as {
    source_type: string; last_synced_at: string | null; last_error: string | null; metadata: Record<string, unknown> | null;
  } | null;
  if (!source) return;
  const isFile = source.source_type === 'file';
  // A new website waits as 'active'; a new file has nothing until its first sync.
  const lastError = end === 'cancelled'
    ? source.last_error ?? (isFile && !source.last_synced_at ? 'sync_cancelled' : null)
    : end.error.slice(0, 1000);
  await sb.from('ai_data_sources').update({
    status: source.last_synced_at || !lastError ? 'active' : 'failed',
    last_error: lastError,
    // The files page waits on its own copy of the job's status.
    ...(isFile ? { metadata: { ...(source.metadata || {}), job_status: end === 'cancelled' ? 'cancelled' : 'failed' } } : {}),
  })
    .eq('id', job.source_id).eq('workspace_id', job.workspace_id)
    .in('status', end === 'cancelled' ? ['syncing'] : [...ANSWERING_SOURCE_STATUSES]);
}

/** How long a source may be 'syncing' with no job before it is let go: longer than an upload takes to queue its job. */
const STRANDED_AFTER_MS = 15 * 60_000;

/**
 * Lets go the sources that are 'syncing' with no job behind them: the worker
 * stopped between the job's end and its source's, or the job was never
 * queued. The worker looks now and then while it has nothing to do.
 */
export async function releaseStrandedSources(config: ServerConfig): Promise<void> {
  const sb = getServiceClient(config);
  const { data: stranded } = await sb
    .from('ai_data_sources').select('id, workspace_id')
    .eq('status', 'syncing')
    .lt('updated_at', new Date(Date.now() - STRANDED_AFTER_MS).toISOString())
    .order('updated_at', { ascending: true })
    .limit(200);
  for (const source of (stranded || []) as Array<{ id: string; workspace_id: string }>) {
    const { data } = await sb
      .from('ai_source_sync_jobs').select('status, last_error')
      .eq('source_id', source.id)
      .order('created_at', { ascending: false }).limit(1).maybeSingle();
    const last = data as { status: string; last_error: string | null } | null;
    await releaseSource(sb, { source_id: source.id, workspace_id: source.workspace_id },
      last?.status === 'cancelled' ? 'cancelled' : { error: last?.last_error || 'sync_interrupted' });
  }
}

export async function enqueueSourceSyncJob(
  config: ServerConfig,
  args: { workspaceId: string; sourceId: string; jobType?: string; createdBy?: string | null; metadata?: Record<string, unknown>; priority?: number },
): Promise<SourceSyncJob> {
  const sb = getServiceClient(config);
  const jobType = args.jobType || 'website_sync';
  // Coalesce: if a queued job of the SAME job_type already exists for this
  // source, reuse it. Different job_types (e.g. file_ingest vs website_sync)
  // must NOT collapse into one another.
  const { data: existing } = await sb
    .from('ai_source_sync_jobs')
    .select('*')
    .eq('source_id', args.sourceId)
    .eq('job_type', jobType)
    .eq('status', 'queued')
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (existing) return existing as SourceSyncJob;

  const { data, error } = await sb
    .from('ai_source_sync_jobs')
    .insert({
      workspace_id: args.workspaceId,
      source_id: args.sourceId,
      job_type: jobType,
      status: 'queued',
      created_by: args.createdBy ?? null,
      metadata: args.metadata || {},
      ...(args.priority === undefined ? {} : { priority: args.priority }),
    })
    .select('*')
    .single();
  if (error) throw new Error(`enqueue_source_job_failed: ${error.message}`);
  return data as SourceSyncJob;
}

export type QueuedWebsiteCrawl =
  | { ok: true; job: Pick<SourceSyncJob, 'id' | 'status'>; reused: boolean }
  | { ok: false; error: 'no_failed_job' }
  | { ok: false; error: 'plan_limit_reached'; limit: number; used: number };

interface WebsiteCrawlRequest {
  workspaceId: string;
  sourceId: string;
  jobType: 'website_sync' | 'website_rebuild';
  createdBy: string | null;
  metadata?: Record<string, unknown>;
  afterFailureOnly?: boolean;
  withoutPlanLimit?: boolean;
  priority?: number;
}

/** The last crawl asked for in each workspace, until it is answered. */
const lastAsked = new Map<string, Promise<unknown>>();

/**
 * The one way a website crawl is started, whatever asks for it (a sync, a
 * retry, a rebuild, the source's refresh interval): the source's job that
 * already waits or runs is the answer; otherwise the new one counts towards
 * the plan's monthly sync jobs (-1 is no ceiling, and platform admins are not
 * counted against it). A workspace's requests are answered in turn, so each
 * counts the job of the one before it.
 * `afterFailureOnly` starts one only when the source's latest job failed.
 * `priority` is the job's place in the queue (100 unless given, the lowest
 * number first); a waiting job someone asks for again takes the better one.
 */
export function queueWebsiteCrawl(config: ServerConfig, args: WebsiteCrawlRequest): Promise<QueuedWebsiteCrawl> {
  const answer = (lastAsked.get(args.workspaceId) ?? Promise.resolve()).then(() => answerCrawlRequest(config, args));
  const answered = answer.then(() => {}, () => {}).then(() => {
    if (lastAsked.get(args.workspaceId) === answered) lastAsked.delete(args.workspaceId);
  });
  lastAsked.set(args.workspaceId, answered);
  return answer;
}

async function answerCrawlRequest(config: ServerConfig, args: WebsiteCrawlRequest): Promise<QueuedWebsiteCrawl> {
  const sb = getServiceClient(config);
  const latestJob = async (statuses?: SourceJobStatus[]) => {
    let q = sb.from('ai_source_sync_jobs').select('id, status').eq('source_id', args.sourceId);
    if (statuses) q = q.in('status', statuses);
    const { data, error } = await q.order('created_at', { ascending: false }).limit(1).maybeSingle();
    if (error) throw new Error(`source_job_lookup_failed: ${error.message}`);
    return data as Pick<SourceSyncJob, 'id' | 'status'> | null;
  };

  const active = await latestJob(['queued', 'running']);
  if (active) {
    const priority = args.priority ?? DEFAULT_PRIORITY;
    await sb.from('ai_source_sync_jobs').update({ priority }).eq('id', active.id).eq('status', 'queued').gt('priority', priority);
    return { ok: true, job: active, reused: true };
  }
  if (args.afterFailureOnly && (await latestJob())?.status !== 'failed') {
    return { ok: false, error: 'no_failed_job' };
  }
  if (!args.withoutPlanLimit) {
    const { limits } = await resolveAiAgentDataLimits(config, args.workspaceId);
    const limit = limits.ai_kb_jobs_per_month;
    const used = await countSourceJobsThisMonth(config, args.workspaceId);
    if (limit >= 0 && used >= limit) return { ok: false, error: 'plan_limit_reached', limit, used };
  }
  const job = await enqueueSourceSyncJob(config, args);
  return { ok: true, job, reused: false };
}

/**
 * Atomic claim. Eligible rows:
 *   - status='queued', or
 *   - status='running' AND lock_expires_at < now (crashed worker)
 * Conditional UPDATE on (id, current status) ensures exclusive ownership.
 */
export async function claimNextSourceSyncJob(
  config: ServerConfig,
  args: { workerId: string; lockTtlSeconds: number; jobTypes?: string[] },
): Promise<SourceSyncJob | null> {
  const sb = getServiceClient(config);
  const nowIso = new Date().toISOString();

  // Find candidate.
  let q = sb
    .from('ai_source_sync_jobs')
    .select('id, status, attempts, max_attempts')
    .or(`status.eq.queued,and(status.eq.running,lock_expires_at.lt.${nowIso})`)
    .order('priority', { ascending: true })
    .order('created_at', { ascending: true })
    .limit(1);
  if (args.jobTypes && args.jobTypes.length > 0) {
    q = q.in('job_type', args.jobTypes);
  }
  const { data: candRow } = await q.maybeSingle();
  const cand = candRow as { id: string; status: string; attempts: number | null; max_attempts: number } | null;
  if (!cand) return null;
  if (cand.attempts >= cand.max_attempts) {
    // Burn the row out so we don't keep looping.
    const { data: burnt } = await sb.from('ai_source_sync_jobs').update({
      status: 'failed',
      finished_at: nowIso,
      last_error: 'max_attempts_exceeded',
    }).eq('id', cand.id).in('status', ['queued', 'running']).select('source_id, workspace_id').maybeSingle();
    if (burnt) await releaseSource(sb, burnt as EndedJob, { error: 'max_attempts_exceeded' });
    return null;
  }

  const lockExpires = new Date(Date.now() + args.lockTtlSeconds * 1000).toISOString();
  const prevStatus = cand.status;
  const { data: claimed, error } = await sb
    .from('ai_source_sync_jobs')
    .update({
      status: 'running',
      locked_by: args.workerId,
      locked_at: nowIso,
      lock_expires_at: lockExpires,
      attempts: (cand.attempts || 0) + 1,
      started_at: nowIso,
    })
    .eq('id', cand.id)
    .eq('status', prevStatus)
    // Two workers re-claiming the same expired running job both match the
    // status; the attempts they read tell the first from the second.
    .eq('attempts', cand.attempts || 0)
    .select('*')
    .maybeSingle();
  if (error || !claimed) return null;
  return claimed as SourceSyncJob;
}

/**
 * Keeps a claimed job's lease alive while its worker still holds it (audit
 * ai-6): a claim locks the job for lockTtlSeconds and expired running jobs
 * are re-claimed, so without a heartbeat a crawl longer than the lease was
 * run (and its embeddings charged) twice when more than one worker polls.
 * False when the job is no longer this worker's (re-claimed, cancelled or
 * finished).
 */
export async function renewSourceSyncJobLease(
  config: ServerConfig,
  args: { jobId: string; workerId: string; lockTtlSeconds: number },
): Promise<boolean> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('ai_source_sync_jobs').update({
    lock_expires_at: new Date(Date.now() + args.lockTtlSeconds * 1000).toISOString(),
  }).eq('id', args.jobId).eq('status', 'running').eq('locked_by', args.workerId)
    .select('id').maybeSingle();
  return !error && !!data;
}

export async function completeSourceSyncJob(
  config: ServerConfig,
  args: { jobId: string; summary?: Record<string, unknown>; workerId?: string },
): Promise<{ updated: boolean; finalStatus?: string }> {
  const sb = getServiceClient(config);
  let q = sb.from('ai_source_sync_jobs').update({
    status: 'completed',
    finished_at: new Date().toISOString(),
    last_error: null,
    metadata: args.summary ? { ...args.summary } : undefined,
  }).eq('id', args.jobId).eq('status', 'running');
  // Only the worker holding the job finishes it.
  if (args.workerId) q = q.eq('locked_by', args.workerId);
  const { data } = await q.select('id, status').maybeSingle();
  if (data) return { updated: true, finalStatus: 'completed' };
  // Reload to report actual final status.
  const { data: cur } = await sb
    .from('ai_source_sync_jobs').select('status').eq('id', args.jobId).maybeSingle();
  return { updated: false, finalStatus: (cur as { status?: string } | null)?.status };
}

export async function failSourceSyncJob(
  config: ServerConfig,
  args: { jobId: string; error: string; retryable?: boolean; workerId?: string },
): Promise<{ updated: boolean; finalStatus?: string }> {
  const sb = getServiceClient(config);
  const { data: row } = await sb
    .from('ai_source_sync_jobs')
    .select('attempts, max_attempts, status')
    .eq('id', args.jobId)
    .maybeSingle();
  if (!row) return { updated: false };
  const job = row as { attempts: number; max_attempts: number; status: string };
  const curStatus = job.status;
  // Never overwrite a terminal/cancelled state.
  if (curStatus === 'cancelled' || curStatus === 'completed' || curStatus === 'failed') {
    return { updated: false, finalStatus: curStatus };
  }
  const canRetry = !!args.retryable && job.attempts < job.max_attempts;
  let q = sb.from('ai_source_sync_jobs').update({
    status: canRetry ? 'queued' : 'failed',
    last_error: (args.error || 'unknown_error').slice(0, 1000),
    finished_at: canRetry ? null : new Date().toISOString(),
    locked_by: null,
    locked_at: null,
    lock_expires_at: null,
  }).eq('id', args.jobId);
  // Only the worker holding the job fails it; a job another worker has
  // re-claimed is that worker's.
  q = args.workerId
    ? q.eq('status', 'running').eq('locked_by', args.workerId)
    : q.in('status', ['running', 'queued']);
  const { data } = await q.select('id, status, source_id, workspace_id').maybeSingle();
  const updated = data as ({ status: string } & EndedJob) | null;
  if (updated) {
    if (updated.status === 'failed') await releaseSource(sb, updated, { error: args.error || 'unknown_error' });
    return { updated: true, finalStatus: updated.status };
  }
  const { data: cur } = await sb
    .from('ai_source_sync_jobs').select('status').eq('id', args.jobId).maybeSingle();
  return { updated: false, finalStatus: (cur as { status?: string } | null)?.status };
}

export async function cancelSourceSyncJob(
  config: ServerConfig,
  args: { jobId: string },
): Promise<void> {
  const sb = getServiceClient(config);
  const { data } = await sb.from('ai_source_sync_jobs').update({
    status: 'cancelled',
    finished_at: new Date().toISOString(),
  }).eq('id', args.jobId).in('status', ['queued', 'running']).select('source_id, workspace_id').maybeSingle();
  if (data) await releaseSource(sb, data as EndedJob, 'cancelled');
}
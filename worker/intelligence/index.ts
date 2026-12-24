/**
 * AI KB Builder — standalone worker entry.
 *
 * Production: run as a separate process/container (Dockerfile.worker).
 * Local dev: server/index.ts can also boot this loop in-process when
 * AI_KB_INTELLIGENCE_WORKER_INPROC=1 (or the deprecated
 * AI_KB_WORKER_INPROC=1; both default off) — same processor, no duplication.
 *
 * The worker polls public.ai_kb_jobs for queued rows, claims one with a
 * conditional UPDATE (status='queued' -> 'running'), then runs the
 * crawl → extract → AI generate pipeline. All operations are bounded by
 * the plan_snapshot captured at job creation so a plan downgrade mid-job
 * cannot expand the scope.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { dataClientFor, workerDatabaseConfig } from '../../server/db/index.js';
import { processJob } from './processor.js';
import { aiKbFailure } from '../../server/services/ai-kb/dto.js';
import { DbJobQueueProvider, type JobQueueProvider } from '../../server/services/ai-kb/queue.js';
import { loadConfig } from '../../server/config.js';
import { drainKnowledgeBaseChangeEvents } from '../../server/services/ai-agent/knowledgeIndex/kbEvents.js';
import { drainEntitlementFanoutJobs } from '../../server/services/billing/entitlementFanout.js';
import { IdleBackoff, IdleIntervalSkipper, IntervalGate, intFromEnv } from '../../server/services/jobs/idleBackoff.js';
import { InFlightJobs, settleWithin } from '../../server/services/jobs/inFlight.js';

const POLL_INTERVAL_MS = intFromEnv(process.env.AI_KB_WORKER_POLL_MS, 5000, 1000, 60_000);
/** Ceiling for the idle poll: how long a new job may wait after a quiet spell. */
const MAX_IDLE_POLL_MS = intFromEnv(process.env.AI_KB_WORKER_MAX_IDLE_POLL_MS, 30_000, POLL_INTERVAL_MS, 300_000);
const WORKER_ID = process.env.WORKER_ID || `ai-kb-${process.pid}-${Math.random().toString(36).slice(2, 8)}`;
const IDLE_LOG_INTERVAL_MS = intFromEnv(process.env.AI_KB_WORKER_IDLE_LOG_MS, 60_000, 5000, 600_000);
const WORKER_CODE_VERSION = 'ai-kb-admin-json-retry-v2';
/** Jobs this process runs at once; the interval keeps claiming until the slots are full. */
const MAX_CONCURRENT_JOBS = intFromEnv(process.env.AI_KB_WORKER_MAX_CONCURRENT, 2, 1, 10);
/**
 * An active job whose row nobody wrote for this long is failed as abandoned.
 * ai_kb_jobs has no lease: a worker writes the row on every page crawled and
 * every draft generated (each bounded by its fetch / AI timeout), so a job
 * that has been quiet this long belongs to a worker that was killed or
 * crashed — and before this nothing ever moved it out of `crawling` or
 * `generating`.
 */
const STALE_JOB_MS = intFromEnv(process.env.AI_KB_WORKER_STALE_MS, 30 * 60_000, 10 * 60_000, 24 * 60 * 60_000);
const STALE_SWEEP_EVERY_MS = 5 * 60_000;
const REQUIRED_TABLES = [
  'ai_kb_jobs',
  'ai_kb_job_pages',
  'ai_kb_generated_articles',
  'ai_kb_usage',
  'ai_kb_job_events',
] as const;

export interface WorkerEnv {
  supabaseUrl: string;
  supabaseServiceRoleKey: string;
  workerId: string;
  /**
   * AI Runtime target. The worker synthesizes its own ServerConfig for AI
   * calls (processor.ts), so without these it would build a config with no
   * runtime configured and every AI generation would fail with
   * `runtime_not_configured`.
   */
  aiRuntimeBaseUrl?: string;
  aiRuntimeInternalSecret?: string;
}

export function workerLog(event: string, data: object = {}) {
  // Single-line structured log so Coolify/Loki can parse easily.
  try {
    console.log(`[ai-kb worker] ${event}`, JSON.stringify(data));
  } catch {
    console.log(`[ai-kb worker] ${event}`);
  }
}
const log = workerLog;

function loadEnv(): WorkerEnv {
  const { supabaseUrl, supabaseServiceRoleKey } = workerDatabaseConfig('[ai-kb worker]');
  return {
    supabaseUrl,
    supabaseServiceRoleKey,
    workerId: WORKER_ID,
    aiRuntimeBaseUrl: (process.env.AI_RUNTIME_URL || '').trim().replace(/\/+$/, '') || undefined,
    aiRuntimeInternalSecret: (process.env.AI_RUNTIME_INTERNAL_SECRET || '').trim() || undefined,
  };
}

export function createWorkerClient(env: WorkerEnv): SupabaseClient {
  return dataClientFor(env.supabaseUrl, env.supabaseServiceRoleKey);
}

let lastIdleLogAt = 0;

/**
 * Phase 6-S5-R1 — one-way KB → AI index bridge.
 *
 * Knowledge Base writes only append neutral rows to
 * public.knowledge_base_change_events. This worker drains them on the AI
 * side and re-indexes only plan-entitled workspaces. Events are claimed with
 * an atomic FOR UPDATE SKIP LOCKED lease, so multiple replicas are safe.
 * Failures are released back to the queue with backoff and never propagate
 * back into the Knowledge Base product.
 */
async function drainKbEvents(): Promise<boolean> {
  try {
    const summary = await drainKnowledgeBaseChangeEvents(loadConfig(), {
      batchSize: 100,
      workerId: WORKER_ID,
    });
    if (summary.claimed > 0) log('kb change events drained', summary);
    return summary.claimed > 0;
  } catch (err) {
    log('kb change events drain error', { error: err?.message });
    return false;
  }
}

/**
 * Phase 6-S5-R6 — durable entitlement fan-out consumer.
 *
 * Plan-definition edits and the platform AI kill switch persist a job row
 * before the admin request returns; this loop claims it under an owned,
 * expiring lease and walks the affected workspaces with a keyset cursor.
 * Restart-safe: progress is checkpointed per page, so a redeploy resumes
 * exactly where it stopped instead of losing the remainder.
 */
async function drainFanoutJobs(): Promise<boolean> {
  try {
    const summary = await drainEntitlementFanoutJobs(loadConfig(), {
      workerId: WORKER_ID,
      limit: 1,
    });
    if (summary.claimed > 0) log('entitlement fan-out drained', summary);
    return summary.claimed > 0;
  } catch (err) {
    log('entitlement fan-out drain error', { error: err?.message });
    return false;
  }
}

const inFlight = new InFlightJobs(MAX_CONCURRENT_JOBS);

/** Fails the jobs a vanished worker left active (see STALE_JOB_MS). */
export async function failAbandonedJobs(queue: JobQueueProvider, now: number = Date.now()): Promise<string[]> {
  try {
    const ids = await queue.failStaleJobs(new Date(now - STALE_JOB_MS), 'worker_lost: the job stopped making progress (its worker was restarted or crashed)');
    for (const id of ids) log('abandoned job failed', { jobId: id, staleMs: STALE_JOB_MS });
    return ids;
  } catch (err) {
    log('abandoned job sweep error', { error: err?.message });
    return [];
  }
}

/** One poll of ai_kb_jobs. Resolves true when the queue had a job. */
async function tick(sb: SupabaseClient, queue: JobQueueProvider, env: WorkerEnv): Promise<boolean> {
  // Every slot busy: leave the queue alone until one frees. Counts as work,
  // so the poll does not back off while jobs are running.
  if (inFlight.full) return true;
  const release = inFlight.reserve();
  try {
    // Probe before claim so we can log race losses distinctly.
    const { data: candidate } = await sb
      .from('ai_kb_jobs')
      .select('id, workspace_id, status')
      .eq('status', 'queued')
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle();

    if (!candidate) {
      const now = Date.now();
      if (now - lastIdleLogAt >= IDLE_LOG_INTERVAL_MS) {
        lastIdleLogAt = now;
        log('idle — no queued jobs', { workerId: env.workerId });
      }
      return false;
    }

    const candidateId = (candidate as { id: string }).id;
    log('queued job found', { jobId: candidateId });
    const job = await queue.claimNext(env.workerId);
    if (job) inFlight.add(job.id);
    release();
    if (!job) {
      // Another replica won it; the queue was still not empty.
      log('claim skipped/race lost', { jobId: candidateId });
      return true;
    }
    log('job claimed', { jobId: job.id, workspaceId: job.workspace_id, workerId: env.workerId });

    try {
      await processJob(sb, env, job);
      // processJob writes the authoritative final log ("job finished")
      // with up-to-date local counters, so we don't log stale ones here.
    } catch (err) {
      log('job failed', { jobId: job.id, error: err?.message });
      await queue.failJob(job.id, aiKbFailure('job_failed', err?.message || 'unknown'));
      await queue.recordEvent(job.id, job.workspace_id, 'error', 'Job failed', { error: err?.message });
    } finally {
      inFlight.delete(job.id);
    }
    return true;
  } catch (err) {
    console.error('[ai-kb worker] tick error:', err?.message);
    return false;
  } finally {
    release();
  }
}

async function runSchemaCheck(sb: SupabaseClient): Promise<boolean> {
  let ok = true;
  for (const table of REQUIRED_TABLES) {
    const { error } = await sb.from(table).select('*', { count: 'exact', head: true }).limit(1);
    if (error) {
      ok = false;
      log('schema check failed', { table, error: error.message });
    }
  }
  return ok;
}

async function waitForSchema(sb: SupabaseClient) {
  let attempt = 0;
  while (true) {
    const ok = await runSchemaCheck(sb);
    if (ok) {
      log('database reachable', {});
      log('schema check passed', { tables: REQUIRED_TABLES.length });
      return;
    }
    attempt += 1;
    const delay = Math.min(60_000, 2000 * Math.pow(2, Math.min(attempt, 5)));
    log('schema check retry scheduled', { attempt, delayMs: delay });
    await new Promise((r) => setTimeout(r, delay));
  }
}

let started = false;
let timer: NodeJS.Timeout | null = null;

export function startAiKbWorker(envOverride?: Partial<WorkerEnv>) {
  if (started) return;
  started = true;
  const env: WorkerEnv = { ...loadEnv(), ...envOverride };
  const sb = createWorkerClient(env);
  const queue: JobQueueProvider = new DbJobQueueProvider(sb);
  const standalone = process.env.AI_KB_WORKER_STANDALONE === '1';
  const inproc = process.env.AI_KB_INTELLIGENCE_WORKER_INPROC === '1' || process.env.AI_KB_WORKER_INPROC === '1';
  log('started', {
    workerId: env.workerId,
    interval: POLL_INTERVAL_MS,
    maxIdleInterval: MAX_IDLE_POLL_MS,
    maxConcurrentJobs: MAX_CONCURRENT_JOBS,
    staleJobMs: STALE_JOB_MS,
    codeVersion: WORKER_CODE_VERSION,
    standalone,
    inproc,
  });
  if (standalone) log('mode standalone', { workerId: env.workerId });
  else if (inproc) log('mode inproc', { workerId: env.workerId });

  // setInterval, not a self-rescheduling timeout: a job runs for minutes
  // inside tick() while the next interval still claims the next queued one.
  // What eases off is an idle cycle — three queue polls every 5s around the
  // clock — which skips a growing number of intervals, up to
  // MAX_IDLE_POLL_MS; any cycle that finds work resets it.
  const idle = new IdleIntervalSkipper(
    POLL_INTERVAL_MS,
    new IdleBackoff({ busyMs: POLL_INTERVAL_MS, idleMs: POLL_INTERVAL_MS, maxIdleMs: MAX_IDLE_POLL_MS }),
  );
  const staleSweep = new IntervalGate(STALE_SWEEP_EVERY_MS);
  const cycle = async (): Promise<boolean> => {
    if (staleSweep.due()) await failAbandonedJobs(queue);
    const foundJob = await tick(sb, queue, env).catch((e) => {
      console.error('[ai-kb worker]', e);
      return false;
    });
    const foundKbEvents = await drainKbEvents();
    const foundFanout = await drainFanoutJobs();
    return foundJob || foundKbEvents || foundFanout;
  };
  const run = () => {
    if (idle.skip()) return;
    void cycle().then((found) => idle.record(found));
  };

  // Run schema self-check first, then start the poll loop. Never crashes the
  // process — just retries with backoff so a temporary DB outage does not
  // turn into an infinite container restart loop.
  waitForSchema(sb).then(() => {
    run();
    timer = setInterval(run, POLL_INTERVAL_MS);
    if (inproc) timer.unref?.();
  });
  // NOTE: do NOT call timer.unref() here. In standalone mode the interval
  // is the only thing keeping the event loop alive — unref'ing it makes
  // the process exit immediately, which causes container restart loops.

  // In standalone mode, keep an open handle so the loop never exits even
  // before the schema check completes (otherwise the event loop would drain
  // during the initial backoff window).
  if (standalone) {
    const keepAlive = setInterval(() => {}, 1 << 30);
    process.on('exit', () => clearInterval(keepAlive));
  }

  // Keep the process alive cleanly and handle signals. A job still running
  // here dies with the process; it is failed now rather than left `crawling`
  // until the stale sweep finds it (the operator can re-run it at once).
  let shuttingDown = false;
  const shutdown = async (sig: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    const abandoned = inFlight.ids();
    log('shutdown', { signal: sig, inFlight: abandoned });
    if (timer) clearInterval(timer);
    if (abandoned.length > 0) {
      await settleWithin(queue.failActiveJobs(abandoned, `worker_shutdown: the worker was stopped (${sig}) while this job ran`), 5000);
    }
    process.exit(0);
  };
  process.on('SIGTERM', () => { void shutdown('SIGTERM'); });
  process.on('SIGINT', () => { void shutdown('SIGINT'); });
  process.on('uncaughtException', (e) => {
    console.error('[ai-kb worker] uncaughtException', e);
  });
  process.on('unhandledRejection', (e) => {
    console.error('[ai-kb worker] unhandledRejection', e);
  });
}

// Standalone entry — only runs the loop when this module is the main one.
const isMain = (() => {
  try {
    const u = new URL(import.meta.url);
    return process.argv[1] && u.pathname.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop() || '');
  } catch { return false; }
})();

if (isMain || process.env.AI_KB_WORKER_STANDALONE === '1') {
  startAiKbWorker();
}

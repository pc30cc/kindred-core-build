/**
 * Standalone Data Hub Source-Sync worker entry.
 *
 * Polls public.ai_source_sync_jobs and processes them via the shared
 * processOne() routine in server/services/ai-agent/sourceWorker.ts.
 * Never claims ai_kb_jobs. No Express. No frontend. No HTTP server.
 *
 * Env:
 *   SUPABASE_URL                              required
 *   SUPABASE_SERVICE_ROLE_KEY                 required
 *   SUPABASE_ANON_KEY                         optional (defaulted if missing —
 *                                             this worker only uses the
 *                                             service-role client)
 *   WORKER_ID | AI_KB_WORKER_ID               optional
 *   WORKER_INTERVAL_MS | AI_KB_WORKER_INTERVAL_MS | AI_KB_WORKER_POLL_MS
 *   WORKER_LOCK_TTL_SECONDS | AI_KB_WORKER_LOCK_TTL_SECONDS
 *   AI_RUNTIME_URL, AI_RUNTIME_INTERNAL_SECRET, PLUGIN_SECRETS_MASTER_KEY
 *                                             optional, the backend's values:
 *                                             without them what is indexed
 *                                             gets no vectors
 *   AI_SOURCE_JOB_TYPES                       optional, comma-separated job
 *                                             types (default: by WORKER_KIND,
 *                                             see sourceJobTypesFor)
 */

import os from 'node:os';
import { envFlagEnabled, type ServerConfig } from '../../server/config.js';
import { workerDatabaseConfig } from '../../server/db/index.js';
import { selfHostBillingUnlimited } from '../../server/lib/selfHostMode.js';
import { WEBSITE_JOB_TYPES } from '../../server/services/ai-agent/limits.js';
import { processOne, getWorkerInfo } from '../../server/services/ai-agent/sourceWorker.js';
import { IdleBackoff } from '../../server/services/jobs/idleBackoff.js';

function clampInt(v: string | undefined, def: number, min: number, max: number): number {
  const n = parseInt(v || '', 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

/** A trimmed variable; undefined when it is missing or empty. */
function optionalEnv(name: string): string | undefined {
  return (process.env[name] || '').trim() || undefined;
}

export function buildConfig(): ServerConfig {
  const { supabaseUrl, supabaseServiceRoleKey, signingSecret } = workerDatabaseConfig('[ai-source worker]');
  // Anon key is unused by sourceWorker (only service client is used). Keep a
  // safe placeholder so we don't force operators to wire the anon key into
  // the worker container.
  const supabaseAnonKey = process.env.SUPABASE_ANON_KEY || 'unused-by-source-sync-worker';
  return {
    port: 0,
    supabaseUrl,
    supabaseAnonKey,
    supabaseServiceRoleKey,
    signingSecret,
    corsOrigins: [],
    rateLimitWindowMs: 60_000,
    rateLimitMax: 100,
    selfHostBillingUnlimited: selfHostBillingUnlimited(),
    // What the backend (server/config.ts) reads to embed what this worker
    // indexes: the AI Runtime, and the key the stored provider keys open with.
    // Without them the text is indexed without vectors, as before.
    aiRuntimeBaseUrl: optionalEnv('AI_RUNTIME_URL')?.replace(/\/+$/, ''),
    aiRuntimeInternalSecret: optionalEnv('AI_RUNTIME_INTERNAL_SECRET'),
    pluginSecretsMasterKey: optionalEnv('PLUGIN_SECRETS_MASTER_KEY'),
    // Logging switches. These workers build their ServerConfig by hand
    // instead of calling loadConfig(), so without these three lines the
    // request-path logging flags would silently NOT reach the writers this
    // container runs. envFlagEnabled() is the same parsing rule loadConfig()
    // uses: only the literal `off` disables, so omitting the env var here
    // leaves every write exactly as it is today.
    productAnalyticsLoggingEnabled: envFlagEnabled('PRODUCT_ANALYTICS_LOGGING'),
    deliveryDiagnosticsLoggingEnabled: envFlagEnabled('DELIVERY_DIAGNOSTICS_LOGGING'),
    complianceAuditLoggingEnabled: envFlagEnabled('COMPLIANCE_AUDIT_LOGGING'),
  };
}

const FILE_JOB_TYPES = ['file_ingest'];

/**
 * The job types this container claims; undefined is every type.
 *
 * `source-sync` is the one kind the deployment docs name for this queue, so it
 * takes website syncs and uploaded AI files alike: a job type no container
 * claims stays queued for good. A dedicated `file-ingest` container takes files
 * only and never starts a crawl. WORKER_KIND may be a list (worker/index.ts).
 * AI_SOURCE_JOB_TYPES, when set, decides instead; its `all` is no filter.
 */
export function sourceJobTypesFor(
  workerKind: string | undefined,
  jobTypesOverride: string | undefined,
): string[] | undefined {
  const list = (v: string | undefined) => (v || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const override = list(jobTypesOverride);
  if (override.length > 0) return override.includes('all') ? undefined : override;
  const kinds = list(workerKind);
  if (kinds.includes('all')) return undefined;
  if (kinds.includes('file-ingest') && !kinds.includes('source-sync')) return [...FILE_JOB_TYPES];
  return [...WEBSITE_JOB_TYPES, ...FILE_JOB_TYPES];
}

let started = false;
let stopping = false;
let timer: NodeJS.Timeout | null = null;

export function startSourceSyncWorker(): void {
  if (started) return;
  started = true;

  // Map new env names onto the AI_KB_WORKER_* names that sourceWorker.ts
  // already reads, so we have a single resolution path.
  if (!process.env.AI_KB_WORKER_ID && process.env.WORKER_ID) {
    process.env.AI_KB_WORKER_ID = process.env.WORKER_ID;
  }
  if (!process.env.AI_KB_WORKER_INTERVAL_MS) {
    process.env.AI_KB_WORKER_INTERVAL_MS =
      process.env.WORKER_INTERVAL_MS || process.env.AI_KB_WORKER_POLL_MS || '5000';
  }
  if (!process.env.AI_KB_WORKER_LOCK_TTL_SECONDS && process.env.WORKER_LOCK_TTL_SECONDS) {
    process.env.AI_KB_WORKER_LOCK_TTL_SECONDS = process.env.WORKER_LOCK_TTL_SECONDS;
  }

  const config = buildConfig();
  const info = getWorkerInfo();
  const workerId =
    process.env.AI_KB_WORKER_ID ||
    `${os.hostname?.() || 'host'}-${process.pid}-source-sync`;
  const pollMs = clampInt(process.env.AI_KB_WORKER_INTERVAL_MS, 5000, 1000, 60_000);
  const idleLogMs = clampInt(process.env.AI_KB_WORKER_IDLE_LOG_MS, 60_000, 5000, 600_000);
  const maxIdlePollMs = clampInt(process.env.AI_SOURCE_WORKER_MAX_IDLE_POLL_MS, 30_000, pollMs, 300_000);

  const kind = (process.env.WORKER_KIND || 'source-sync').trim().toLowerCase();
  const jobTypes = sourceJobTypesFor(kind, process.env.AI_SOURCE_JOB_TYPES);

  console.log('[ai-source worker] started', {
    workerId, pollMs, lockTtl: info.lockTtlSeconds, kind, jobTypes: jobTypes || 'all',
  });

  // A processed job keeps the pollMs cadence; only a queue that stays empty
  // eases off, to maxIdlePollMs, instead of being asked every pollMs forever.
  const backoff = new IdleBackoff({ busyMs: pollMs, idleMs: pollMs, maxIdleMs: maxIdlePollMs });
  let lastIdleLog = 0;
  const tick = async () => {
    if (stopping) return;
    let processed = false;
    try {
      const res = await processOne(config, { jobTypes });
      processed = !!res.processed;
      if (!res.processed) {
        const now = Date.now();
        if (now - lastIdleLog >= idleLogMs) {
          lastIdleLog = now;
          console.log('[ai-source worker] idle');
        }
      }
    } catch (e) {
      console.warn('[ai-source worker] tick error:', e?.message);
    } finally {
      if (!stopping) timer = setTimeout(tick, backoff.next(processed));
    }
  };
  timer = setTimeout(tick, 1000);

  const shutdown = (sig: string) => {
    console.log('[ai-source worker] shutdown', { signal: sig });
    stopping = true;
    if (timer) clearTimeout(timer);
    process.exit(0);
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));

  // Keep the event loop alive even if all timers are unref'd elsewhere.
  const keepAlive = setInterval(() => {}, 1 << 30);
  process.on('exit', () => clearInterval(keepAlive));
}

const isMain = (() => {
  try {
    const u = new URL(import.meta.url);
    return !!process.argv[1] && u.pathname.endsWith(
      (process.argv[1].replace(/\\/g, '/').split('/').pop() || '')
    );
  } catch { return false; }
})();

if (isMain) startSourceSyncWorker();
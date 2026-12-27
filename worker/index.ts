/**
 * Multi-worker dispatcher.
 *
 * One Dockerfile.worker, many Coolify services. WORKER_KIND selects which
 * loop(s) run inside this container. It accepts a single kind, a
 * comma-separated list of kinds (any subset, grouped however you like
 * across containers), or the literal "all":
 *
 *   intelligence            → AI KB Builder (public.ai_kb_jobs)
 *   source-sync             → Data Hub source sync (public.ai_source_sync_jobs)
 *   commerce-sync           → Commerce catalog sync (public.commerce_sync_jobs)
 *   seo-crawler,channels    → e.g. these two kinds sharing one container
 *   invitations             → a different kind in another container
 *   email-outbox            → the email outbox (public.email_outbox); the
 *                             container must be on the mail relay's network,
 *                             and the backend's own loop off (EMAIL_OUTBOX_INPROC=0)
 *   all                     → every loop in the same process (dev/small deploys only)
 *
 * Default is "intelligence" so existing Coolify deployments built from the
 * old Dockerfile.worker keep working without env changes.
 */

// 'file-ingest' and 'source-sync' run the same loop over
// public.ai_source_sync_jobs. WORKER_KIND=source-sync takes website syncs and
// uploaded files; WORKER_KIND=file-ingest is an optional dedicated container
// for files alone (sourceJobTypesFor in worker/source-sync/index.ts).
// 'regression-runner' (E10) polls ai_agent_regression_batches and schedules.
// 'channels' polls public.channel_jobs for plugin channel traffic (Telegram
// inbound/outbound). It is intentionally a SEPARATE kind so channel volume
// can never starve AI workers, and vice versa.
// 'seo-crawler' also claims 'seo_backlink_scan' jobs — a backlink scan is one
// vendor HTTP call, far lighter than a multi-page crawl, so it shares this
// worker's single poller rather than needing its own kind/container (see
// worker/seo-crawler/index.ts and worker/seo-backlinks/processScan.ts).
import { writeFileSync } from 'node:fs';
import { waitForDatabase } from '../server/db/status.js';

const ALLOWED = new Set([
  'intelligence',
  'source-sync',
  'file-ingest',
  'regression-runner',
  'channels',
  'invitations',
  'email-outbox',
  'seo-crawler',
  'commerce-sync',
  'retention',
  'all',
]);

const RAW_INPUT = (process.env.WORKER_KIND || 'intelligence').trim().toLowerCase();
const REQUESTED = RAW_INPUT.split(',').map((s) => s.trim()).filter(Boolean);
const invalid = REQUESTED.filter((k) => !ALLOWED.has(k));

if (invalid.length > 0 || REQUESTED.length === 0) {
  console.error(
    `[worker] invalid WORKER_KIND="${RAW_INPUT}". Unknown: ${invalid.join(', ') || '(empty)'}. Allowed: ${[...ALLOWED].join(' | ')} (comma-separated list also accepted, e.g. "seo-crawler,channels")`,
  );
  process.exit(1);
}

const KINDS = new Set(REQUESTED);
// 'all' can appear alongside other kinds in the list without harm — it just
// turns every loop on regardless of what else was requested.
const runsAll = KINDS.has('all');
const runs = (kind: string) => runsAll || KINDS.has(kind);

// Each worker container opens its own connection pool. A worker runs one job
// at a time per loop, so a few connections serve it; the backend keeps the
// default of 10 for concurrent HTTP traffic. Summed over the backend and every
// worker container this must stay below the server's max_connections (60 on
// the hosted project, ~12 of them taken by Supabase itself) — docs/DATABASE.md
// §8. DATABASE_POOL_MAX, when set, always wins.
if (!process.env.DATABASE_POOL_MAX?.trim()) {
  process.env.DATABASE_POOL_MAX = runsAll || KINDS.size > 1 ? '5' : '3';
}

console.log('[worker] starting', { kinds: [...KINDS] });

// Node's default for an unhandled rejection, and for an error thrown in an
// event callback, is to kill the process — and with it every loop this
// container runs. Log it instead, never silently, as the API process does
// (server/lib/asyncErrors.ts). (The intelligence loop registers its own
// handlers too; this covers all other kinds.)
process.on('unhandledRejection', (reason) => {
  console.error('[worker] unhandledRejection:', reason);
});
process.on('uncaughtException', (err, origin) => {
  console.error(`[worker] uncaughtException (${origin}):`, err);
});

async function main() {
  // DATABASE_URL (direct PostgreSQL) or the legacy SUPABASE_URL + key.
  await waitForDatabase('worker');
  if (runs('intelligence')) {
    const mod = await import('./intelligence/index.js');
    mod.startAiKbWorker?.();
  }
  if (runs('source-sync') || runs('file-ingest')) {
    const mod = await import('./source-sync/index.js');
    mod.startSourceSyncWorker?.();
  }
  if (runs('regression-runner')) {
    const mod = await import('./regression-runner/index.js');
    mod.startRegressionWorker?.();
  }
  if (runs('commerce-sync')) {
    const mod = await import('./commerce-sync/index.js');
    mod.startCommerceSyncWorker?.();
  }
  if (runs('channels')) {
    const mod = await import('./channels/index.js');
    mod.startChannelsWorker?.();
  }
  if (runs('invitations')) {
    const [{ loadConfig }, worker, bootstrap, secrets] = await Promise.all([
      import('../server/config.js'),
      import('../server/services/invitations/worker.js'),
      import('../server/services/invitations/bootstrap.js'),
      import('../server/services/invitations/secretBootstrap.js'),
    ]);
    const config = loadConfig();
    // Same key material as the API process: env wins, otherwise the durable
    // database-provisioned keys are loaded before any delivery job runs.
    await secrets.ensureInvitationSecrets(config);
    const entitlement = await bootstrap.syncSeatEntitlementMode(config);
    if (!entitlement.ok) throw new Error('invitation entitlement bootstrap failed');
    worker.startInvitationWorker(config);
  }
  if (runs('email-outbox')) {
    const [{ loadConfig }, outbox] = await Promise.all([
      import('../server/config.js'),
      import('../server/services/email/outbox.js'),
      // Each registers the last look at its waiting mails
      // (server/services/email/deliveryChecks.ts), which this process asks.
      import('../server/services/visitorReplyEmail.js'),
      import('../server/services/visitorRatingReminder.js'),
    ]);
    outbox.startEmailOutboxWorker(loadConfig());
  }
  if (runs('seo-crawler')) {
    const mod = await import('./seo-crawler/index.js');
    mod.startSeoCrawlerWorker?.();
  }
  if (runs('retention')) {
    const mod = await import('./retention/index.js');
    mod.startRetentionWorker?.();
  }

  // AI-calling workers (the KB builder, the regression runner) resolve the
  // platform's AI routing from a per-process snapshot (server/services/ai/
  // catalog.ts). They listen on the cache bus like the API, so a Super Admin
  // change (routing, a price, a dead model) reaches them at once instead of
  // after the snapshot's 15 s, and their failover health marks are persisted
  // and shared (docs/operations/AI_MODELS.md). One dedicated connection each.
  if (runs('intelligence') || runs('regression-runner')) {
    const [{ loadConfig }, bus, health] = await Promise.all([
      import('../server/config.js'),
      import('../server/lib/cacheBus.js'),
      import('../server/services/ai/healthPersistence.js'),
    ]);
    bus.startCacheBusListener();
    // Best-effort: a worker whose env does not carry the backend's full
    // config keeps working; its marks then stay in its own memory.
    try {
      health.startAiHealthPersistence(loadConfig());
    } catch (err) {
      console.warn('[worker] AI health marks not persisted from this worker:', (err as Error)?.message);
    }
  }

  if (runsAll) {
    console.warn('[worker] WORKER_KIND=all is allowed but not recommended for production isolation');
  }
}

main().catch((e) => {
  console.error('[worker] fatal startup error:', e?.message || e);
  process.exit(1);
});

// Keep the event loop alive in case the chosen worker uses unref'd timers.
const keepAlive = setInterval(() => {}, 1 << 30);
process.on('exit', () => clearInterval(keepAlive));

// Liveness for Dockerfile.worker's HEALTHCHECK: the time, written every
// WORKER_HEALTH_EVERY_MS by this process's event loop. The check used to be
// `pgrep -f "worker/index.ts"`, which also matches the healthcheck's own
// `/bin/sh -c` command line, so it passed with no worker at all — and a
// worker whose event loop is stuck (a runaway regex on a crawled page, a
// synchronous loop) kept reporting healthy. A file older than the check's
// limit (60 s) means this loop has not run.
export const WORKER_HEALTH_FILE = process.env.WORKER_HEALTH_FILE || '/tmp/worker-health';
const WORKER_HEALTH_EVERY_MS = 15_000;
function writeHealth() {
  try {
    writeFileSync(WORKER_HEALTH_FILE, String(Date.now()));
  } catch (err) {
    console.error('[worker] health file write failed:', (err as Error)?.message);
  }
}
writeHealth();
const healthTimer = setInterval(writeHealth, WORKER_HEALTH_EVERY_MS);
process.on('exit', () => clearInterval(healthTimer));

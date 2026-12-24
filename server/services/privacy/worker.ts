/**
 * Privacy job worker — single-process loop.
 *
 * Lifecycle:
 *   pending --(claim)--> running --(success)--> completed
 *                                 --(error)----> failed
 *
 * Claim is atomic-enough for self-host: an UPDATE ... WHERE status='pending'
 * AND id = (SELECT id FROM privacy_jobs WHERE status='pending'
 *           ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED).
 * We perform it as two-step (read oldest, then conditional update with a
 * status check) which is safe because there's a single worker per process
 * and operator concurrency is low. A second concurrent worker would either
 * lose the conditional update race (and skip) or pick a different row.
 *
 * Stuck-job recovery: a running job says it is alive every
 * HEARTBEAT_EVERY_MS (`started_at`). On startup and every RECOVER_EVERY_MS
 * after it, a 'running' job silent for 10 minutes (its process is gone, a
 * deploy for example) is marked 'failed' so it can be manually retried by
 * re-creating a job. Idempotent operations make a retry of the same scope
 * safe.
 *
 * What a job knew about the person (their addresses, visitor ids) is kept
 * while it works. Once an erasure is done it leaves every finished job about
 * the same person; subject_email_hash stays to find a request again.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveSubject } from './identity.js';
import { buildExportZip } from './exporter.js';
import { runAnonymize } from './anonymizer.js';
import { writePrivacyAudit } from './audit.js';
import {
  resolvePrivacyStoragePolicy,
  PrivacyStorageNotConfigured,
} from './storageResolver.js';
import { deleteWithConfig, uploadWithConfigForOwner, logWorkspaceStorageUsage, type StorageOwner } from '../storage/index.js';
import { privacyExportKey } from '../storage/keys.js';
import type { PrivacyJobRow } from './types.js';
import { IdleBackoff } from '../jobs/idleBackoff.js';

/**
 * Contact/visitor jobs always carry workspace_id (DB-enforced by the
 * caller — see server/routes/privacy.ts); a null workspace_id only ever
 * occurs for subject_type='user' jobs, whose export artifact is owned by
 * the user the job concerns (subject_id), not the actor who requested it.
 */
export function ownerForJob(job: Pick<PrivacyJobRow, 'workspace_id' | 'subject_id'>): StorageOwner {
  if (job.workspace_id) return { kind: 'workspace', workspaceId: job.workspace_id };
  return { kind: 'user', userId: job.subject_id };
}

const POLL_INTERVAL_MS = 5_000;
/** Ceiling for the idle backoff — see startPrivacyWorker. */
const MAX_IDLE_POLL_MS = 60_000;
const STUCK_AFTER_MS = 10 * 60_000;
const HEARTBEAT_EVERY_MS = 2 * 60_000;
const RECOVER_EVERY_MS = 5 * 60_000;
/** No job works this long: one that still runs then hangs, and stops saying it is alive. */
const MAX_RUN_MS = 6 * 60 * 60_000;
/** Room for a whole archive: the storage's own limit is for one file a person uploads. */
const MAX_ZIP_MB = 1024;
const ARTIFACT_TTL_MS = 7 * 24 * 60 * 60_000; // 7 days

let started = false;

/** Fails the running jobs nobody works on any more. */
export async function recoverStuckJobs(config: ServerConfig): Promise<void> {
  const sb = getServiceClient(config);
  const cutoff = new Date(Date.now() - STUCK_AFTER_MS).toISOString();
  const { error } = await sb
    .from('privacy_jobs')
    .update({ status: 'failed', error_message: 'Worker restarted while running', completed_at: new Date().toISOString() })
    .eq('status', 'running')
    .lt('started_at', cutoff);
  if (error) throw new Error(error.message);
}

/** Says every HEARTBEAT_EVERY_MS that `jobId` is being worked on; returns how to stop. */
export function keepAlive(config: ServerConfig, jobId: string): () => void {
  let beats = 0;
  const beat = async () => {
    const { error } = await getServiceClient(config)
      .from('privacy_jobs')
      .update({ started_at: new Date().toISOString() })
      .eq('id', jobId)
      .eq('status', 'running');
    if (error) throw new Error(error.message);
  };
  const timer = setInterval(() => {
    if (++beats * HEARTBEAT_EVERY_MS > MAX_RUN_MS) return clearInterval(timer);
    // A missed one is not the end: a job is silent after ten minutes.
    beat().catch((e) => console.warn('[privacy worker] heartbeat failed:', e instanceof Error ? e.message : e));
  }, HEARTBEAT_EVERY_MS);
  timer.unref?.();
  return () => clearInterval(timer);
}

const NO_IDENTITY = { contact_ids: [], visitor_ids: [], emails: [] };

/** Clears the identity on the finished jobs (exports, earlier tries) about the person an erasure is done with. */
async function forgetIdentity(config: ServerConfig, job: PrivacyJobRow): Promise<void> {
  const query = getServiceClient(config)
    .from('privacy_jobs')
    .update({ resolved_identity: NO_IDENTITY })
    .eq('subject_type', job.subject_type)
    .eq('subject_id', job.subject_id)
    .in('status', ['completed', 'failed', 'cancelled']);
  const { error } = await (job.workspace_id ? query.eq('workspace_id', job.workspace_id) : query.is('workspace_id', null));
  if (error) throw new Error(`clearing the identity on the person's jobs failed: ${error.message}`);
}

async function claimNext(config: ServerConfig): Promise<PrivacyJobRow | null> {
  const sb = getServiceClient(config);
  const { data: candidate } = await sb
    .from('privacy_jobs')
    .select('*')
    .eq('status', 'pending')
    .order('requested_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (!candidate) return null;

  // Conditional claim — only succeeds if still pending.
  const { data: claimed, error } = await sb
    .from('privacy_jobs')
    .update({ status: 'running', started_at: new Date().toISOString() })
    .eq('id', candidate.id)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error || !claimed) return null;
  return claimed as PrivacyJobRow;
}

export async function processJob(config: ServerConfig, job: PrivacyJobRow): Promise<void> {
  const sb = getServiceClient(config);

  // 1. Resolve identity (canonical) and persist on the job.
  const resolved = await resolveSubject(config, job.workspace_id, job.subject_type, job.subject_id);
  // A visitor id is a browser: with more than one contact it is not one
  // person, and the job would hand out, or erase, all of them.
  if (job.subject_type === 'visitor' && resolved.contact_ids.length > 1) {
    throw new Error('This visitor belongs to more than one contact: ask for the contact itself');
  }
  await sb
    .from('privacy_jobs')
    .update({ resolved_identity: resolved as unknown as Record<string, unknown> })
    .eq('id', job.id);
  job.resolved_identity = resolved;

  if (job.action === 'export') {
    const { buffer, sha256, manifestSummary } = await buildExportZip(config, job);

    // Resolve the privacy-export-specific storage policy. Throws if no
    // provider is configured and fallback is not allowed — the catch
    // block below will mark the job failed with a clear error.
    const policy = await resolvePrivacyStoragePolicy(config, job.workspace_id);
    const owner = ownerForJob(job);
    const objectKey = privacyExportKey(owner, job.id);

    // uploadWithConfigForOwner (not the bare uploadWithConfig) — second
    // corrective pass, P0: a workspace-owned privacy export must respect
    // the SAME owner-scope enforcement and workspace-deletion write lock
    // every other workspace-owned write gets, so an export that was
    // already in flight when deletion began cannot write a new object
    // into a workspace whose storage scopes have already been swept.
    const upload = await uploadWithConfigForOwner(config, owner, { ...policy.config, maxFileSizeMB: MAX_ZIP_MB }, {
      fileKey: objectKey,
      data: buffer,
      contentType: 'application/zip',
    });
    if (!upload.success) {
      throw new Error(`Privacy artifact upload failed via ${policy.provider}: ${upload.error || 'unknown'}`);
    }

    // Privacy exports bypass uploadForOwner() entirely (they need the
    // dedicated privacy provider-policy resolver, not the standard
    // per-owner one), so they don't get storage_usage_logs participation
    // for free the way every other workspace-owned upload does. Log it
    // explicitly here for workspace-owned jobs only — user-subject jobs
    // (job.workspace_id null) are never attributed to any workspace's
    // quota. See server/services/storage/categoryPolicy.ts's
    // 'privacy_export' entry.
    if (job.workspace_id) {
      await logWorkspaceStorageUsage(config, {
        workspaceId: job.workspace_id,
        providerName: policy.provider,
        operation: 'upload',
        fileKey: objectKey,
        fileSize: buffer.length,
        contentType: 'application/zip',
        success: true,
      });
    }

    const expiresAt = new Date(Date.now() + ARTIFACT_TTL_MS).toISOString();
    const { error: completeError } = await sb
      .from('privacy_jobs')
      .update({
        status: 'completed',
        error_message: null, // left by a recovery that took the job for lost
        completed_at: new Date().toISOString(),
        artifact_path: objectKey, // logical path (kept for compatibility)
        artifact_storage_provider: policy.provider,
        artifact_storage_key: objectKey,
        artifact_hash: sha256,
        artifact_size_bytes: buffer.length,
        expires_at: expiresAt,
      })
      .eq('id', job.id);
    if (completeError) {
      // The row does not know the file, so nothing would ever delete it.
      const removed = await deleteWithConfig(policy.config, objectKey).catch(() => ({ success: false }));
      if (removed.success && job.workspace_id) {
        await logWorkspaceStorageUsage(config, {
          workspaceId: job.workspace_id,
          providerName: policy.provider,
          operation: 'delete',
          fileKey: objectKey,
          fileSize: buffer.length,
          success: true,
        });
      }
      if (!removed.success) console.error('[privacy worker] an export without a job could not be deleted:', objectKey);
      throw new Error(`saving the finished export failed: ${completeError.message}`);
    }
    await writePrivacyAudit(config, {
      workspaceId: job.workspace_id,
      userId: job.actor_user_id,
      action: 'privacy.export.completed',
      jobId: job.id,
      metadata: {
        sha256,
        size: buffer.length,
        counts: manifestSummary,
        storage_provider: policy.provider,
        storage_source: policy.source,
      },
    });
    return;
  }

  if (job.action === 'delete') {
    const summary = await runAnonymize(config, job);
    await forgetIdentity(config, job);
    const { error: completeError } = await sb
      .from('privacy_jobs')
      .update({ status: 'completed', error_message: null, completed_at: new Date().toISOString(), resolved_identity: NO_IDENTITY, scope: { ...(job.scope || {}), summary } as unknown as Record<string, unknown> })
      .eq('id', job.id);
    if (completeError) throw new Error(`saving the finished deletion failed: ${completeError.message}`);
    await writePrivacyAudit(config, {
      workspaceId: job.workspace_id,
      userId: job.actor_user_id,
      action: 'privacy.delete.completed',
      jobId: job.id,
      metadata: { summary },
    });
    return;
  }

  throw new Error(`Unknown action: ${job.action}`);
}

async function tick(config: ServerConfig): Promise<boolean> {
  try {
    const job = await claimNext(config);
    if (!job) return false;
    const stopKeepAlive = keepAlive(config, job.id);
    try {
      await processJob(config, job);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err);
      const sb = getServiceClient(config);
      await sb
        .from('privacy_jobs')
        .update({ status: 'failed', error_message: message.slice(0, 1000) || 'unknown error', completed_at: new Date().toISOString() })
        .eq('id', job.id);
      await writePrivacyAudit(config, {
        workspaceId: job.workspace_id,
        userId: job.actor_user_id,
        action: job.action === 'export' ? 'privacy.export.failed' : 'privacy.delete.failed',
        jobId: job.id,
        metadata: { error: message },
      });
    } finally {
      stopKeepAlive();
    }
    return true;
  } catch (err) {
    console.error('[privacy worker] tick error:', err);
    // Counted as idle so a failing dependency is polled progressively less
    // often instead of every 5s for the duration of an outage.
    return false;
  }
}

// Re-export so callers (routes / future periodic sweep) can detect the
// configuration error class without reaching into the resolver module.
export { PrivacyStorageNotConfigured };

export function startPrivacyWorker(config: ServerConfig) {
  if (started) return;
  started = true;
  const recover = () => { recoverStuckJobs(config).catch((e) => console.error('[privacy worker] recovery error:', e)); };
  recover();
  setInterval(recover, RECOVER_EVERY_MS).unref?.();

  // A fixed 5s poll cost ~17,280 privacy_jobs reads a day against a queue
  // that is empty almost always. Busy behaviour is unchanged: the first empty
  // poll still waits POLL_INTERVAL_MS and any claimed job resets the cadence.
  // Self-rescheduling rather than setInterval so a slow job cannot queue
  // ticks up behind itself.
  const backoff = new IdleBackoff({
    busyMs: POLL_INTERVAL_MS,
    idleMs: POLL_INTERVAL_MS,
    maxIdleMs: MAX_IDLE_POLL_MS,
  });
  const schedule = (delayMs: number) => {
    const id = setTimeout(() => {
      void tick(config).then((worked) => schedule(backoff.next(worked)));
    }, delayMs);
    id.unref?.();
  };
  schedule(POLL_INTERVAL_MS);
  console.log('[privacy worker] started, polling every', POLL_INTERVAL_MS, 'ms when busy, backing off to', MAX_IDLE_POLL_MS, 'ms when idle');
}
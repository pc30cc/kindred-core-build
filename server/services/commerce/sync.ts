/**
 * Catalog synchronization — paginated, resumable, bounded, idempotent
 * (docs/commerce/CONNECTOR_PROTOCOL.md §Sync). Consumed by
 * worker/commerce-sync/index.ts; enqueueSyncJob is also called directly
 * from the connections admin route ("Sync now") and right after a
 * successful pairing handshake.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { CommerceError } from '../../../shared/commerce/types.js';
import { readInstallationSecret } from './credentials.js';
import { normalizeWooCommerceProduct, refusedByShop } from './connectors/woocommerce.js';
import { getProviderDescriptor } from './connectors/registry.js';
import { upsertProductInIndex } from './productIndex.js';
import { commerceHttpRequest } from './httpClient.js';
import { buildSignedHeaders } from './signing.js';
import { dialectForProtocol } from './pluginDialect.js';
import { catalogExportPaths } from './catalogPaths.js';
import { failedCheck } from './storeAnswer.js';
import { isSwitchedOff, type InstallationStatus } from './storeSwitch.js';

const MAX_PAGES_PER_RUN = 20; // bounds one worker tick to <= 1000 products
const MAX_ATTEMPTS = 5;
const RETRY_BASE_DELAY_MS = 30_000;
const RETRY_MAX_DELAY_MS = 15 * 60_000;
/** The claim's lease. commerce_claim_sync_job reclaims a running job once it lapses. */
export const SYNC_LEASE_SECONDS = 300;
/** How often a running job renews its lease: well inside SYNC_LEASE_SECONDS. */
export const SYNC_LEASE_RENEW_MS = 60_000;

export interface SyncJobRow {
  id: string;
  workspace_id: string;
  connection_id: string;
  job_type: 'initial_sync' | 'incremental_sync' | 'reconciliation' | 'manual_resync';
  status: string;
  attempts: number;
  max_attempts: number;
  /** Returned by the claim RPC (`RETURNING *`); fallback walk-start marker. */
  created_at?: string | null;
  /** The worker holding the lease (claim RPC); every write of the run is scoped to it. */
  leased_by?: string | null;
}

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && Number.isFinite(new Date(value).getTime());
}

export async function enqueueSyncJob(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  jobType: SyncJobRow['job_type'],
): Promise<{ id: string } | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_sync_jobs')
    .insert({ workspace_id: workspaceId, connection_id: connectionId, job_type: jobType, max_attempts: MAX_ATTEMPTS })
    .select('id')
    .maybeSingle();
  if (error) {
    if ((error as { code?: string }).code !== '23505') throw new Error(`sync job enqueue failed: ${error.message}`);
    // One active job per connection already exists.
    return jobType === 'manual_resync' ? retryNow(config, workspaceId, connectionId) : null;
  }
  return data as { id: string } | null;
}

/**
 * Whoever asks for a sync does not wait for the next try of one that failed
 * (`running` with nobody on it: failJob). Null: it really is running.
 */
async function retryNow(config: ServerConfig, workspaceId: string, connectionId: string): Promise<{ id: string } | null> {
  const { data, error } = await getServiceClient(config)
    .from('commerce_sync_jobs')
    .update({ status: 'queued', job_type: 'manual_resync', attempts: 0, leased_until: null, updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId)
    .eq('connection_id', connectionId)
    .eq('status', 'running')
    .is('leased_by', null)
    .select('id')
    .maybeSingle();
  if (error) throw new Error(`sync job retry failed: ${error.message}`);
  return data as { id: string } | null;
}

export async function claimNextSyncJob(config: ServerConfig, workerId: string): Promise<SyncJobRow | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('commerce_claim_sync_job', { p_worker_id: workerId, p_lease_seconds: SYNC_LEASE_SECONDS });
  if (error) throw new Error(`sync job claim failed: ${error.message}`);
  const row = Array.isArray(data) ? data[0] : data;
  return (row as SyncJobRow | null) ?? null;
}

async function fetchProductPage(
  config: ServerConfig,
  connectionId: string,
  installationId: string,
  origin: string,
  secret: string,
  page: number,
  modifiedAfter: string | null,
  protocolVersion: string | null = null,
): Promise<{ products: unknown[]; hasMore: boolean }> {
  // The plugin dialect the store speaks (pluginDialect.ts): REST namespace and header names.
  const dialect = dialectForProtocol(protocolVersion);
  const { signedPath, requestPath } = catalogExportPaths(page, modifiedAfter, dialect);
  const headers = () => buildSignedHeaders(secret, installationId, 'GET', signedPath, '', dialect);
  const res = await commerceHttpRequest({ url: `${origin}${requestPath}`, method: 'GET', headers, retryable: true });
  if (res.status === 401 || res.status === 403) throw refusedByShop(res.status, res.json);
  if (res.status === 404) throw new CommerceError('product_not_found', 'the store has no such route: its plugin is not active');
  if (res.status >= 400) throw new CommerceError('commerce_live_unavailable', `catalog export failed: ${res.status}`);
  const body = (res.json && typeof res.json === 'object' ? res.json : {}) as { products?: unknown; has_more?: unknown };
  return { products: Array.isArray(body.products) ? body.products : [], hasMore: body.has_more === true };
}

/**
 * Runs up to MAX_PAGES_PER_RUN pages of one sync job, persists the cursor
 * after every page (resumable — a crash mid-run loses at most one page of
 * work), and marks the job succeeded once the store reports no more pages.
 * Version-aware upserts mean a page landing after a newer live event is a
 * safe no-op, not a regression.
 */
export async function runSyncJobOnce(config: ServerConfig, job: SyncJobRow): Promise<void> {
  const lease = holdSyncLease(config, job);
  try {
    await runLeasedSyncJob(config, job, lease);
  } finally {
    lease.stop();
  }
}

export interface SyncLease {
  /** True once a renewal found the job no longer ours (reclaimed, retried or finished elsewhere, or taken away). */
  readonly lost: boolean;
  /**
   * Renews now and says whether the job is still ours. Asked right before a
   * run writes: a store that was switched off, disconnected or replaced while
   * a page was on its way must not get that page into the index.
   */
  confirm(): Promise<boolean>;
  stop(): void;
}

/**
 * Keeps the claim's lease alive while the run lasts. A run of
 * MAX_PAGES_PER_RUN pages against a slow store (each request with its own
 * timeout and retries, then a thousand upserts) can outlast the
 * SYNC_LEASE_SECONDS the claim took, and commerce_claim_sync_job then hands
 * the same job to the next worker that polls (a redeploy's new container,
 * while the old one is still finishing): two walks of one cursor. The
 * renewal is scoped to the worker that holds the lease, so it never extends
 * someone else's; when it matches nothing, the run stops writing.
 */
export function holdSyncLease(config: ServerConfig, job: SyncJobRow, renewMs: number = SYNC_LEASE_RENEW_MS): SyncLease {
  const state = { lost: false, stopped: false };
  if (!job.leased_by) return { lost: false, confirm: async () => true, stop() {} };
  const sb = getServiceClient(config);
  const renew = async () => {
    if (state.stopped || state.lost) return;
    const { data, error } = await sb
      .from('commerce_sync_jobs')
      .update({ leased_until: new Date(Date.now() + SYNC_LEASE_SECONDS * 1000).toISOString() })
      .eq('id', job.id)
      .eq('status', 'running')
      .eq('leased_by', job.leased_by as string)
      .select('id')
      .maybeSingle();
    // A failed renewal (the database briefly away) is not a lost lease: the
    // next one retries, and the lease still has most of its time left.
    if (!error && !data && !state.stopped) state.lost = true;
  };
  const timer = setInterval(() => { void renew().catch(() => {}); }, renewMs);
  timer.unref?.();
  return {
    get lost() { return state.lost; },
    async confirm() {
      await renew().catch(() => {});
      return !state.lost;
    },
    stop() { state.stopped = true; clearInterval(timer); },
  };
}

/**
 * The job's own row, scoped to the lease this run holds: a worker whose lease
 * lapsed and was reclaimed must not mark the other worker's run succeeded,
 * re-queue it or dead-letter it.
 */
function updateOwnJob(config: ServerConfig, job: SyncJobRow, patch: Record<string, unknown>) {
  const q = getServiceClient(config).from('commerce_sync_jobs').update(patch).eq('id', job.id);
  return job.leased_by ? q.eq('status', 'running').eq('leased_by', job.leased_by) : q;
}

interface SyncedConnection extends InstallationStatus {
  id: string;
  workspace_id: string;
  installation_id: string;
  approved_origin: string;
  revoked_at: string | null;
  provider_type: string | null;
  protocol_version: string | null;
}

async function runLeasedSyncJob(config: ServerConfig, job: SyncJobRow, lease: SyncLease): Promise<void> {
  const sb = getServiceClient(config);
  const { data, error: connError } = await sb
    .from('commerce_connections')
    .select('id, workspace_id, installation_id, approved_origin, revoked_at, provider_type, protocol_version, installation:workspace_plugin_installations(status)')
    .eq('id', job.connection_id)
    .maybeSingle();
  if (connError) throw new Error(connError.message);
  const connection = data as unknown as SyncedConnection | null;
  if (!connection || connection.revoked_at) {
    await failJob(config, job, 'commerce_not_connected', true);
    return;
  }
  // Switching it on again queues a full resync (lifecycle.ts, followStoreSwitch).
  if (isSwitchedOff(connection)) {
    await failJob(config, job, 'plugin_paused', true);
    return;
  }
  // Only a catalogue-indexed provider is ever synced. A live-queried billing
  // connection (WHMCS) has nothing to copy, by design — see docs/commerce/WHMCS.md.
  if (getProviderDescriptor(String(connection.provider_type ?? 'woocommerce'))?.usesCatalogIndex === false) {
    await failJob(config, job, 'commerce_permission_denied', true);
    return;
  }

  const secret = await readInstallationSecret(config, connection.installation_id);
  if (!secret) {
    await failJob(config, job, 'commerce_not_connected', true);
    return;
  }

  const cursorType = 'products';
  // `sweep_epoch` arrives with migration 198. The migration workflow runs on
  // its own trigger and skips silently when DATABASE_URL is unset, so the
  // worker can legitimately meet a database that does not have the column
  // yet. Asking for it and falling back keeps that case working exactly as it
  // did before, instead of failing every sync on an unknown column.
  let sweepSupported = true;
  let cursorRow: {
    page?: number;
    modified_after?: string | null;
    sweep_epoch?: string | null;
    after_cursor?: string | null;
  } | null = null;
  {
    const withSweep = await sb
      .from('commerce_sync_cursors')
      .select('page, modified_after, after_cursor, sweep_epoch')
      .eq('connection_id', job.connection_id)
      .eq('cursor_type', cursorType)
      .maybeSingle();
    if (withSweep.error) {
      sweepSupported = false;
      const legacy = await sb
        .from('commerce_sync_cursors')
        .select('page, modified_after, after_cursor')
        .eq('connection_id', job.connection_id)
        .eq('cursor_type', cursorType)
        .maybeSingle();
      cursorRow = legacy.data ?? null;
    } else {
      cursorRow = withSweep.data ?? null;
    }
  }

  // Captured before the first page is fetched: anything the store changes
  // from here on must be picked up by the NEXT sync, so this — never the
  // finish time — becomes the next `modified_after` watermark.
  const tickStartedAt = new Date().toISOString();

  // Resumable cursor, for every job type. A walk larger than
  // MAX_PAGES_PER_RUN is re-queued and must continue where it stopped;
  // restarting an incremental walk at page 1 on every run meant a change set
  // of more than MAX_PAGES_PER_RUN pages never completed.
  //
  //   * `modified_after` NULL on the cursor = a full walk is in progress (or
  //     nothing was ever synced); non-NULL = an incremental walk from that
  //     watermark.
  //   * `after_cursor` holds the in-progress walk's start time, i.e. the
  //     watermark the walk will hand over once it completes.
  //
  // A full-sync job only resumes a full walk: resuming an interrupted
  // incremental walk mid-way would skip the start of the catalogue. An
  // incremental job resumes whatever walk is in progress — an incremental
  // one only when its start time is recorded (a cursor left by an older
  // build without it is restarted from page 1, exactly as before).
  const isIncrementalJob = job.job_type === 'incremental_sync' || job.job_type === 'reconciliation';
  const storedPage = typeof cursorRow?.page === 'number' && cursorRow.page > 1 ? cursorRow.page : 1;
  const storedWatermark = cursorRow?.modified_after ?? null;
  const storedWalkStart = isIsoTimestamp(cursorRow?.after_cursor) ? cursorRow!.after_cursor! : null;

  const modifiedAfter = isIncrementalJob ? storedWatermark : null;
  let page = 1;
  if (storedPage > 1) {
    if (!isIncrementalJob) page = storedWatermark === null ? storedPage : 1;
    else page = storedWatermark === null || storedWalkStart ? storedPage : 1;
  }

  // A full sync walks the WHOLE catalogue, so anything it does not meet is
  // gone from the store. An incremental one fetches only what changed, where
  // "not met" means nothing at all — sweeping there would empty the index.
  const isFullSync = modifiedAfter === null;
  // The epoch belongs to the whole sync, not to one worker tick: a large
  // catalogue is re-queued across several runs (MAX_PAGES_PER_RUN), and the
  // sweep may only fire once the last page is in. Page 1 starts a new one.
  const sweepEpoch = isFullSync && sweepSupported ? (page === 1 ? tickStartedAt : (cursorRow?.sweep_epoch ?? null)) : null;

  // When the walk this run belongs to began. A fresh walk begins now; a
  // resumed one carries its recorded start (falling back, for cursors written
  // before it was recorded, to the full walk's sweep epoch or the job's own
  // creation — both at or before the real start, so the next incremental
  // sync re-reads a little rather than skipping anything).
  const walkStartedAt =
    page === 1
      ? tickStartedAt
      : (storedWalkStart
        ?? (isFullSync && isIsoTimestamp(cursorRow?.sweep_epoch) ? cursorRow!.sweep_epoch! : null)
        ?? (isIsoTimestamp(job.created_at) ? job.created_at : null)
        ?? tickStartedAt);

  let pagesThisRun = 0;
  let hasMore = true;
  const stillOurs = async () => {
    if (await lease.confirm()) return true;
    console.warn('[commerce.sync] lease lost, run stopped', { jobId: job.id, page });
    return false;
  };

  try {
    while (hasMore && pagesThisRun < MAX_PAGES_PER_RUN) {
      const { products, hasMore: more } = await fetchProductPage(
        config, job.connection_id, connection.installation_id, connection.approved_origin, secret, page, modifiedAfter,
        connection.protocol_version ?? null,
      );
      if (!(await stillOurs())) return;

      const seen: string[] = [];
      for (const raw of products) {
        const product = normalizeWooCommerceProduct(raw);
        if (!product) continue;
        await upsertProductInIndex(config, connection.workspace_id, job.connection_id, product);
        seen.push(product.externalId);
      }

      // Stamp the page in one statement. This cannot be folded into the
      // upsert: commerce_upsert_product skips a row whose version has not
      // moved, and an unchanged product is still very much present.
      if (sweepEpoch && seen.length) {
        await sb
          .from('commerce_products')
          .update({ last_seen_at: new Date().toISOString() })
          .eq('connection_id', job.connection_id)
          .in('external_id', seen);
      }

      // The last page needs no checkpoint of its own: completion rewrites the
      // cursor just below. A pass that finds nothing new — most periodic
      // reconciliations — saves a write this way.
      if (more) {
        // Asked again: the products above took a while, and a cursor left in
        // the place of one that was reset would make the next walk skip pages.
        if (!(await stillOurs())) return;
        await sb.from('commerce_sync_cursors').upsert(
          { connection_id: job.connection_id, cursor_type: cursorType, page: page + 1, modified_after: modifiedAfter, after_cursor: walkStartedAt, ...(sweepSupported ? { sweep_epoch: sweepEpoch } : {}), updated_at: new Date().toISOString() },
          { onConflict: 'connection_id,cursor_type' },
        );
      }

      hasMore = more;
      page += 1;
      pagesThisRun += 1;
    }

    if (hasMore) {
      // Bounded run limit reached but more pages remain — re-queue rather
      // than blocking this worker tick indefinitely. A run that used its
      // whole page budget made progress, so it is not a failed attempt: every
      // claim counts one, and without the reset a catalogue of more than
      // MAX_ATTEMPTS runs dead-lettered on its first transient error.
      await updateOwnJob(config, job, { status: 'queued', attempts: 0 });
      return;
    }

    // Sync finished cleanly.
    const now = new Date().toISOString();

    // Sweep: the catalogue has been walked end to end, so a live row this
    // sync never met no longer exists in the store. Deletion is otherwise the
    // only fact carried by webhooks alone — every other drift is corrected by
    // the next sync simply because it rewrites what it finds — so without this
    // a missed `product.deleted` is permanent, and the assistant keeps
    // recommending a product whose page 404s.
    if (!(await stillOurs())) return;
    if (isFullSync && sweepEpoch) {
      await sweepUnseenProducts(config, job.connection_id, sweepEpoch);
    }

    await updateOwnJob(config, job, { status: 'succeeded' });
    // The walk is complete: reset the page and hand over its START time as
    // the next watermark (changes made while it ran are re-read next time).
    await sb
      .from('commerce_sync_cursors')
      .upsert(
        { connection_id: job.connection_id, cursor_type: cursorType, page: 1, modified_after: walkStartedAt, after_cursor: null, ...(sweepSupported ? { sweep_epoch: null } : {}), updated_at: now },
        { onConflict: 'connection_id,cursor_type' },
      );
    await sb.from('commerce_connections').update({ catalog_ready: true, last_sync_at: now }).eq('id', job.connection_id);
  } catch (err) {
    await failJob(config, job, failedCheck(err).error, job.attempts >= job.max_attempts);
  }
}

/**
 * Removes the products a completed FULL sync never met.
 *
 * `last_seen_at` is stamped page by page during the run, so "older than the
 * epoch, or never stamped at all" is exactly "absent from the store's
 * catalogue". Those rows are deleted outright — what stays is one line per
 * product in `commerce_deleted_entities`, so a straggling update from the
 * store's event queue cannot put it back (see the migration).
 *
 * Variants follow their parent through the foreign key's ON DELETE CASCADE:
 * leaving a dead product's variants behind would keep stale prices in the
 * index for anything that later read them.
 *
 * One statement rather than a read followed by two writes, so a sweep of a
 * large catalogue is a single round trip and cannot half-apply.
 *
 * Never called for an incremental sync — see the call site.
 */
async function sweepUnseenProducts(
  config: ServerConfig,
  connectionId: string,
  sweepEpoch: string,
): Promise<void> {
  const sb = getServiceClient(config);

  const { data, error } = await sb.rpc('commerce_sweep_absent_products', {
    p_connection_id: connectionId,
    p_sweep_epoch: sweepEpoch,
  });
  if (error) {
    // A failed sweep must not fail the sync: the catalogue itself is already
    // written and correct, and the next full sync sweeps again.
    console.warn('[commerce.sync] sweep failed:', error.message);
    return;
  }

  const count = typeof data === 'number' ? data : 0;
  if (count) console.log('[commerce.sync] removed products absent from store', { connectionId, count });
}

/** Wait before retrying a transiently failed sync: 30s, 1m, 2m, 4m, ... */
export function syncRetryDelayMs(attempts: number): number {
  return Math.min(RETRY_MAX_DELAY_MS, RETRY_BASE_DELAY_MS * 2 ** Math.max(0, attempts - 1));
}

async function failJob(config: ServerConfig, job: SyncJobRow, code: string, permanent: boolean): Promise<void> {
  const now = Date.now();
  // 401/403/invalid-installation-shaped errors and exhausted retries go to
  // dead_letter; anything else is retried after a backoff.
  const isPermanentCode = code === 'commerce_permission_denied' || code === 'commerce_not_connected' || code === 'protocol_mismatch';
  if (permanent || isPermanentCode) {
    await updateOwnJob(config, job, { status: 'dead_letter', last_error_code: code, last_error_at: new Date(now).toISOString() });
    return;
  }
  // Re-queued at once, a failed job was claimed again on the worker's very
  // next poll (50ms later), so all MAX_ATTEMPTS ran within a couple of
  // seconds: a store that was down for one minute dead-lettered its sync. The
  // job instead keeps a lease that nobody holds until the retry is due, and
  // commerce_claim_sync_job reclaims an expired lease exactly as it does a
  // crashed worker's, so this needs no schema change.
  await updateOwnJob(config, job, {
    status: 'running',
    leased_by: null,
    leased_until: new Date(now + syncRetryDelayMs(job.attempts)).toISOString(),
    last_error_code: code,
    last_error_at: new Date(now).toISOString(),
  });
}

const SUCCEEDED_JOB_KEEP_MS = 7 * 24 * 60 * 60_000;
const DEAD_LETTER_JOB_KEEP_MS = 30 * 24 * 60 * 60_000;
const PRUNE_BATCH = 500;
const MAX_PRUNE_BATCHES = 10;

/**
 * Deletes finished sync jobs that have outlived their use, and returns how
 * many went.
 *
 * Every reconciliation pass enqueues a job per connected store — 96 a day
 * each — and nothing ever removed one, so the table only grew. Succeeded
 * jobs are kept a week; dead-lettered ones a month, for whoever looks into
 * what went wrong. Queued and running jobs are never touched. `updated_at`
 * is set by every claim, so for a finished job it is when its last run
 * started. Bounded per call: at most MAX_PRUNE_BATCHES × PRUNE_BATCH rows per
 * status, and any error just stops this pass.
 */
export async function pruneFinishedSyncJobs(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const sb = getServiceClient(config);
  let removed = 0;
  const rules: Array<[status: string, keepMs: number]> = [
    ['succeeded', SUCCEEDED_JOB_KEEP_MS],
    ['dead_letter', DEAD_LETTER_JOB_KEEP_MS],
  ];
  for (const [status, keepMs] of rules) {
    const cutoff = new Date(now - keepMs).toISOString();
    for (let batch = 0; batch < MAX_PRUNE_BATCHES; batch++) {
      const { data, error } = await sb
        .from('commerce_sync_jobs')
        .select('id')
        .eq('status', status)
        .lt('updated_at', cutoff)
        .limit(PRUNE_BATCH);
      if (error || !data?.length) break;
      const ids = (data as Array<{ id: string }>).map((row) => row.id);
      const { error: deleteError } = await sb.from('commerce_sync_jobs').delete().in('id', ids).eq('status', status);
      if (deleteError) break;
      removed += ids.length;
      if (ids.length < PRUNE_BATCH) break;
    }
  }
  return removed;
}

/** A store left a moment ago is still being cleaned up by its disconnect. */
const LEFT_STORE_MS = 10 * 60_000;
const BEFORE_ANY_ID = '00000000-0000-0000-0000-000000000000';

/**
 * Deletes the copied products of stores that were disconnected a while ago,
 * and returns how many went. A disconnect deletes them itself
 * (connectionData.ts); what stays behind was written after it by a sync or an
 * event still under way, or belongs to a store that was disconnected before
 * anything was deleted. The other rows a store leaves go on their own: marks
 * and jobs expire, and a cursor is reset when the store comes back.
 *
 * Bounded like the jobs above; two reads when there is nothing to do. A store
 * that is connected keeps its products, also one that comes back while this
 * runs: it does so without any of the old ones (pairing.ts), and those it
 * copies then are too young to be listed here.
 */
export async function pruneLeftProducts(config: ServerConfig, now: number = Date.now()): Promise<number> {
  const sb = getServiceClient(config);
  const before = new Date(now - LEFT_STORE_MS).toISOString();
  let removed = 0;
  let afterStore = BEFORE_ANY_ID;
  for (let batch = 0; batch < MAX_PRUNE_BATCHES; batch++) {
    const { data: stores } = await sb
      .from('commerce_connections')
      .select('id')
      .lt('revoked_at', before)
      .gt('id', afterStore)
      .order('id', { ascending: true })
      .limit(PRUNE_BATCH);
    if (!stores?.length) break;
    // In the order of the unique index: asked for any 500, PostgreSQL reads
    // the whole table to find that there are none.
    const { data: products, error } = await sb
      .from('commerce_products')
      .select('id')
      .in('connection_id', stores.map((store) => store.id))
      .lt('created_at', before)
      .order('connection_id', { ascending: true })
      .order('external_id', { ascending: true })
      .limit(PRUNE_BATCH);
    if (error) break;
    if (products.length) {
      const { error: deleteError } = await sb.from('commerce_products').delete().in('id', products.map((product) => product.id));
      if (deleteError) break;
      removed += products.length;
    }
    if (products.length === PRUNE_BATCH) continue; // more of the same stores
    if (stores.length < PRUNE_BATCH) break;
    afterStore = stores[stores.length - 1].id;
  }
  return removed;
}

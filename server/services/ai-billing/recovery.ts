/**
 * AI billing recovery & reconciliation worker.
 *
 * Bounded, idempotent, single-flight-friendly:
 *  - expires stale reservations (releasing the lots they held);
 *  - closes orphaned RUNNING runs without usage; one that recorded usage is
 *    handed to the settlement below;
 *  - settles runs left in USAGE_RECORDED / SETTLEMENT_PENDING;
 *  - expires balance lots (never the part still reserved);
 *  - deterministic reconciliation: a run whose ingestion conflict was resolved
 *    is promoted to RECONCILED when the provider counted all its usage and all
 *    of it was priced. The usage events never change, so an estimate or a
 *    missing price stays what it is: such a run keeps its label.
 *
 * A row is closed only after the credit it holds was given back. Every step
 * reads the longest untouched rows first, and a row it cannot finish now goes
 * to the back of the line (updated_at): the same rows never keep the others
 * out of the batch.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import * as ledger from './ledger.js';
import * as D from './decimal.js';
import { billingCycleId, markRunSettled } from './runContext.js';

const BATCH = 50;
// A run that recorded usage but did not settle inline is a *financial* hole
// (service delivered, nothing charged, reservation still held). 30 minutes was
// far too generous for that; one recovery tick is enough to close it.
const STALE_RUN_MINUTES = 5;

export interface RecoveryReport {
  releasedReservations: number;
  closedRuns: number;
  settledRuns: number;
  expiredLots: number;
  reconciled: number;
}

/**
 * Cluster-wide recovery lease.
 *
 * Process-local single-flight only protects ONE node. With several replicas
 * every instance runs the same timer, so the lease in the database elects a
 * single executor per pass. It carries a TTL, so a crashed owner never blocks
 * recovery forever. The underlying operations stay idempotent regardless —
 * the lease is an efficiency and noise guard, not the correctness mechanism.
 */
const LEASE_TTL_SECONDS = 240;

export const RECOVERY_INSTANCE_ID = `${process.env.HOSTNAME || 'node'}:${process.pid}:${Math.random()
  .toString(36)
  .slice(2, 8)}`;

export async function acquireRecoveryLease(
  config: ServerConfig,
  owner: string = RECOVERY_INSTANCE_ID,
): Promise<boolean> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('ai_billing_try_acquire_recovery_lease', {
    _owner: owner,
    _ttl_seconds: LEASE_TTL_SECONDS,
  });
  if (error) throw new Error(`recovery_lease_unavailable: ${error.message}`);
  return data === true;
}

export async function releaseRecoveryLease(
  config: ServerConfig,
  owner: string = RECOVERY_INSTANCE_ID,
): Promise<void> {
  try {
    const sb = getServiceClient(config);
    await sb.rpc('ai_billing_release_recovery_lease', { _owner: owner });
  } catch {
    // TTL expiry releases it anyway; never fail a completed pass on this.
  }
}

function emptyReport(): RecoveryReport {
  return { releasedReservations: 0, closedRuns: 0, settledRuns: 0, expiredLots: 0, reconciled: 0 };
}

/**
 * Whether any recovery step has a candidate row. One `limit 1` read per step,
 * each mirroring that step's own predicate below (and ai_expire_lots' for
 * step 4), so "false" means the full pass would have found nothing and
 * returned an all-zero report.
 *
 * It exists because the lease is a write: acquire + release on every tick,
 * on every replica, whether or not there was anything to recover. An install
 * with no AI traffic paid ~576 lease writes a day per replica for passes that
 * could only ever do nothing. A probe that cannot answer (an error, a table
 * missing on an older chain) says "true", so the pass runs exactly as before.
 */
export async function hasRecoveryWork(config: ServerConfig): Promise<boolean> {
  const sb = getServiceClient(config);
  const nowIso = new Date().toISOString();
  const cutoff = new Date(Date.now() - STALE_RUN_MINUTES * 60_000).toISOString();
  const probes = await Promise.all([
    // 1. stale reservations
    sb.from('workspace_ai_reservations').select('id').eq('state', 'ACTIVE').lt('expires_at', nowIso).limit(1),
    // 2. runs that recorded usage but never settled
    sb
      .from('ai_runs')
      .select('id')
      .in('status', ['USAGE_RECORDED', 'SETTLEMENT_PENDING'])
      .lt('updated_at', cutoff)
      .limit(1),
    // 3. orphaned RUNNING runs
    sb.from('ai_runs').select('id').eq('status', 'RUNNING').lt('started_at', cutoff).limit(1),
    // 4. lots ai_expire_lots() would pick up
    sb
      .from('workspace_ai_balance_lots')
      .select('id')
      .in('state', ['ACTIVE', 'EXPIRING'])
      .not('expires_at', 'is', null)
      .lte('expires_at', nowIso)
      .gt('remaining_amount', 0)
      .limit(1),
    // 5. runs awaiting deterministic reconciliation
    sb
      .from('ai_runs')
      .select('id')
      .eq('billing_quality', 'UNRESOLVED')
      .eq('unresolved_reason', 'INGESTION_CONFLICT')
      .eq('cost_source', 'PROVIDER_USAGE')
      .eq('status', 'SETTLED')
      .limit(1),
  ]);
  return probes.some((p) => !!p.error || (p.data || []).length > 0);
}

/**
 * Runs one recovery pass ONLY if this instance wins the cluster-wide lease.
 * Returns null when another instance already owns the current pass, and an
 * all-zero report — what the pass itself would have returned — when there is
 * nothing to recover, without touching the lease.
 */
export async function runAiBillingRecoveryLeased(
  config: ServerConfig,
  owner: string = RECOVERY_INSTANCE_ID,
): Promise<RecoveryReport | null> {
  if (!(await hasRecoveryWork(config))) return emptyReport();
  if (!(await acquireRecoveryLease(config, owner))) return null;
  try {
    return await runAiBillingRecovery(config);
  } finally {
    await releaseRecoveryLease(config, owner);
  }
}

/** Row shapes the recovery pass reads (numerics may arrive as strings). */
interface IdRow { id: string }
interface PendingRunRow { id: string; sell_multiplier: string | number | null }
interface UsageCostRow { provider_cost_usd: string | number; internal_cost_irr: string | number }
interface OrphanRunRow { id: string; reservation_id: string | null; unresolved_reason: string | null }
interface UsageSourceRow {
  component_type: string;
  rate_card_version_id: string | null;
  provider_cost_currency: string;
  usage_fx_id: string | null;
}

/**
 * Gives back the credit a reservation holds. False when that failed: the row
 * that names it stays open, since only an open row is ever tried again.
 */
async function released(config: ServerConfig, reservationId: string): Promise<boolean> {
  try {
    await ledger.releaseReservation(config, reservationId);
    return true;
  } catch (err) {
    console.error('[ai-billing] recovery release failed:', reservationId, (err as { message?: unknown } | null)?.message || err);
    return false;
  }
}

/** Counted by the provider (REQUEST stands for "no usage reported") and priced in USD. */
function isCountedAndPriced(e: UsageSourceRow): boolean {
  return e.component_type !== 'REQUEST'
    && !!e.rate_card_version_id
    && (e.provider_cost_currency === 'USD' || !!e.usage_fx_id);
}

export async function runAiBillingRecovery(config: ServerConfig): Promise<RecoveryReport> {
  const sb = getServiceClient(config);
  const report: RecoveryReport = {
    releasedReservations: 0,
    closedRuns: 0,
    settledRuns: 0,
    expiredLots: 0,
    reconciled: 0,
  };
  /** To the back of the line: tried again after the others. */
  const later = async (table: 'ai_runs' | 'workspace_ai_reservations', id: string): Promise<void> => {
    await sb.from(table).update({ updated_at: new Date().toISOString() }).eq('id', id);
  };

  // 1. Stale reservations
  const { data: stale } = await sb
    .from('workspace_ai_reservations')
    .select('id')
    .eq('state', 'ACTIVE')
    .lt('expires_at', new Date().toISOString())
    .order('updated_at', { ascending: true })
    .limit(BATCH);
  for (const r of (stale || []) as IdRow[]) {
    if (!(await released(config, r.id))) {
      await later('workspace_ai_reservations', r.id);
      continue;
    }
    // Released just now, or settled by its run meanwhile: that one stays SETTLED.
    await sb.from('workspace_ai_reservations').update({ state: 'EXPIRED' }).eq('id', r.id).in('state', ['ACTIVE', 'RELEASED']);
    report.releasedReservations += 1;
  }

  // 2. Settle runs that recorded usage but never settled
  const cutoff = new Date(Date.now() - STALE_RUN_MINUTES * 60_000).toISOString();
  const { data: pending } = await sb
    .from('ai_runs')
    .select('id, workspace_id, sell_multiplier, billing_fx_rate')
    .in('status', ['USAGE_RECORDED', 'SETTLEMENT_PENDING'])
    .lt('updated_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(BATCH);

  for (const run of (pending || []) as PendingRunRow[]) {
    try {
      const { data: events, error: eventsError } = await sb
        .from('ai_usage_events')
        .select('provider_cost_usd, internal_cost_irr')
        .eq('run_id', run.id);
      // A settlement is final: an unread total is never settled as zero.
      if (eventsError) throw new Error(eventsError.message);
      let usd = 0n;
      let irr = 0n;
      for (const e of (events || []) as UsageCostRow[]) {
        usd = D.add(usd, D.fromString(String(e.provider_cost_usd)));
        irr = D.add(irr, D.fromString(String(e.internal_cost_irr)));
      }
      const charge = D.mul(irr, D.fromString(String(run.sell_multiplier ?? '1')));
      const settled = await ledger.settleRun(config, {
        runId: run.id,
        commandKey: `settle:${run.id}`,
        providerCostUsd: D.toString(usd),
        internalCostIrr: D.toStoredIrr(irr),
        customerChargeIrr: D.toStoredIrr(charge),
        billingCycleId: billingCycleId(),
      });
      // It had its settlement already: only its status was left behind.
      if (settled?.replayed) await markRunSettled(config, run.id);
      report.settledRuns += 1;
    } catch (err) {
      // Leaving this silent hid unbilled runs indefinitely.
      console.error('[ai-billing] recovery settle failed:', run.id, err?.message || err);
      await later('ai_runs', run.id);
    }
  }

  // 3. Orphaned RUNNING runs
  const { data: orphans } = await sb
    .from('ai_runs')
    .select('id, reservation_id, unresolved_reason')
    .eq('status', 'RUNNING')
    .lt('started_at', cutoff)
    .order('updated_at', { ascending: true })
    .limit(BATCH);
  for (const run of (orphans || []) as OrphanRunRow[]) {
    const { data: used, error: usedError } = await sb.from('ai_usage_events').select('id').eq('run_id', run.id).limit(1);
    if (usedError) {
      await later('ai_runs', run.id);
      continue;
    }
    if (used?.length) {
      // The events are written before the run's status. What was used is owed:
      // step 2 settles it, with its reservation, once nothing moves any more.
      await sb
        .from('ai_runs')
        .update({ status: 'USAGE_RECORDED', updated_at: new Date().toISOString() })
        .eq('id', run.id)
        .eq('status', 'RUNNING');
      continue;
    }
    if (run.reservation_id && !(await released(config, run.reservation_id))) {
      await later('ai_runs', run.id);
      continue;
    }
    await sb
      .from('ai_runs')
      .update({ status: 'CANCELLED', unresolved_reason: run.unresolved_reason || 'orphaned_run', finished_at: new Date().toISOString() })
      .eq('id', run.id)
      .eq('status', 'RUNNING');
    report.closedRuns += 1;
  }

  // 4. Lot expiration (reserved part is never expired away)
  report.expiredLots = Number((await ledger.expireLots(config).catch(() => 0)) ?? 0);

  // 5. Deterministic reconciliation
  const { data: unresolved } = await sb
    .from('ai_runs')
    .select('id')
    .eq('billing_quality', 'UNRESOLVED')
    .eq('unresolved_reason', 'INGESTION_CONFLICT')
    .eq('cost_source', 'PROVIDER_USAGE')
    .eq('status', 'SETTLED')
    .order('updated_at', { ascending: true })
    .limit(BATCH);
  for (const run of (unresolved || []) as IdRow[]) {
    const [events, conflicts] = await Promise.all([
      sb.from('ai_usage_events').select('component_type, rate_card_version_id, provider_cost_currency, usage_fx_id').eq('run_id', run.id),
      sb.from('ai_usage_event_conflicts').select('id', { count: 'exact', head: true }).eq('run_id', run.id).eq('resolved', false),
    ]);
    const usage = (events.data || []) as UsageSourceRow[];
    // An open conflict, usage nobody counted or priced, or a failed read: it stays UNRESOLVED.
    if (events.error || conflicts.error || (conflicts.count ?? 0) > 0 || !usage.length || !usage.every(isCountedAndPriced)) {
      await later('ai_runs', run.id);
      continue;
    }
    await sb.from('ai_runs').update({ billing_quality: 'RECONCILED' }).eq('id', run.id).eq('billing_quality', 'UNRESOLVED');
    report.reconciled += 1;
  }

  return report;
}

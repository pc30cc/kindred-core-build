/**
 * ============================================================
 * CALL RECORDING RETENTION — Effective-days resolver + stamper
 * ------------------------------------------------------------
 * Single source of truth for how many days a freshly-recorded
 * call recording should live:
 *
 *   1. `stampRetention()` — called at recording insert
 *      (`livekitWebhook.ts:egress_started`) to compute
 *      `retention_expires_at = created_at + effective_days`.
 *      `-1` (unlimited) → leaves `retention_expires_at` NULL,
 *      which the partial index + janitor query both treat as
 *      "never expires".
 *
 *   2. The retention janitor reads the column. It does NOT
 *      re-resolve per-row at sweep time — retention is locked
 *      at creation. This is intentional and documented in
 *      docs/CALL_RECORDING_RETENTION.md. The one exception is a row
 *      whose plan could not be read at creation
 *      (RETENTION_PENDING): it has no expiry until the janitor can
 *      read the plan, and is stamped then.
 *
 * Precedence (matches every other workspace numeric limit):
 *   workspace_limit_overrides.recording_retention_days
 *     → billing_plans.limits.recording_retention_days
 *       → the registry default of a plan that does not name the key
 *         (-1, kept)
 *         → CallControlPlane.retention_default_days, for an answer
 *           without a number of days
 *
 * A plan that could not be read is not a plan without the key, and
 * settings that could not be read are not their defaults: no number
 * is known, so none is used (null).
 *
 * The first two are read through the existing canonical RPC
 * `check_workspace_entitlement`, so plan / override semantics
 * (including the "key not in plan" fall-through) match the rest
 * of the system. A negative value at any layer means unlimited.
 * ============================================================
 */

import type { ServerConfig } from '../../config.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { loadCallControlPlane } from '../calls/controlPlane.js';

export interface EffectiveRecordingRetention {
  /** Days. `-1` means unlimited (no expiry stamped, never deleted). */
  days: number;
  source: 'workspace_or_plan' | 'control_plane_default' | 'fallback';
}

/** `retention_policy` of a recording whose plan could not be read when it started. */
export const RETENTION_PENDING = 'pending';

/** `retention_policy` of a recording made before retention was stamped: the column's default. */
export const RETENTION_UNSTAMPED = 'default';

/** A recording under no retention at all: neither stamped, nor pending, nor set by hand. */
export function isRetentionUnmanaged(policy: string | null | undefined, expiresAt: string | null | undefined): boolean {
  return (policy == null || policy === RETENTION_UNSTAMPED) && expiresAt == null;
}

/** The retention columns for a recording made at `createdAtIso`; `null` is a plan (or the platform's default) that could not be read. */
export function retentionStamp(
  createdAtIso: string,
  eff: EffectiveRecordingRetention | null,
): { retention_policy: string; retention_expires_at: string | null } {
  if (!eff) return { retention_policy: RETENTION_PENDING, retention_expires_at: null };
  return {
    retention_policy: eff.days < 0 ? 'unlimited' : `${eff.days}d`,
    retention_expires_at: computeRetentionExpiresAt(createdAtIso, eff.days),
  };
}

/** The workspace's effective retention, or null while what decides it cannot be read. */
export async function resolveEffectiveRecordingRetentionDays(
  config: ServerConfig,
  workspaceId: string,
): Promise<EffectiveRecordingRetention | null> {
  // 1) Plan + workspace override layer (canonical RPC).
  try {
    const ent = await checkEntitlementFromDB(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      'recording_retention_days',
    );
    if (ent.allowed && typeof ent.limit === 'number') {
      return { days: ent.limit, source: 'workspace_or_plan' };
    }
    if (ent.plan === 'error' || isUnreadableEntitlementReason(ent.reason)) return null;
  } catch {
    return null;
  }

  // 2) Global control plane default (currently `retention_default_days`). Strict:
  // unread settings answer with the built-in 30 days, which nobody chose.
  try {
    const plane = await loadCallControlPlane(config, false, { strict: true });
    if (typeof plane.retention_default_days === 'number') {
      return { days: plane.retention_default_days, source: 'control_plane_default' };
    }
  } catch {
    return null;
  }

  // 3) Conservative fallback. Matches the control-plane default constant.
  return { days: 30, source: 'fallback' };
}

/**
 * Pure helper. Given `created_at` and a resolved retention, return
 * the value to write into `call_recordings.retention_expires_at`.
 * `-1` (and any negative) → NULL ("never expires").
 */
export function computeRetentionExpiresAt(
  createdAtIso: string,
  retentionDays: number,
): string | null {
  if (!Number.isFinite(retentionDays) || retentionDays < 0) return null;
  const created = new Date(createdAtIso).getTime();
  if (!Number.isFinite(created)) return null;
  return new Date(created + retentionDays * 24 * 60 * 60 * 1000).toISOString();
}

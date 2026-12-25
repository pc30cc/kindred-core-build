/**
 * Contacts limit enforcement helper — canonical TS-first chokepoint.
 *
 * `max_contacts` is composed by the existing TypeScript entitlement
 * stack (`requireLimit` + `usageFnForLimit('max_contacts')`). This
 * helper is the ONLY import seam between the contacts route and the
 * cap, so a single canonical check governs both single-create and
 * bulk-import flows.
 *
 * Two surfaces:
 *   - `enforceMaxContactsCreate(req, res)` wraps `requireLimit(...)` for
 *     the single-row create branch. Returns `true` when the caller may
 *     proceed, `false` when the middleware has already written its 403.
 *   - `assertContactsBatchFits(req, res, batchSize)` is the bulk-import
 *     equivalent. It enforces all-or-nothing semantics: if the
 *     post-insert count would exceed the effective limit, the batch
 *     is rejected with a structured 403 and zero rows are inserted. A
 *     plan or a usage that cannot be read rejects it too, as the
 *     middleware does: a 503 to try again, never "upgrade your plan".
 *
 * Both surfaces use the same composer (`checkEntitlementFromDB`) and
 * the same usage resolver (`usageFnForLimit('max_contacts')`). No
 * SQL-side limit composer is introduced.
 *
 * The route then writes through `insertContactsWithinLimit(...)`, which
 * counts again and writes in one step (planLimitedInsert.ts) under the limit
 * the check above it read, so imports that arrive together stay within it.
 */

import type { Request, Response } from 'express';
import { requireLimit, checkEntitlementFromDB, type EntitlementResult } from '../../middleware/featureGating.js';
import { setTrustedGateWorkspaceId } from '../../middleware/gateWorkspace.js';
import { isUnreadableEntitlementReason } from './entitlementParse.js';
import { usageFnForLimit } from './usageResolvers.js';
import { insertWithinPlanLimit } from './planLimitedInsert.js';
import type { ServerConfig } from '../../config.js';
import type { ServiceClient } from '../../supabase.js';

/** The request as `requireLimit` leaves it: the entitlement it read. */
type CheckedRequest = Request & { serverConfig?: ServerConfig; entitlement?: EntitlementResult };

const singleCreateMiddleware = requireLimit(
  'max_contacts',
  usageFnForLimit('max_contacts'),
);

/**
 * Single-contact create branch. Caller must `return` immediately when
 * this returns `false` (the middleware has already written a 4xx).
 */
export async function enforceMaxContactsCreate(
  req: Request,
  res: Response,
  workspaceId: string,
): Promise<boolean> {
  if (!workspaceId) {
    res.status(400).json({ error: 'Missing workspaceId for limit check' });
    return false;
  }
  // Evaluate the cap on the authorized workspace, never on raw body fields.
  setTrustedGateWorkspaceId(req, workspaceId);
  let proceeded = false;
  await singleCreateMiddleware(req, res, () => {
    proceeded = true;
  });
  return proceeded;
}

/**
 * Bulk-import branch. All-or-nothing: if `currentUsage + batchSize`
 * would exceed the effective limit, the entire batch is rejected and
 * a structured 403 is written. No rows are inserted.
 */
export async function assertContactsBatchFits(
  req: Request,
  res: Response,
  workspaceId: string,
  batchSize: number,
): Promise<boolean> {
  if (batchSize <= 0) return true;
  const config = (req as CheckedRequest).serverConfig;
  if (!config) {
    res.status(500).json({ error: 'serverConfig_missing' });
    return false;
  }
  const ent = await checkEntitlementFromDB(
    config.supabaseUrl,
    config.supabaseServiceRoleKey,
    workspaceId,
    'max_contacts',
    { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  if (isUnreadableEntitlementReason(ent.reason)) {
    res.status(503).json({ error: 'entitlement_status_unavailable', feature: 'max_contacts', retryable: true });
    return false;
  }
  if (!ent.allowed) {
    res.status(403).json({
      error: 'Feature not available on your current plan',
      feature: 'max_contacts',
      plan: ent.plan,
      upgrade_required: true,
    });
    return false;
  }
  (req as CheckedRequest).entitlement = ent;
  // Unlimited (-1) or unspecified limit → allow.
  if (ent.limit === undefined || ent.limit === -1) return true;

  let current: number;
  try {
    current = await usageFnForLimit('max_contacts')(req, workspaceId);
  } catch {
    res.status(503).json({ error: 'usage_status_unavailable', feature: 'max_contacts', retryable: true });
    return false;
  }
  if (current + batchSize > ent.limit) {
    res.status(403).json(batchOverLimit(ent, current, batchSize));
    return false;
  }
  return true;
}

function batchOverLimit(ent: EntitlementResult | undefined, used: number, requested: number) {
  return {
    error: 'limit_exceeded',
    feature: 'max_contacts',
    plan: ent?.plan,
    limit: ent?.limit,
    used,
    requested,
    inserted: 0,
    upgrade_required: true,
  };
}

/**
 * Writes the contacts one of the two checks above let through, all or none,
 * within the limit it read. Null when the limit was met meanwhile (the same
 * 403 as the check's own is written); `error` is the database's refusal, which
 * the route answers.
 */
export async function insertContactsWithinLimit<T = Record<string, unknown>>(
  req: Request,
  res: Response,
  sb: ServiceClient,
  workspaceId: string,
  rows: Array<Record<string, unknown>>,
  surface: 'single' | 'bulk',
): Promise<{ count: number; row: T | null; error: { code?: string; message?: string } | null } | null> {
  const ent = (req as CheckedRequest).entitlement;
  const made = await insertWithinPlanLimit<T>(sb, 'contact', workspaceId, rows, ent?.limit);
  if (made.verdict === 'inserted') return { count: made.count, row: made.row, error: null };
  if (made.verdict === 'error') return { count: 0, row: null, error: made.error };
  res.status(403).json(surface === 'bulk'
    ? batchOverLimit(ent, made.used, rows.length)
    : { error: 'Limit reached: max_contacts', feature: 'max_contacts', plan: ent?.plan, limit: ent?.limit, used: made.used, upgrade_required: true });
  return null;
}

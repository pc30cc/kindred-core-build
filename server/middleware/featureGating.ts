// ============================================
// FEATURE GATING MIDDLEWARE — Backend enforcement of plan limits,
// modules, channels, AI credits. Strictly fail-closed.
// ============================================

import { Request, Response, NextFunction } from 'express';
import { type SupabaseClient } from '@supabase/supabase-js';
import { serviceClientFor } from '../lib/serviceClient.js';
import type { ServerConfig } from '../config.js';
import { authorizeWorkspaceAccess } from '../lib/workspaceAuth.js';
import {
  parseEntitlementResponse,
  parseNumericEntitlementResponse,
  isUnreadableEntitlementReason,
  isRelationMissing,
} from '../services/billing/entitlementParse.js';
import { CAPABILITY_REGISTRY, getCapability } from '../services/billing/capabilityRegistry.js';
import { assignedPlanApplies, type SubscriptionPlanState } from '../services/billing/planSelection.js';
import { getTrustedGateWorkspaceId, isVisitorGateCaller } from './gateWorkspace.js';
import { SELF_HOST_UNLIMITED_PLAN, UNLIMITED } from '../../shared/planLimits.js';
import { invalidateLocal, onInvalidate } from '../lib/cacheBus.js';
import { selfHostBillingUnlimited } from '../lib/selfHostMode.js';

export interface EntitlementResult {
  allowed: boolean;
  limit?: number;
  plan?: string;
  reason?: string;
  /** True when a numeric `limit` was actually readable on the RPC payload. */
  limitValid?: boolean;
}

// ─── Cache ───
const cache = new Map<string, { result: EntitlementResult; expiresAt: number }>();
const CACHE_TTL = 60_000;
/** Bound: expired entries were never evicted, so the map grew with every
 *  workspace×feature pair ever seen. Swept on write. */
const CACHE_MAX_ENTRIES = 2000;

function boundEntitlementCache(): void {
  if (cache.size <= CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [key, value] of cache) {
    if (value.expiresAt <= now) cache.delete(key);
  }
  let excess = cache.size - CACHE_MAX_ENTRIES;
  for (const key of cache.keys()) {
    if (excess-- <= 0) break;
    cache.delete(key);
  }
}

function cacheKey(workspaceId: string, feature: string): string {
  return `${workspaceId}:${feature}`;
}

export function clearEntitlementCache(workspaceId?: string): void {
  if (!workspaceId) {
    cache.clear();
  } else {
    for (const key of cache.keys()) {
      if (key.startsWith(workspaceId)) cache.delete(key);
    }
  }
  // The widget config snapshot holds the widget entitlements too: drop it in
  // this process with them (other processes follow the writer's published
  // scopes, lib/cacheBus.ts). Local only — never published from here.
  invalidateLocal([workspaceId ? `widget:${workspaceId}` : 'widget']);
}

// Another backend process changed a plan, override or subscription.
onInvalidate('entitlements', (workspaceId) => clearEntitlementCache(workspaceId ?? undefined));

/** Express request as the server hands it to route middleware. */
type GatedRequest = Request & {
  serverConfig?: ServerConfig;
  entitlement?: EntitlementResult;
};

type GateWorkspaceResolution =
  | { ok: true; workspaceId: string | undefined }
  | { ok: false; error: 'workspace_id_mismatch' | 'invalid_workspace_id' };

/**
 * Resolves the workspace a gate must evaluate.
 *
 *   1. A server-pinned id (setTrustedGateWorkspaceId) wins outright.
 *   2. Otherwise every request source is collected — route param first
 *      (that is what route handlers authorize and act on), then body and
 *      query in both spellings. If they disagree, the request is rejected:
 *      otherwise `?workspaceId=<entitled ws>` could pass the gate while the
 *      handler operates on `/:workspaceId` of a different workspace.
 */
export function resolveGateWorkspaceId(req: Request): GateWorkspaceResolution {
  const trusted = getTrustedGateWorkspaceId(req);
  if (trusted) return { ok: true, workspaceId: trusted };

  const params = req.params as Record<string, unknown> | null | undefined;
  const body = req.body as Record<string, unknown> | null | undefined;
  const query = req.query as Record<string, unknown> | null | undefined;
  const candidates: unknown[] = [
    params?.workspaceId,
    body?.workspaceId,
    body?.workspace_id,
    query?.workspaceId,
    query?.workspace_id,
  ];
  let resolved: string | undefined;
  for (const value of candidates) {
    if (value === undefined || value === null || value === '') continue;
    if (typeof value !== 'string') return { ok: false, error: 'invalid_workspace_id' };
    if (resolved === undefined) resolved = value;
    else if (resolved !== value) return { ok: false, error: 'workspace_id_mismatch' };
  }
  return { ok: true, workspaceId: resolved };
}

/**
 * Shared prologue for every gate: resolves the workspace or writes the 400.
 * Returns null when a response has already been written.
 */
function gateWorkspaceIdOrRespond(req: Request, res: Response, missingMessage: string): string | null {
  const r = resolveGateWorkspaceId(req);
  if (r.ok === false) {
    res.status(400).json({ error: r.error });
    return null;
  }
  if (!r.workspaceId) {
    res.status(400).json({ error: missingMessage });
    return null;
  }
  return r.workspaceId;
}

// One service client per (url, key), reused: lib/serviceClient.
function getSupabaseClient(req: Request) {
  const config = (req as GatedRequest).serverConfig;
  if (!config?.supabaseUrl || !config?.supabaseServiceRoleKey) return null;
  return { client: serviceClientFor(config.supabaseUrl, config.supabaseServiceRoleKey), config };
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Reason stamped on an answer that came from the registry default. */
export const REGISTRY_DEFAULT = 'registry_default';

/** Reason stamped on every answer of a self-host install without billing. */
export const SELF_HOST_UNLIMITED = 'self_host_billing_schema_absent';

/**
 * A key the plan JSON never mentions takes its registry default —
 * `override ?? plan ?? registry default` (docs/ENTITLEMENT_ARCHITECTURE.md §6),
 * which is also what GET /api/plans/workspace/:id/effective shows every app.
 * `check_workspace_entitlement` answers `feature_not_in_plan` for such a key,
 * so the default is applied here, once, for every caller. Keys the registry
 * does not know (legacy aliases) stay denied.
 */
function registryDefault(feature: string, plan: string | undefined): EntitlementResult | null {
  const cap = getCapability(feature);
  if (!cap || cap.deprecated) return null;
  if (cap.type === 'limit') {
    if (typeof cap.defaultValue !== 'number' || !Number.isFinite(cap.defaultValue)) return null;
    return { allowed: true, limit: cap.defaultValue, limitValid: true, plan, reason: REGISTRY_DEFAULT };
  }
  return { allowed: cap.defaultValue === true, plan, reason: REGISTRY_DEFAULT };
}

// ─── Core entitlement check ───
// An unlimited install is asked here, by every check below, so a caller
// without a config at hand gets the same answer (selfHostMode.ts); the option
// is for a caller whose config says so.
export async function checkEntitlementFromDB(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string,
  feature: string,
  opts: { numeric?: boolean; selfHostBillingUnlimited?: boolean } = {}
): Promise<EntitlementResult> {
  const unlimited = opts.selfHostBillingUnlimited === true || selfHostBillingUnlimited();
  const key = `${cacheKey(workspaceId, feature)}:${opts.numeric ? 'num' : 'bool'}:${unlimited ? 'shu' : 'std'}`;
  const cached = cache.get(key);
  if (cached && cached.expiresAt > Date.now()) return cached.result;

  // SELF_HOST_BILLING_MODE=unlimited is an explicit, server-only deployment
  // decision (read from the process's environment, never from a request):
  // this install runs without plan limits. It no longer depends on
  // check_workspace_entitlement being absent: the migration chain installs
  // the billing gate everywhere (251), so a database moved from the hosted
  // service enforces plans exactly as it did there, and an unlimited install
  // stays unlimited. Without the flag (the default, and every hosted
  // deployment) any RPC failure below fails closed, a missing function
  // included.
  if (unlimited) {
    const result: EntitlementResult = {
      allowed: true,
      limit: UNLIMITED,
      limitValid: true,
      plan: SELF_HOST_UNLIMITED_PLAN,
      reason: SELF_HOST_UNLIMITED,
    };
    cache.set(key, { result, expiresAt: Date.now() + CACHE_TTL });
    boundEntitlementCache();
    return result;
  }

  try {
    const supabase = serviceClientFor(supabaseUrl, serviceRoleKey);
    const { data, error } = await supabase.rpc('check_workspace_entitlement', {
      _workspace_id: workspaceId,
      _feature: feature,
    });

    const parsed = opts.numeric
      ? parseNumericEntitlementResponse(data, error)
      : parseEntitlementResponse(data, error);

    // Phase 6-S5-R7.3 §4 — an unreadable answer is NOT a denial and must
    // never enter the cache, or one transient blip would deny the workspace
    // for a full TTL.
    if (parsed.outcome === 'unavailable') {
      console.error('[FeatureGating] Unreadable entitlement result:', parsed.reason, error?.message);
      return { allowed: false, plan: 'error', reason: parsed.reason };
    }

    const notInPlan = parsed.allowed === false && parsed.reason === 'feature_not_in_plan';
    const result: EntitlementResult =
      (notInPlan && registryDefault(feature, parsed.plan)) || {
        allowed: parsed.allowed === true,
        limit: parsed.limit,
        limitValid: parsed.limitValid === true,
        plan: parsed.plan,
        reason: parsed.reason,
      };

    cache.set(key, { result, expiresAt: Date.now() + CACHE_TTL });
    boundEntitlementCache();
    return result;
  } catch (err) {
    console.error('[FeatureGating] Exception:', errorMessage(err));
    return { allowed: false, plan: 'error', reason: 'exception' };
  }
}

/**
 * An install running with SELF_HOST_BILLING_MODE=unlimited: everything is
 * allowed, modules and channels included, exactly as checkEntitlementFromDB
 * answers for features. Hosted deployments never set the flag and never
 * reach it.
 */
async function selfHostUnlimited(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string,
  key: string,
): Promise<EntitlementResult | null> {
  const probe = await checkEntitlementFromDB(supabaseUrl, serviceRoleKey, workspaceId, key, { selfHostBillingUnlimited: true });
  return probe.reason === SELF_HOST_UNLIMITED ? probe : null;
}

/**
 * The module/channel RPCs report a plan denial without saying whether the
 * plan said no or never mentioned the key; the entitlement RPC does, and the
 * registry default decides the second case.
 */
async function planDenialOrDefault(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string,
  key: string,
  denial: EntitlementResult,
): Promise<EntitlementResult> {
  const plan = await checkEntitlementFromDB(supabaseUrl, serviceRoleKey, workspaceId, key);
  return plan.reason === REGISTRY_DEFAULT ? plan : denial;
}

// ─── Module access (plan + override) ───
export async function checkModuleAccess(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string,
  moduleKey: string,
  opts: { selfHostBillingUnlimited?: boolean } = {},
): Promise<EntitlementResult> {
  if (opts.selfHostBillingUnlimited || selfHostBillingUnlimited()) {
    const unlimited = await selfHostUnlimited(supabaseUrl, serviceRoleKey, workspaceId, moduleKey);
    if (unlimited) return unlimited;
  }
  try {
    const supabase = serviceClientFor(supabaseUrl, serviceRoleKey);
    const { data, error } = await supabase.rpc('check_module_access', {
      _workspace_id: workspaceId,
      _module_key: moduleKey,
    });
    const parsed = parseEntitlementResponse(data, error);
    if (parsed.outcome === 'unavailable') {
      console.error('[ModuleGating] Unreadable module result:', parsed.reason, error?.message);
      return { allowed: false, reason: parsed.reason };
    }
    const result: EntitlementResult = { allowed: parsed.allowed === true, plan: parsed.plan, reason: parsed.reason };
    if (!result.allowed && parsed.reason === 'plan') {
      return await planDenialOrDefault(supabaseUrl, serviceRoleKey, workspaceId, moduleKey, result);
    }
    return result;
  } catch {
    return { allowed: false, reason: 'exception' };
  }
}

// ─── Channel access (plan + override) ───
export async function checkChannelAccess(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string,
  channelKey: string,
  opts: { selfHostBillingUnlimited?: boolean } = {},
): Promise<EntitlementResult> {
  if (opts.selfHostBillingUnlimited || selfHostBillingUnlimited()) {
    const unlimited = await selfHostUnlimited(supabaseUrl, serviceRoleKey, workspaceId, channelKey);
    if (unlimited) return unlimited;
  }
  try {
    const supabase = serviceClientFor(supabaseUrl, serviceRoleKey);
    const { data, error } = await supabase.rpc('check_channel_access', {
      _workspace_id: workspaceId,
      _channel_key: channelKey,
    });
    if (error) {
      console.error('[ChannelGating] RPC error:', error.message);
      return { allowed: false, reason: 'rpc_error' };
    }
    const row = (data && typeof data === 'object' ? data : {}) as { allowed?: unknown; plan?: unknown; source?: unknown };
    const result: EntitlementResult = {
      allowed: row.allowed === true,
      plan: typeof row.plan === 'string' ? row.plan : undefined,
      reason: typeof row.source === 'string' ? row.source : undefined,
    };
    if (!result.allowed && result.reason === 'plan') {
      return await planDenialOrDefault(supabaseUrl, serviceRoleKey, workspaceId, channelKey, result);
    }
    return result;
  } catch {
    return { allowed: false, reason: 'exception' };
  }
}

// ═══════════════════════════════════════════════════════════
// Express Middleware Factories
// ═══════════════════════════════════════════════════════════

/**
 * Require a feature entitlement from the plan.
 */
export function requireFeature(feature: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const sb = getSupabaseClient(req);
    if (!sb) return next();

    const workspaceId = gateWorkspaceIdOrRespond(req, res, 'Missing workspaceId for feature check');
    if (!workspaceId) return;

    const result = await checkEntitlementFromDB(sb.config.supabaseUrl, sb.config.supabaseServiceRoleKey, workspaceId, feature, {
      selfHostBillingUnlimited: sb.config.selfHostBillingUnlimited === true,
    });

    // Phase 6-S5-R7.3 §2 — an UNREADABLE entitlement is a retryable outage,
    // not a plan denial. Answering 403 "upgrade required" sends the customer
    // to a checkout page that cannot fix anything.
    if (isUnreadableEntitlementReason(result.reason)) {
      return res.status(503).json({ error: 'entitlement_status_unavailable', retryable: true });
    }

    if (!result.allowed) {
      return res.status(403).json({
        error: 'Feature not available on your current plan',
        feature, plan: result.plan, reason: result.reason, upgrade_required: true,
      });
    }

    (req as GatedRequest).entitlement = result;
    next();
  };
}

/**
 * Require a module to be enabled (plan + admin override).
 *
 * It stands in front of the handler, so it settles who is asking first: the
 * denial names the workspace's plan, which only its members are told, and
 * nobody else's request costs a plan lookup. The handler still authorizes
 * for itself, with the role it needs.
 */
export function requireModule(moduleKey: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const sb = getSupabaseClient(req);
    if (!sb) return next();

    const workspaceId = gateWorkspaceIdOrRespond(req, res, 'Missing workspaceId for module check');
    if (!workspaceId) return;

    if (!(await authorizeWorkspaceAccess(req, res, workspaceId))) return;
    if (await enforceModule(req, res, workspaceId, moduleKey)) next();
  };
}

/**
 * The module check behind {@link requireModule}, for a handler that has
 * authorized the caller already (never before: see there). Writes the
 * 403/503 itself and returns false when the caller must stop.
 */
export async function enforceModule(req: Request, res: Response, workspaceId: string, moduleKey: string): Promise<boolean> {
  const sb = getSupabaseClient(req);
  if (!sb) return true;
  const result = await checkModuleAccess(sb.config.supabaseUrl, sb.config.supabaseServiceRoleKey, workspaceId, moduleKey, {
    selfHostBillingUnlimited: sb.config.selfHostBillingUnlimited === true,
  });

  // R7.4 §7 — an unreadable module RPC is an outage, not a plan denial.
  if (isUnreadableEntitlementReason(result.reason)) {
    res.status(503).json({
      error: 'module_status_unavailable',
      module: moduleKey,
      retryable: true,
    });
    return false;
  }

  if (!result.allowed) {
    res.status(403).json({
      error: `Module '${moduleKey}' is not enabled`,
      module: moduleKey, plan: result.plan, upgrade_required: true,
    });
    return false;
  }
  return true;
}

/**
 * Require a channel to be enabled (plan + admin override).
 */
export function requireChannel(channelKey: string) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const sb = getSupabaseClient(req);
    if (!sb) return next();

    const workspaceId = gateWorkspaceIdOrRespond(req, res, 'Missing workspaceId for channel check');
    if (!workspaceId) return;

    const result = await checkChannelAccess(sb.config.supabaseUrl, sb.config.supabaseServiceRoleKey, workspaceId, channelKey, {
      selfHostBillingUnlimited: sb.config.selfHostBillingUnlimited === true,
    });

    if (!result.allowed) {
      return res.status(403).json({
        error: `Channel '${channelKey}' is not available on your plan`,
        channel: channelKey, upgrade_required: true,
      });
    }

    next();
  };
}

/**
 * Check a numeric limit (e.g., max agents) against current usage. Always run
 * by a handler that has authorized the caller and pinned the workspace
 * (gateWorkspace.ts); a visitor of the workspace's site is not told its plan.
 */
export function requireLimit(
  feature: string,
  currentUsageFn: (req: Request, workspaceId: string) => Promise<number>
) {
  return async (req: Request, res: Response, next: NextFunction) => {
    const sb = getSupabaseClient(req);
    if (!sb) return next();

    const workspaceId = gateWorkspaceIdOrRespond(req, res, 'Missing workspaceId for limit check');
    if (!workspaceId) return;

    // R7.4 §6/§8 — numeric mode: `allowed:true` without a usable numeric
    // limit is UNREADABLE, never "limit zero".
    const result = await checkEntitlementFromDB(
      sb.config.supabaseUrl,
      sb.config.supabaseServiceRoleKey,
      workspaceId,
      feature,
      { numeric: true, selfHostBillingUnlimited: sb.config.selfHostBillingUnlimited === true },
    );

    if (isUnreadableEntitlementReason(result.reason)) {
      return res.status(503).json({
        error: 'entitlement_status_unavailable',
        feature,
        retryable: true,
      });
    }

    const visitor = isVisitorGateCaller(req);

    if (!result.allowed) {
      return res.status(403).json({
        error: 'Feature not available on your current plan',
        feature, ...(visitor ? {} : { plan: result.plan }), upgrade_required: true,
      });
    }

    if (result.limit !== -1) {
      let currentUsage: number;
      try {
        currentUsage = await currentUsageFn(req, workspaceId);
      } catch {
        // FAIL-CLOSED: if we cannot determine usage we deny the operation,
        // but as a retryable 503 — the customer's plan is not the problem.
        return res.status(503).json({
          error: 'usage_status_unavailable',
          feature,
          retryable: true,
        });
      }
      if (currentUsage >= result.limit) {
        return res.status(403).json({
          error: `Limit reached: ${feature}`,
          feature, ...(visitor ? {} : { plan: result.plan, limit: result.limit, used: currentUsage }),
          upgrade_required: true,
        });
      }
    }

    (req as GatedRequest).entitlement = result;
    next();
  };
}

/** A `billing_plans` row as the plan lookups read it (select *). */
export interface BillingPlanRow {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  is_free?: boolean | null;
  localized?: Record<string, { name?: string | null; description?: string | null } | null | undefined> | null;
  entitlements?: Record<string, unknown> | null;
  limits?: Record<string, unknown> | null;
}

/** A `workspace_subscriptions` row as the plan lookups read it (select *). */
export interface WorkspaceSubscriptionRow extends SubscriptionPlanState {
  workspace_id?: string;
  billing_interval?: string | null;
  current_period_start?: string | null;
  past_due_since?: string | null;
  grace_period_ends_at?: string | null;
}

export interface WorkspacePlanInfo {
  /** The plan in force — the assigned one, or Free (planSelection.ts decides). */
  plan: BillingPlanRow;
  subscription: WorkspaceSubscriptionRow | null;
  entitlements: Record<string, boolean>;
  /** The plan's limits with the workspace's limit overrides applied. */
  limits: Record<string, number>;
  /** The plan's own limits, before overrides. */
  planLimits: Record<string, number>;
  /** Super Admin's per-workspace limit overrides (limit key → value). */
  limitOverrides: Record<string, { value: number; note: string | null }>;
}

/** The plan of an install that runs without plan limits: everything on, every limit unlimited. */
function selfHostPlanInfo(): WorkspacePlanInfo {
  const entitlements: Record<string, boolean> = {};
  const limits: Record<string, number> = {};
  for (const cap of CAPABILITY_REGISTRY) {
    if (cap.type === 'limit') limits[cap.key] = UNLIMITED;
    else entitlements[cap.key] = true;
  }
  return {
    plan: { id: SELF_HOST_UNLIMITED_PLAN, name: 'Unlimited', slug: SELF_HOST_UNLIMITED_PLAN, is_free: false },
    subscription: null,
    entitlements,
    limits,
    planLimits: limits,
    limitOverrides: {},
  };
}

/**
 * The plan a workspace is on, as every client is shown it and as
 * `check_workspace_entitlement` enforces it (see planSelection.ts).
 * Throws when any of it cannot be read; callers choose how to fail.
 */
export async function getWorkspacePlanInfo(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string
): Promise<WorkspacePlanInfo> {
  if (selfHostBillingUnlimited()) return selfHostPlanInfo();
  return workspacePlanInfoFrom(serviceClientFor(supabaseUrl, serviceRoleKey), workspaceId);
}

/**
 * {@link getWorkspacePlanInfo} over a client the caller already holds (the
 * same service client: `getServiceClient(config)` is `serviceClientFor` of
 * the config's own url and key). Throws when any of it cannot be read.
 */
export async function workspacePlanInfoFrom(
  supabase: SupabaseClient,
  workspaceId: string
): Promise<WorkspacePlanInfo> {
  const [{ data: subRow, error: subError }, { data: overrideRows, error: overrideError }] = await Promise.all([
    supabase.from('workspace_subscriptions').select('*').eq('workspace_id', workspaceId).maybeSingle(),
    supabase.from('workspace_limit_overrides').select('limit_key, limit_value, admin_notes').eq('workspace_id', workspaceId),
  ]);
  if (subError) throw new Error(`workspace_subscription_read_failed:${subError.message}`);
  // Self-host ships without the override tables: absent means none.
  if (overrideError && !isRelationMissing(overrideError, 'workspace_limit_overrides')) {
    throw new Error(`workspace_limit_overrides_read_failed:${overrideError.message}`);
  }
  const sub = (subRow as WorkspaceSubscriptionRow | null) ?? null;

  let plan: BillingPlanRow | null = null;
  if (sub?.plan_id && assignedPlanApplies(sub)) {
    const { data: assignedPlan, error: planError } = await supabase
      .from('billing_plans')
      .select('*')
      .eq('id', sub.plan_id)
      .maybeSingle();
    if (planError) throw new Error(`workspace_plan_read_failed:${planError.message}`);
    plan = (assignedPlan as BillingPlanRow | null) ?? null;
  }

  // No subscription, a subscription that no longer grants its plan, or a plan
  // row that is gone: the Free plan applies.
  if (!plan) {
    const { data: freePlan, error: freeError } = await supabase
      .from('billing_plans')
      .select('*')
      .eq('slug', 'free')
      .eq('is_active', true)
      .maybeSingle();
    if (freeError) throw new Error(`free_plan_read_failed:${freeError.message}`);
    if (!freePlan) throw new Error('free_plan_not_found');
    plan = freePlan as BillingPlanRow;
  }

  if (typeof plan.slug !== 'string' || !plan.slug.trim()) {
    throw new Error('resolved_plan_has_no_valid_slug');
  }

  const planLimits = (plan.limits as Record<string, number> | null | undefined) || {};
  const limitOverrides: WorkspacePlanInfo['limitOverrides'] = {};
  for (const row of (overrideRows || []) as Array<{ limit_key: string; limit_value: number; admin_notes?: string | null }>) {
    if (typeof row.limit_key === 'string' && typeof row.limit_value === 'number' && Number.isFinite(row.limit_value)) {
      limitOverrides[row.limit_key] = { value: row.limit_value, note: row.admin_notes ?? null };
    }
  }
  const limits: Record<string, number> = { ...planLimits };
  for (const [limitKey, override] of Object.entries(limitOverrides)) limits[limitKey] = override.value;

  return {
    plan,
    subscription: sub,
    entitlements: (plan.entitlements as Record<string, boolean> | null | undefined) || {},
    limits,
    planLimits,
    limitOverrides,
  };
}

/**
 * Phase 6-S5-R7.3 §3 — fail-closed variant of {@link getWorkspacePlanInfo}.
 *
 * The legacy helper swallows query errors, so an unreachable
 * `workspace_subscriptions` table silently degrades every workspace to the
 * Free plan and the customer sees limits that are not theirs. This variant
 * reports the failure instead.
 */
export async function getWorkspacePlanInfoDetailed(
  supabaseUrl: string,
  serviceRoleKey: string,
  workspaceId: string
): Promise<
  | { ok: true; value: WorkspacePlanInfo }
  | { ok: false; errorCode: 'plan_status_unavailable'; retryable: true }
> {
  try {
    return { ok: true, value: await getWorkspacePlanInfo(supabaseUrl, serviceRoleKey, workspaceId) };
  } catch (err) {
    console.error('[FeatureGating] plan info exception:', errorMessage(err));
    return { ok: false, errorCode: 'plan_status_unavailable', retryable: true };
  }
}

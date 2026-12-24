/**
 * Entitlements / capability registry — frontend client.
 *
 * Thin wrappers around the additive backend endpoints exposed by
 * `server/routes/plans.ts`. The shapes here mirror the registry
 * defined in `server/services/billing/capabilityRegistry.ts`.
 *
 * The backend remains the source of truth — these helpers exist
 * so admin / app UI does not duplicate plan interpretation logic.
 */

import { API_BASE } from './api';

/**
 * Plans routes authorize per real user (workspace membership) or platform
 * admin. The publishable anon key is not an identity, so every call carries
 * the current Supabase session token.
 */
export type CapabilityType = 'feature' | 'module' | 'channel' | 'limit';

export interface CapabilityDefinition {
  key: string;
  type: CapabilityType;
  label: string;
  description?: string;
  group: string;
  defaultValue: boolean | number | null;
  planConfigurable: boolean;
  workspaceOverridable: boolean;
  userVisible: boolean;
  internalOnly?: boolean;
  unit?: string;
  /** Legacy key kept for compatibility only — never render a toggle for it. */
  deprecated?: boolean;
  sortOrder?: number;
}

export interface EffectiveState<T = boolean | number | null> {
  value: T;
  source: 'override' | 'plan' | 'default';
  note?: string | null;
  unit?: string;
}

/** The plan fields a workspace member is shown (server: publicPlan). */
export interface EffectivePlanSummary {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  is_free?: boolean | null;
  localized?: Record<string, { name?: string | null; description?: string | null } | null | undefined> | null;
}

/** The subscription fields a workspace member is shown (server: publicSubscription). */
export interface EffectiveSubscriptionSummary {
  status: string | null;
  plan_id: string | null;
  billing_interval?: string | null;
  trial_end: string | null;
  current_period_end?: string | null;
  cancel_at_period_end?: boolean | null;
  past_due_since?: string | null;
  grace_period_ends_at?: string | null;
  free_fallback_at: string | null;
}

export interface WorkspaceEffectiveEntitlements {
  workspaceId: string;
  plan: EffectivePlanSummary | null;
  subscription: EffectiveSubscriptionSummary | null;
  features: Record<string, EffectiveState<boolean>>;
  modules: Record<string, EffectiveState<boolean>>;
  channels: Record<string, EffectiveState<boolean>>;
  limits: Record<string, EffectiveState<number | null>>;
  /** The current month's `workspace_usage_counters` row. */
  usage: Record<string, unknown> | null;
  /**
   * A paid period ending within 7 days that will not renew (simple billing:
   * server/services/billing/account/renewalNotice.ts); null otherwise.
   * `card_past_due`: the saved card's renewal payment failed.
   */
  renewal_due?: { days_left: number; period_end: string; ends_on_free: boolean; card_past_due?: boolean } | null;
  raw: { entitlements: Record<string, unknown>; limits: Record<string, unknown> };
  /** 'unlimited' on a self-host install without billing: nothing is enforced. */
  billing?: 'unlimited';
}

/** Usage per limit key, from the resolvers server-side limits enforce with. */
export interface LimitUsage {
  workspaceId: string;
  usage: Record<string, { value: number; supported: boolean; period: string } | undefined>;
}

export interface EntitlementDiagnostics {
  registrySize: number;
  plansChecked: number;
  unknownKeysInDb: Array<{ planSlug: string; key: string; bucket: 'entitlements' | 'limits' }>;
  registryKeysMissingEverywhere: string[];
  invalidLimitValues: Array<{ planSlug: string; key: string; value: unknown }>;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {credentials: 'include', headers: {} });
  if (!res.ok) {
    const body = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(body.error || `Entitlements API error: ${res.status}`);
  }
  return res.json();
}

export async function fetchCapabilityCatalog(filter?: { type?: CapabilityType; group?: string }) {
  const params = new URLSearchParams();
  if (filter?.type) params.set('type', filter.type);
  if (filter?.group) params.set('group', filter.group);
  const qs = params.toString();
  return get<{ capabilities: CapabilityDefinition[]; total: number }>(`/api/plans/capabilities${qs ? `?${qs}` : ''}`);
}

export async function fetchWorkspaceEffective(workspaceId: string) {
  return get<WorkspaceEffectiveEntitlements>(`/api/plans/workspace/${workspaceId}/effective`);
}

export async function fetchLimitUsage(workspaceId: string, keys: string[]) {
  const qs = new URLSearchParams({ keys: keys.join(',') });
  return get<LimitUsage>(`/api/plans/workspace/${workspaceId}/limit-usage?${qs.toString()}`);
}

/** The server answers at most this many keys per /limit-usage call (server/routes/plans.ts). */
export const LIMIT_USAGE_BATCH = 20;

/**
 * fetchLimitUsage for any number of keys: one call per LIMIT_USAGE_BATCH keys,
 * answers merged. Keys the server cannot measure are simply absent. A batch
 * that fails leaves its keys absent too; only a total failure throws.
 */
export async function fetchLimitUsageBatched(workspaceId: string, keys: string[]): Promise<LimitUsage['usage']> {
  const batches: string[][] = [];
  for (let i = 0; i < keys.length; i += LIMIT_USAGE_BATCH) batches.push(keys.slice(i, i + LIMIT_USAGE_BATCH));
  const results = await Promise.allSettled(batches.map((batch) => fetchLimitUsage(workspaceId, batch)));
  const merged: LimitUsage['usage'] = {};
  for (const r of results) {
    if (r.status === 'fulfilled') Object.assign(merged, r.value.usage);
  }
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed && results.every((r) => r.status === 'rejected')) throw failed.reason;
  return merged;
}

/** One finding of the plan validator (server: capabilityRegistry.validatePlanPayload). */
export interface PlanValidationIssue {
  level: 'error' | 'warning';
  key: string;
  code?:
    | 'unknown_entitlement'
    | 'entitlement_not_boolean'
    | 'limit_in_entitlements'
    | 'unknown_limit'
    | 'limit_not_number'
    | 'credit_not_unlimited'
    | 'not_a_limit';
  message: string;
}

export async function validatePlanPayload(payload: {
  entitlements?: Record<string, unknown>;
  limits?: Record<string, unknown>;
}) {
  const res = await fetch(`${API_BASE}/api/plans/admin/validate`, {credentials: 'include', 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  if (!res.ok) throw new Error(`Validate failed: ${res.status}`);
  return res.json() as Promise<{ valid: boolean; issues: PlanValidationIssue[] }>;
}

export async function fetchEntitlementDiagnostics() {
  return get<{
    registrySize: number;
    plansChecked: number;
    unknownKeysInDb: Array<{ planSlug: string; key: string; bucket: 'entitlements' | 'limits' }>;
    registryKeysMissingEverywhere: string[];
    invalidLimitValues: Array<{ planSlug: string; key: string; value: unknown }>;
  }>(`/api/plans/admin/diagnostics`);
}

/** Set or clear a workspace module override (Super Admin). */
export async function setWorkspaceModuleOverride(input: {
  workspaceId: string; moduleKey: string; enabled: boolean; adminNotes?: string;
}) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/module`, {credentials: 'include', 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Override failed: ${res.status}`);
  return res.json();
}

export async function setWorkspaceChannelOverride(input: {
  workspaceId: string; channelKey: string; enabled: boolean; adminNotes?: string;
}) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/channel`, {credentials: 'include', 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Override failed: ${res.status}`);
  return res.json();
}

export async function deleteWorkspaceModuleOverride(id: string) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/module/${id}`, {credentials: 'include', 
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Delete override failed: ${res.status}`);
  return res.json();
}

export async function deleteWorkspaceChannelOverride(id: string) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/channel/${id}`, {credentials: 'include', 
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Delete override failed: ${res.status}`);
  return res.json();
}

/** Set or clear a workspace numeric limit override (Super Admin).
 *  `limitValue` of -1 means unlimited; >= 0 caps the limit. */
export async function setWorkspaceLimitOverride(input: {
  workspaceId: string; limitKey: string; limitValue: number; adminNotes?: string;
}) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/limit`, {credentials: 'include', 
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`Override failed: ${res.status}`);
  return res.json();
}

export async function deleteWorkspaceLimitOverride(id: string) {
  const res = await fetch(`${API_BASE}/api/plans/admin/overrides/limit/${id}`, {credentials: 'include', 
    method: 'DELETE',
  });
  if (!res.ok) throw new Error(`Delete override failed: ${res.status}`);
  return res.json();
}

export interface WorkspaceOverrideRow {
  id: string;
  workspace_id: string;
  enabled?: boolean;
  admin_notes?: string | null;
  module_key?: string;
  channel_key?: string;
  limit_key?: string;
  limit_value?: number;
}

/** List existing module + channel overrides for a workspace (Super Admin). */
export async function fetchWorkspaceOverrides(workspaceId: string) {
  return get<{ modules: WorkspaceOverrideRow[]; channels: WorkspaceOverrideRow[]; limits: WorkspaceOverrideRow[] }>(
    `/api/plans/admin/overrides/${workspaceId}`,
  );
}

/** Group capabilities by `group` field, preserving sortOrder. */
export function groupCapabilities(caps: CapabilityDefinition[]): Record<string, CapabilityDefinition[]> {
  const out: Record<string, CapabilityDefinition[]> = {};
  for (const c of caps) (out[c.group] ||= []).push(c);
  for (const g of Object.keys(out)) {
    out[g].sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0));
  }
  return out;
}
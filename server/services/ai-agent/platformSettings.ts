/**
 * E12 — Platform-wide AI Agent settings service.
 *
 * Singleton-row config that controls global kill-switch + per-feature
 * enable flags. Its advanced/QA visibility columns (advanced_tools_enabled,
 * regression_runner_enabled, source_health_visible_to_customers,
 * test_harness_visible_to_customers) are kept but no longer decide anything:
 * the Advanced tools are the plan feature `ai_advanced_tools` since
 * 2026-11-03 (shared/aiAdvancedTools.ts). Managed exclusively via the Super
 * Admin Control Center; workspace UI must read the redacted capability
 * snapshot via getWorkspaceAiAgentCapabilities.
 *
 * SELF-HOSTED. PROVIDER-AGNOSTIC (no provider internals leak to clients).
 * Defaults to fully-enabled when the row is missing so an empty self-host
 * deployment still works out of the box.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { readRowsByKey, keyPage } from '../../lib/pagedRows.js';
import { isGlobalAdmin } from '../../middleware/adminBypass.js';
import { checkModuleAccess, checkEntitlementFromDB } from '../../middleware/featureGating.js';

export interface PlatformAiAgentSettings {
  id: string;
  ai_agent_enabled: boolean;
  customer_ai_agent_visible: boolean;
  advanced_tools_enabled: boolean;
  regression_runner_enabled: boolean;
  source_health_visible_to_customers: boolean;
  test_harness_visible_to_customers: boolean;
  operator_assist_enabled: boolean;
  auto_answer_enabled: boolean;
  learning_enabled: boolean;
  files_enabled: boolean;
  websites_enabled: boolean;
  qna_enabled: boolean;
  kb_enabled: boolean;
  max_customer_visible_nav_items: number;
  disabled_message: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
  /**
   * AI Proactive Nudge (AI Smart Nudge) — hard platform ceilings. These
   * ALWAYS dominate a workspace's own `widget_ai_nudge_settings` row; see
   * server/services/widget/aiNudge/policy.ts's resolveEffectiveAiNudgePolicy
   * for the clamp. Same singleton table as the rest of the AI Agent
   * platform ceilings — no second settings hierarchy.
   */
  ai_proactive_nudge_enabled: boolean;
  ai_proactive_default_mode: 'off' | 'conservative' | 'balanced' | 'active';
  ai_proactive_max_per_session_ceiling: number;
  ai_proactive_min_cooldown_seconds_ceiling: number;
  ai_proactive_max_evaluations_per_session_ceiling: number;
  /** Paid evaluations of one workspace in 24 hours, over all its visitors. */
  ai_proactive_max_evaluations_per_day_ceiling: number;
  ai_proactive_max_message_length: number;
  ai_proactive_min_confidence_floor: number;
}

const DEFAULTS: Omit<PlatformAiAgentSettings, 'id' | 'created_at' | 'updated_at'> = {
  ai_agent_enabled: true,
  customer_ai_agent_visible: true,
  advanced_tools_enabled: false,
  regression_runner_enabled: false,
  source_health_visible_to_customers: false,
  test_harness_visible_to_customers: false,
  operator_assist_enabled: true,
  auto_answer_enabled: true,
  learning_enabled: true,
  files_enabled: true,
  websites_enabled: true,
  qna_enabled: true,
  kb_enabled: true,
  max_customer_visible_nav_items: 6,
  disabled_message: null,
  metadata: {},
  ai_proactive_nudge_enabled: true,
  ai_proactive_default_mode: 'balanced',
  ai_proactive_max_per_session_ceiling: 3,
  ai_proactive_min_cooldown_seconds_ceiling: 60,
  ai_proactive_max_evaluations_per_session_ceiling: 20,
  ai_proactive_max_evaluations_per_day_ceiling: 2000,
  ai_proactive_max_message_length: 220,
  ai_proactive_min_confidence_floor: 0.55,
};

/** Fields permitted in PATCH bodies. Any other key is ignored. */
const PATCHABLE_KEYS = new Set<keyof PlatformAiAgentSettings>([
  'ai_agent_enabled',
  'customer_ai_agent_visible',
  'advanced_tools_enabled',
  'regression_runner_enabled',
  'source_health_visible_to_customers',
  'test_harness_visible_to_customers',
  'operator_assist_enabled',
  'auto_answer_enabled',
  'learning_enabled',
  'files_enabled',
  'websites_enabled',
  'qna_enabled',
  'kb_enabled',
  'max_customer_visible_nav_items',
  'disabled_message',
  'ai_proactive_nudge_enabled',
  'ai_proactive_default_mode',
  'ai_proactive_max_per_session_ceiling',
  'ai_proactive_min_cooldown_seconds_ceiling',
  'ai_proactive_max_evaluations_per_session_ceiling',
  'ai_proactive_max_evaluations_per_day_ceiling',
  'ai_proactive_max_message_length',
  'ai_proactive_min_confidence_floor',
]);

const CACHE_TTL_MS = 15_000;
let cache: { value: PlatformAiAgentSettings; ts: number } | null = null;

function applyDefaults(row: Partial<PlatformAiAgentSettings>): PlatformAiAgentSettings {
  const now = new Date().toISOString();
  return {
    id: row.id || 'default',
    created_at: row.created_at || now,
    updated_at: row.updated_at || now,
    ...DEFAULTS,
    ...row,
    metadata: { ...((row.metadata as Record<string, unknown> | undefined) || {}) },
  } as PlatformAiAgentSettings;
}

export async function getPlatformAiAgentSettings(
  config: ServerConfig,
): Promise<PlatformAiAgentSettings> {
  const now = Date.now();
  if (cache && now - cache.ts < CACHE_TTL_MS) return cache.value;

  let value: PlatformAiAgentSettings;
  let lookupFailed = false;
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('platform_ai_agent_settings')
      .select('*')
      .eq('singleton_key', true)
      .maybeSingle();
    // Phase 6-S5-R4 — a MISSING table is a greenfield self-host install and
    // still defaults open. Any OTHER error is an unresolved lookup and MUST
    // be reported so security-relevant callers can fail closed.
    if (error && !isPlatformSettingsTableMissing(error)) lookupFailed = true;
    value = applyDefaults((data as Partial<PlatformAiAgentSettings> | null) || {});
    // The mark of a failed read belongs to that read alone, never to the row.
    delete value.metadata.__lookup_failed;
  } catch {
    lookupFailed = true;
    value = applyDefaults({});
  }
  if (lookupFailed) {
    // Never cache an unresolved lookup — the next call must retry.
    return { ...value, metadata: { ...value.metadata, __lookup_failed: true } };
  }
  cache = { value, ts: now };
  return value;
}

/** The one relation that may legitimately be absent in a greenfield install. */
const PLATFORM_SETTINGS_RELATION = 'platform_ai_agent_settings';

/**
 * Phase 6-S5-R5 — EXACT missing-table detection.
 *
 * Returns true ONLY when the database reports that the relation
 * `public.platform_ai_agent_settings` itself does not exist. Everything else —
 * missing column (42703), undefined function (42883), permission denied
 * (42501), timeouts, network errors, unrelated schema-cache misses — is an
 * unresolved lookup and MUST fail closed.
 */
export function isPlatformSettingsTableMissing(error: {
  code?: string;
  message?: string;
  details?: string;
}): boolean {
  const code = String(error?.code || '');
  // 42P01 = undefined_table, PGRST205 = PostgREST "table not found in schema cache".
  if (code !== '42P01' && code !== 'PGRST205') return false;

  const haystack = `${error?.message || ''} ${error?.details || ''}`.toLowerCase();
  if (!haystack.trim()) return false;

  // The message must name THIS relation. A 42P01 mentioning any other relation
  // is a different bug and must not silently unlock greenfield defaults.
  const named = new RegExp(
    `(^|[^a-z0-9_])(public\\.)?${PLATFORM_SETTINGS_RELATION}([^a-z0-9_]|$)`,
  ).test(haystack);
  if (!named) return false;

  // Must actually be a *relation* absence, not a column/function absence that
  // happens to mention the table name.
  if (/\bcolumn\b/.test(haystack)) return false;
  if (/\bfunction\b/.test(haystack)) return false;
  if (/permission denied/.test(haystack)) return false;

  return (
    /relation .* does not exist/.test(haystack) ||
    /could not find the table/.test(haystack) ||
    /table .* does not exist/.test(haystack)
  );
}

/** True when the last settings read could not be resolved (fail-closed signal). */
export function isPlatformSettingsLookupFailed(settings: PlatformAiAgentSettings): boolean {
  return (settings.metadata as Record<string, unknown> | null)?.__lookup_failed === true;
}

export function __resetPlatformAiAgentSettingsCache(): void {
  cache = null;
}

export async function updatePlatformAiAgentSettings(
  config: ServerConfig,
  patch: Partial<PlatformAiAgentSettings>,
  actorUserId: string,
): Promise<PlatformAiAgentSettings> {
  const ok = await isGlobalAdmin(config, actorUserId);
  if (!ok) throw new Error('forbidden');

  const sanitized: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (!PATCHABLE_KEYS.has(k as keyof PlatformAiAgentSettings)) continue;
    sanitized[k] = v;
  }
  if (Object.keys(sanitized).length === 0) {
    return getPlatformAiAgentSettings(config);
  }

  const sb = getServiceClient(config);
  const current = await getPlatformAiAgentSettings(config);
  // What is saved is built on what is stored: not known, nothing is saved.
  if (isPlatformSettingsLookupFailed(current)) throw new Error('platform_ai_settings_unavailable');

  // Build audit summary: only changed keys with old → new values.
  const changes: Record<string, { old: unknown; new: unknown }> = {};
  for (const [k, v] of Object.entries(sanitized)) {
    const oldV = (current as unknown as Record<string, unknown>)[k];
    if (JSON.stringify(oldV) !== JSON.stringify(v)) {
      changes[k] = { old: oldV, new: v };
    }
  }
  const mergedMetadata: Record<string, unknown> = {
    ...(current.metadata || {}),
    last_updated_by: actorUserId,
    last_updated_at: new Date().toISOString(),
    last_change_summary: changes,
  };
  sanitized.metadata = mergedMetadata;
  sanitized.updated_at = new Date().toISOString();

  // Upsert by singleton_key=true (table has UNIQUE(singleton_key)).
  const { error } = await sb
    .from('platform_ai_agent_settings')
    .update(sanitized)
    .eq('singleton_key', true);
  if (error) throw new Error(error.message);

  // Belt-and-suspenders: insert canonical row if none exists.
  const { data: post } = await sb
    .from('platform_ai_agent_settings')
    .select('id')
    .eq('singleton_key', true)
    .maybeSingle();
  if (!post) {
    const { error: insErr } = await sb
      .from('platform_ai_agent_settings')
      .insert([{ ...DEFAULTS, ...sanitized, singleton_key: true }]);
    if (insErr) throw new Error(insErr.message);
  }

  __resetPlatformAiAgentSettingsCache();
  const next = await getPlatformAiAgentSettings(config);

  // Pass E12-Hardening — when the platform kill switch (or customer
  // visibility, or auto-answer) just transitioned OFF, scrub
  // ai_state='ai_managed' from open conversations so they re-appear in
  // Main Inbox without waiting for a fresh visitor message.
  try {
    const wentOff =
      (current.ai_agent_enabled === true && next.ai_agent_enabled === false) ||
      (current.customer_ai_agent_visible === true && next.customer_ai_agent_visible === false) ||
      (current.auto_answer_enabled === true && next.auto_answer_enabled === false);
    if (wentOff) {
      const reason = !next.ai_agent_enabled
        ? 'platform_ai_disabled'
        : !next.customer_ai_agent_visible
          ? 'customer_ai_hidden'
          : 'auto_answer_disabled';
      await repairPlatformOffConversations(config, reason);
    }
  } catch (e) {
    console.warn('[platformSettings] repair after toggle-off failed:', (e as { message?: string } | null)?.message || e);
  }
  return next;
}

/**
 * Pass E12-Hardening — sweep open conversations stuck in ai_managed and
 * restore them to Main Inbox. Idempotent. Service-role only.
 */
export async function repairPlatformOffConversations(
  config: ServerConfig,
  reason: 'platform_ai_disabled' | 'customer_ai_hidden' | 'auto_answer_disabled',
  opts?: { workspaceId?: string },
): Promise<{ scanned: number; repaired: number; skipped_closed: number; incomplete: boolean }> {
  const sb = getServiceClient(config);
  const { clearAiManagementForPlatformOff } = await import('./handoffState.js');
  // Every workspace, or the one asked for.
  const workspaceFilter = opts?.workspaceId ?? null;
  // Every open AI-held conversation, read page by page by id before any is
  // changed (the data layer caps a read at DATABASE_MAX_ROWS). Keyset pages:
  // a conversation handed back meanwhile (a live hand-off) leaves the filter
  // without shifting the pages after it, so none is skipped. Closed ones are
  // left out in SQL (a NULL status is not closed) and only counted. A failed page is reported as
  // `incomplete`; what was read is still handed back (that only ever helps).
  const [{ data: rows, error }, closed] = await Promise.all([
    readRowsByKey<{ id: string; workspace_id: string }>('id', (after, size) => keyPage(
      workspaceFilter
        ? sb.from('conversations').select('id, workspace_id').eq('ai_state', 'ai_managed').or('status.is.null,status.neq.closed').eq('workspace_id', workspaceFilter)
        : sb.from('conversations').select('id, workspace_id').eq('ai_state', 'ai_managed').or('status.is.null,status.neq.closed'),
      'id', after, size,
    )),
    workspaceFilter
      ? sb.from('conversations').select('id', { count: 'exact', head: true }).eq('ai_state', 'ai_managed').eq('status', 'closed').eq('workspace_id', workspaceFilter)
      : sb.from('conversations').select('id', { count: 'exact', head: true }).eq('ai_state', 'ai_managed').eq('status', 'closed'),
  ]);
  if (error) console.warn('[platformSettings] AI-held conversations not all read:', error.message);
  let repaired = 0;
  const skipped_closed = closed.count ?? 0;
  for (const r of rows) {
    try {
      const out = await clearAiManagementForPlatformOff(config, {
        workspaceId: r.workspace_id,
        conversationId: r.id,
        reason,
      });
      if (out.changed) repaired++;
    } catch { /* best-effort */ }
  }
  return { scanned: rows.length, repaired, skipped_closed, incomplete: !!error };
}

/** Redacted capability snapshot intended for workspace customers. */
export interface WorkspaceAiAgentCapabilities {
  /** TRUE platform kill switch (Super Admin). Never affected by plan. */
  ai_agent_enabled: boolean;
  /** TRUE platform customer-visibility switch. Never affected by plan. */
  customer_ai_agent_visible: boolean;

  /** Plan state (independent from platform state). */
  plan_ai_assistant_enabled: boolean;
  /** Always true — the Knowledge Base is a core product (Phase 6-S5-R4/R6). */
  plan_knowledge_base_enabled: boolean;
  plan_ai_kb_builder_enabled: boolean;
  plan_name: string | null;
  plan_slug: string | null;
  upgrade_required: boolean;
  entitlement_error: boolean;

  /** Derived state (platform AND plan). */
  effective_ai_agent_available: boolean;
  effective_ai_kb_builder_available: boolean;

  operator_assist_enabled: boolean;
  auto_answer_enabled: boolean;
  learning_enabled: boolean;
  files_enabled: boolean;
  websites_enabled: boolean;
  qna_enabled: boolean;
  kb_enabled: boolean;
  customer_nav: {
    overview: boolean;
    knowledge: boolean;
    behavior: boolean;
    operatorAssist: boolean;
    activity: boolean;
    settings: boolean;
  };
  advanced: {
    debug_visible: boolean;
    regression_visible: boolean;
    source_health_visible: boolean;
    test_harness_visible: boolean;
  };
  disabled_message: string | null;
  max_customer_visible_nav_items: number;
  /** Nested mirror of the same data (Phase 6-S5-R1). */
  platform: { enabled: boolean; customerVisible: boolean; disabledMessage: string | null };
  plan: {
    aiAssistantEnabled: boolean;
    knowledgeBaseEnabled: boolean;
    aiKbBuilderEnabled: boolean;
    planName: string | null;
    planSlug: string | null;
  };
  effective: { aiAgentAvailable: boolean; aiKbBuilderAvailable: boolean };
}

export async function getWorkspaceAiAgentCapabilities(
  config: ServerConfig,
  workspaceId: string,
  userId: string | null,
): Promise<WorkspaceAiAgentCapabilities> {
  const s = await getPlatformAiAgentSettings(config);
  const isAdmin = userId ? await isGlobalAdmin(config, userId).catch(() => false) : false;

  // ── Phase 6-S5-R1 — platform state and plan state are SEPARATE. ──
  // Platform fields below reflect ONLY the Super Admin toggles. Plan
  // entitlements live in their own fields; the UI derives `effective_*`.
  let entitlementError = false;
  const lookup = async (key: string) => {
    if (!workspaceId) return { allowed: false, plan: null as string | null };
    try {
      const r = await checkModuleAccess(
        config.supabaseUrl,
        config.supabaseServiceRoleKey,
        workspaceId,
        key,
      );
      if (r.reason === 'rpc_error' || r.reason === 'exception') entitlementError = true;
      return { allowed: !!r.allowed, plan: (r.plan as string | undefined) ?? null };
    } catch {
      entitlementError = true;
      return { allowed: false, plan: null as string | null };
    }
  };

  /** FEATURE entitlements resolve through check_workspace_entitlement. */
  const featureLookup = async (key: string) => {
    if (!workspaceId) return { allowed: false, plan: null as string | null };
    try {
      const r = await checkEntitlementFromDB(
        config.supabaseUrl,
        config.supabaseServiceRoleKey,
        workspaceId,
        key,
      );
      if (r.reason === 'rpc_error' || r.reason === 'exception') entitlementError = true;
      return {
        allowed: r.allowed === true && r.reason !== 'rpc_error' && r.reason !== 'exception',
        plan: ((r as { plan?: string }).plan) ?? null,
      };
    } catch {
      entitlementError = true;
      return { allowed: false, plan: null as string | null };
    }
  };

  // Phase 6-S5-R6 — capability alignment with server/services/ai-kb/access.ts:
  //   knowledge_base → ALWAYS available (core product, never plan-gated)
  //   ai_assistant   → MODULE      (check_module_access)
  //   ai_kb_builder  → FEATURE     (check_workspace_entitlement)
  // A feature is never resolved through the module RPC and vice versa.
  const aiPlan = await lookup('ai_assistant');
  const builderPlan = await featureLookup('ai_kb_builder');

  const platformEnabled = s.ai_agent_enabled === true;
  const customerVisible = s.customer_ai_agent_visible === true;
  // Super admins bypass plan for diagnostics only (never the kill switch).
  const aiPlanEnabled = aiPlan.allowed || isAdmin;
  // The Knowledge Base is a core product: never plan-gated, never gated by
  // the AI platform switch. Reported as a constant so the UI stays aligned.
  const kbPlanEnabled = true;
  const builderPlanEnabled = builderPlan.allowed || isAdmin;

  const effectiveAiAvailable = platformEnabled && customerVisible && aiPlanEnabled;
  // Builder needs AI available + the ai_kb_builder FEATURE. It must not
  // depend on a knowledge_base entitlement that no longer exists.
  const effectiveBuilderAvailable = effectiveAiAvailable && builderPlanEnabled;

  // Nav flags describe what an *entitled* user may see. They stay driven by
  // the platform toggles; the plan gate is applied by the client
  // (non-mounting PlanAccessGate) and by the server middleware.
  const killOn = !platformEnabled;
  const customerCanSee = platformEnabled && customerVisible;
  // The Advanced tools: the plan rule the advanced-tools guard applies
  // (shared/aiAdvancedTools.ts: the Super Admin, or the plan's
  // ai_advanced_tools and the workspace's owner or an admin), never the old
  // advanced_tools_enabled / *_visible_to_customers switches (owner,
  // 2026-11-03). One answer for every advanced surface.
  let advancedAllowed = false;
  if (!killOn && (isAdmin || customerCanSee) && userId) {
    const { canAccessAiAgentAdvancedToolsServer } = await import('./customerSafe.js');
    advancedAllowed = isAdmin || await canAccessAiAgentAdvancedToolsServer(config, userId, workspaceId).catch(() => false);
  }
  const navOk = (flag: boolean) => !killOn && (isAdmin || (customerCanSee && flag));

  const planName = aiPlan.plan || builderPlan.plan || null;

  return {
    ai_agent_enabled: platformEnabled,
    customer_ai_agent_visible: customerVisible,

    plan_ai_assistant_enabled: aiPlanEnabled,
    plan_knowledge_base_enabled: kbPlanEnabled,
    plan_ai_kb_builder_enabled: builderPlanEnabled,
    plan_name: planName,
    plan_slug: planName,
    upgrade_required: platformEnabled && customerVisible && !aiPlanEnabled,
    entitlement_error: entitlementError,

    effective_ai_agent_available: effectiveAiAvailable,
    effective_ai_kb_builder_available: effectiveBuilderAvailable,

    operator_assist_enabled: s.operator_assist_enabled,
    auto_answer_enabled: s.auto_answer_enabled,
    learning_enabled: s.learning_enabled,
    files_enabled: s.files_enabled,
    websites_enabled: s.websites_enabled,
    qna_enabled: s.qna_enabled,
    kb_enabled: s.kb_enabled,
    customer_nav: {
      overview: !killOn && (isAdmin || customerCanSee),
      knowledge: navOk(s.files_enabled || s.websites_enabled || s.qna_enabled || s.kb_enabled),
      behavior: !killOn && (isAdmin || customerCanSee),
      operatorAssist: navOk(s.operator_assist_enabled),
      activity: !killOn && (isAdmin || customerCanSee),
      settings: !killOn && (isAdmin || customerCanSee),
    },
    advanced: {
      debug_visible: advancedAllowed,
      regression_visible: advancedAllowed,
      source_health_visible: advancedAllowed,
      test_harness_visible: advancedAllowed,
    },
    disabled_message: s.disabled_message,
    max_customer_visible_nav_items: s.max_customer_visible_nav_items,
    platform: {
      enabled: platformEnabled,
      customerVisible,
      disabledMessage: s.disabled_message,
    },
    plan: {
      aiAssistantEnabled: aiPlanEnabled,
      knowledgeBaseEnabled: kbPlanEnabled,
      aiKbBuilderEnabled: builderPlanEnabled,
      planName,
      planSlug: planName,
    },
    effective: {
      aiAgentAvailable: effectiveAiAvailable,
      aiKbBuilderAvailable: effectiveBuilderAvailable,
    },
  };
}

/**
 * AI Agent router — platform domain.
 *
 * Mechanically extracted from the original server/routes/aiAgent.ts (Phase 3
 * router split). Route paths, middleware order, auth, validation, rate
 * limits and response shapes are unchanged from the original file.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import {
  getPlatformAiAgentSettings,
  updatePlatformAiAgentSettings,
} from '../../services/ai-agent/platformSettings.js';
import { resolveCurrentUserId, sendUnresolvedUser } from './shared.js';
import { getServiceClient } from '../../supabase.js';
import { readRows } from '../../lib/pagedRows.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { recordAdminChange } from '../../services/auditLog.js';
import { watchAdminRequest } from '../../services/adminTrail.js';
import { getMonitoringCollector } from '../../services/observability/collector/index.js';
import { aiWalletRate } from '../../services/billing/account/aiPacks.js';
import { canAccessAiAgentPlatformPagesServer } from '../../services/ai-agent/customerSafe.js';

export const platformRouter: Router = express.Router();

type ConfiguredRequest = Request & { serverConfig?: ServerConfig };

/** Optional-chained `.message` of an unknown thrown value, without normalising it. */
function errorMessageOf(e: unknown): string | undefined {
  return (e as { message?: string } | null | undefined)?.message;
}

/** Logs what failed and answers 500 with a code, never with the database's text. */
function failed(res: Response, code: string, e: unknown) {
  console.error(`[ai-agent] ${code}:`, errorMessageOf(e) ?? e);
  return res.status(500).json({ error: code });
}

/** A whole number an `integer` column holds. */
const count = z.number().int().min(0).max(2_147_483_647);

/** The settings a PATCH may carry (PATCHABLE_KEYS in platformSettings.ts), each in its column's type. */
const settingsPatchSchema = z.object({
  ai_agent_enabled: z.boolean(),
  customer_ai_agent_visible: z.boolean(),
  advanced_tools_enabled: z.boolean(),
  regression_runner_enabled: z.boolean(),
  source_health_visible_to_customers: z.boolean(),
  test_harness_visible_to_customers: z.boolean(),
  operator_assist_enabled: z.boolean(),
  auto_answer_enabled: z.boolean(),
  learning_enabled: z.boolean(),
  files_enabled: z.boolean(),
  websites_enabled: z.boolean(),
  qna_enabled: z.boolean(),
  kb_enabled: z.boolean(),
  max_customer_visible_nav_items: count,
  disabled_message: z.string().nullable(),
  ai_proactive_nudge_enabled: z.boolean(),
  ai_proactive_default_mode: z.enum(['off', 'conservative', 'balanced', 'active']),
  ai_proactive_max_per_session_ceiling: count,
  ai_proactive_min_cooldown_seconds_ceiling: count,
  ai_proactive_max_evaluations_per_session_ceiling: count,
  ai_proactive_max_evaluations_per_day_ceiling: count,
  ai_proactive_max_message_length: count,
  ai_proactive_min_confidence_floor: z.number().min(0).max(1),
}).partial();

/**
 * In-handler platform-admin check for the read-only /platform/* endpoints.
 * Defense in depth: these handlers must stay admin-only even if the
 * path-matching ADVANCED_PATH_PATTERNS guard in ./index.ts is ever skipped
 * (e.g. a re-spelled URL) or the router is mounted elsewhere. Uses the same
 * decision (`has_role(uid,'admin')`, via canAccessAiAgentPlatformPagesServer)
 * and the same response shapes as that guard, so legitimate admin traffic
 * is unaffected. Platform pages are never a plan's: a workspace whose plan
 * has `ai_advanced_tools` still gets 403 here. Writes the response and
 * returns null when denied.
 */
async function requireAiAgentPlatformAdmin(req: Request, res: Response): Promise<string | null> {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const { userId, reason } = await resolveCurrentUserId(req, config);
  if (!userId) {
    sendUnresolvedUser(res, reason);
    return null;
  }
  const ok = await canAccessAiAgentPlatformPagesServer(config, userId).catch(() => false);
  if (!ok) {
    res.status(403).json({ error: 'advanced_ai_tools_not_available' });
    return null;
  }
  return userId;
}


// ─── E12 Super Admin: GET /platform/settings ───
// Guarded by ADVANCED_PATH_PATTERNS middleware (admin-only) AND by an
// in-handler platform-admin check.
platformRouter.get('/platform/settings', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  if (!(await requireAiAgentPlatformAdmin(req, res))) return;
  try {
    const settings = await getPlatformAiAgentSettings(config);
    return res.json({ settings });
  } catch (e: unknown) {
    return failed(res, 'platform_settings_read_failed', e);
  }
});

// ─── E12 Super Admin: PATCH /platform/settings ───
// Guarded by ADVANCED_PATH_PATTERNS middleware (admin-only). Checks
// the settings it knows (400 for a wrong value); ignores unknown keys.
platformRouter.patch('/platform/settings', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  const { userId, reason } = await resolveCurrentUserId(req, config);
  if (!userId) return sendUnresolvedUser(res, reason);
  const parsed = settingsPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_body', details: parsed.error.flatten().fieldErrors });
  }
  try {
    // Phase 6-S5-R5 — capture the PREVIOUS state so we can detect the real
    // false → true transition instead of fanning out on every patch.
    const previous = await getPlatformAiAgentSettings(config);
    const settings = await updatePlatformAiAgentSettings(
      config,
      parsed.data,
      userId,
    );
    // Saved, so this is a platform admin (the service asks): the change trail,
    // as for the routes behind requirePlatformAdmin.
    watchAdminRequest(req, res, userId);
    await recordAdminChange(config, getServiceClient(config), {
      actorId: userId, ip: req.ip, action: 'admin.ai_agent.updated', entityType: 'platform_ai_agent_settings',
      before: { ...previous, metadata: undefined }, after: { ...settings, metadata: undefined },
    });
    // Every widget's AI snapshot depends on these switches, on every node.
    publishCacheInvalidation(['all']);
    // Only a genuine OFF → ON transition re-arms deferred indexing for every
    // workspace. ON → ON does nothing; ON → OFF only clears caches implicitly
    // (events stay deferred and retryable on their own backoff).
    const turnedOn =
      previous.ai_agent_enabled === false && settings.ai_agent_enabled === true;
    let fanout: { scheduled: boolean; jobId?: string | null } = { scheduled: false };
    if (turnedOn) {
      const { handlePlatformAiEnabled } = await import(
        '../../services/billing/entitlementChange.js'
      );
      // Phase 6-S5-R6 — durable, restart-safe queue job; the worker walks
      // public.workspaces with a keyset cursor.
      const r = await handlePlatformAiEnabled(config, {
        previousEnabled: previous.ai_agent_enabled === true,
        nextEnabled: settings.ai_agent_enabled === true,
      });
      fanout = { scheduled: r.ok && !r.skipped, jobId: r.jobId };
    }
    return res.json({ settings, entitlement_fanout: fanout });
  } catch (e: unknown) {
    if (String(errorMessageOf(e)) === 'forbidden') {
      return res.status(403).json({ error: 'forbidden' });
    }
    return failed(res, 'platform_settings_update_failed', e);
  }
});

// ─── E12 Super Admin: GET /platform/ai-proactive-stats ───
// Guarded by ADVANCED_PATH_PATTERNS middleware (admin-only) AND by an
// in-handler platform-admin check. Bounded,
// aggregate-only cross-workspace view — reuses the same tables the
// workspace-level stats endpoint reads (widget_ai_nudge_settings,
// widget_smart_events, ai_runs) plus the existing in-memory observability
// collector for failure/suppression counts. No raw per-evaluation table.
platformRouter.get('/platform/ai-proactive-stats', async (req: Request, res: Response) => {
  const config = (req as ConfiguredRequest).serverConfig as ServerConfig;
  // Defense in depth — see requireAiAgentPlatformAdmin.
  if (!(await requireAiAgentPlatformAdmin(req, res))) return;
  try {
    const sb = getServiceClient(config);
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    // Exact counts per event type, and the runs' costs paged: the data layer
    // caps a single read at DATABASE_MAX_ROWS (1000).
    const EVENT_TYPES = ['shown', 'dismissed', 'cta_clicked', 'widget_opened', 'conversation_started'] as const;
    const [{ count: workspacesUsing }, eventCounts, { data: runs }] = await Promise.all([
      sb.from('widget_ai_nudge_settings').select('workspace_id', { count: 'exact', head: true }).eq('enabled', true),
      Promise.all(EVENT_TYPES.map(async (type) => (await sb.from('widget_smart_events')
        .select('id', { count: 'exact', head: true })
        .eq('source', 'ai_proactive').eq('event_type', type).gte('created_at', since)).count || 0)),
      readRows<{ id: string; customer_charge_irr: unknown; provider_cost_usd: unknown }>((from, to) => sb.from('ai_runs')
        .select('id, customer_charge_irr, provider_cost_usd')
        .eq('entry_point', 'proactive_nudge').gte('created_at', since)
        .order('id', { ascending: true })
        .range(from, to)),
    ]);
    const counters = { shown: 0, dismissed: 0, cta_clicked: 0, widget_opened: 0, conversation_started: 0 };
    EVENT_TYPES.forEach((type, i) => { counters[type] = eventCounts[i]; });
    let costUsd = 0;
    let chargeIrr = 0;
    for (const r of (runs || []) as Array<{ provider_cost_usd: unknown; customer_charge_irr: unknown }>) {
      costUsd += Number(r.provider_cost_usd) || 0;
      chargeIrr += Number(r.customer_charge_irr) || 0;
    }
    const usdRate = await aiWalletRate(config, 'USD');
    const collector = getMonitoringCollector();
    const windowSeconds = 24 * 3600;
    const failures = {
      evaluated: collector.queryRealtimeCount('ai_nudge.evaluated', windowSeconds),
      suppressed: collector.queryRealtimeCount('ai_nudge.suppressed', windowSeconds),
      shown: collector.queryRealtimeCount('ai_nudge.shown', windowSeconds),
      timeout: collector.queryRealtimeCount('ai_nudge.timeout', windowSeconds),
      invalid_response: collector.queryRealtimeCount('ai_nudge.invalid_response', windowSeconds),
      billing_denied: collector.queryRealtimeCount('ai_nudge.billing_denied', windowSeconds),
      provider_unavailable: collector.queryRealtimeCount('ai_nudge.provider_unavailable', windowSeconds),
    };
    return res.json({
      workspacesUsing: workspacesUsing || 0,
      counters,
      // The AI wallet counts in Rial; the dollars of it are null without a published rate.
      aiUsage: { costUsd, chargeIrr, chargeUsd: usdRate === null ? null : chargeIrr / usdRate, runs: (runs || []).length },
      last24h: failures,
    });
  } catch (e: unknown) {
    return failed(res, 'ai_proactive_stats_failed', e);
  }
});

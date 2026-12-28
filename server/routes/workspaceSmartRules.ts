/**
 * Workspace Smart Engagement — server-side publish boundary.
 *
 * Publishing (draft -> live visitor payload) must happen here, not from the
 * browser: the server re-validates the full rule with the shared Zod schema,
 * rejects unsafe URLs / incomplete config / unknown schema versions, and is
 * the only writer of `published_version` and the `published_*` snapshot
 * columns that `loadPublicSmartRules` serves to visitors.
 */
import { Router, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { isPlainObject } from '../lib/secretRedaction.js';
import {
  validateSmartRuleForPublish,
  SMART_LIMITS,
  SMART_SNAPSHOT_CONFIG_KEYS,
  SMART_STATUSES,
} from '../../src/lib/widget/smartRules.js';
import { AI_NUDGE_SETTING_RANGES, resolveEffectiveAiNudgePolicy, getWidgetAiNudgeSettings } from '../services/widget/aiNudge/policy.js';
import { resolveWidgetEntitlements } from '../services/widget/entitlements.js';
import { planHasFlows } from '../services/widget/flows/publicFlows.js';
import { isFlowsTableMissing } from '../services/widget/flows/store.js';
import { VISITOR_FLOWS_KEY } from '../../shared/visitorWidgetPlanKeys.js';
import { accountCurrency } from '../services/billing/account/index.js';
import { aiWalletRate } from '../services/billing/account/aiPacks.js';
import { evaluateAiProactiveEligibility, type AiJourneyContext, type SmartEvalContext } from '../../src/lib/widget/smartEngine.js';

export const workspaceSmartRulesRouter = Router();

/** Logs a failure and names it for the JSON body: a code, never the database's text. */
function errorText(err: unknown): string {
  console.error('[smart-rules] failed:', (err as { message?: unknown } | null)?.message ?? err);
  return 'internal_error';
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const SELECT = 'id, workspace_id, name, description, status, priority, schema_version, published_version, '
  + 'trigger_config, audience_config, content_config, presentation_config, schedule_config, '
  + 'frequency_config, behavior_config, created_at, updated_at, published_at';

/** What visitors get of a rule: the columns publishing copies, and their snapshots. */
const PUBLISHED_KEYS = [...SMART_SNAPSHOT_CONFIG_KEYS, 'priority', 'schema_version'] as const;
const LIST_SELECT = [SELECT, ...PUBLISHED_KEYS.map((key) => `published_${key}`)].join(', ');

/**
 * A rule for the list: the snapshots become one answer, whether what is
 * written still waits to be published. Both sides are jsonb, whose keys come
 * back in one order.
 */
function listedRule(row: RuleRow): RuleRow {
  const rule: RuleRow = { ...row, unpublished_changes: false };
  for (const key of PUBLISHED_KEYS) {
    if (JSON.stringify(row[key]) !== JSON.stringify(row[`published_${key}`])) rule.unpublished_changes = true;
    delete rule[`published_${key}`];
  }
  return rule;
}

/** A rule row (the SELECT columns), loosely typed. */
type RuleRow = Record<string, unknown> & { published_version?: unknown; priority?: unknown; schema_version?: unknown };

async function loadRule(sb: ServiceClient, workspaceId: string, ruleId: string, columns = SELECT): Promise<RuleRow | null> {
  if (!UUID_RE.test(ruleId)) return null;
  const { data, error } = await sb
    .from('widget_smart_rules')
    .select(columns)
    .eq('id', ruleId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as RuleRow | null) ?? null;
}

/** The guided flow a rule starts; '' for one that starts none yet. Null: it is no such rule. */
function flowOfRule(presentation: unknown): string | null {
  const { action, flow_id: flow } = (isPlainObject(presentation) ? presentation : {}) as { action?: unknown; flow_id?: unknown };
  return action === 'start_flow' ? (typeof flow === 'string' ? flow.toLowerCase() : '') : null;
}

/**
 * Whether the plan lets a rule start the flow it names; else answered. One it
 * named before (`before`) may be sent back as it is without the plan too.
 */
async function flowAllowed(res: Response, config: ServerConfig, workspaceId: string, presentation: unknown, before: unknown): Promise<boolean> {
  const flow = flowOfRule(presentation);
  if (flow === null || flow === flowOfRule(before)) return true;
  const entitlements = await resolveWidgetEntitlements(config, workspaceId);
  if (planHasFlows(entitlements)) return true;
  if (entitlements.degraded) res.status(503).json({ error: 'entitlements_unavailable', retryable: true });
  else res.status(403).json({ error: 'plan_upgrade_required', denied: [VISITOR_FLOWS_KEY] });
  return false;
}

// POST /api/workspaces/:workspaceId/smart-rules/:ruleId/publish
workspaceSmartRulesRouter.post('/:workspaceId/smart-rules/:ruleId/publish', async (req, res) => {
  const { workspaceId, ruleId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const rule = await loadRule(sb, workspaceId, ruleId, `${SELECT}, published_presentation_config`);
    if (!rule) return res.status(404).json({ error: 'not_found' });

    const issues = validateSmartRuleForPublish({ ...rule, status: 'active' });
    if (issues.length) return res.status(400).json({ error: 'validation_failed', issues });
    const flow = flowOfRule(rule.presentation_config);
    if (flow) {
      if (!(await flowAllowed(res, config, workspaceId, rule.presentation_config, rule.published_presentation_config))) return;
      // A paused or unpublished one may be named: until it is live the rule opens the chat.
      const there = await sb.from('widget_flows').select('id').eq('workspace_id', workspaceId).eq('id', flow).maybeSingle();
      if (there.error && !isFlowsTableMissing(there.error)) throw there.error;
      if (!there.data) return res.status(404).json({ error: 'flow_not_found' });
    }

    const patch: Record<string, unknown> = {
      status: 'active',
      published_version: (Number(rule.published_version) || 0) + 1,
      published_at: new Date().toISOString(),
      published_priority: rule.priority,
      published_schema_version: rule.schema_version,
    };
    for (const key of SMART_SNAPSHOT_CONFIG_KEYS) {
      patch[`published_${key}`] = rule[key];
    }

    const { data, error } = await sb
      .from('widget_smart_rules')
      .update(patch)
      .eq('id', ruleId)
      .eq('workspace_id', workspaceId)
      .select(SELECT)
      .single();
    if (error) return res.status(500).json({ error: errorText(error) });
    // The widget config serves the published, active rules.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    res.json({ rule: data });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// POST /api/workspaces/:workspaceId/smart-rules/:ruleId/unpublish
workspaceSmartRulesRouter.post('/:workspaceId/smart-rules/:ruleId/unpublish', async (req, res) => {
  const { workspaceId, ruleId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const rule = await loadRule(sb, workspaceId, ruleId);
    if (!rule) return res.status(404).json({ error: 'not_found' });

    // Snapshot stays intact — unpublishing only stops new visitor delivery.
    const { data, error } = await sb
      .from('widget_smart_rules')
      .update({ status: 'paused' })
      .eq('id', ruleId)
      .eq('workspace_id', workspaceId)
      .select(SELECT)
      .single();
    if (error) return res.status(500).json({ error: errorText(error) });
    // The widget config serves the published, active rules.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    res.json({ rule: data });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// ─────────────────────────────────────────────────────────────────────────
// CRUD over the Express boundary.
// The browser has no Supabase session in this self-hosted deployment
// (first-party auth), so RLS-scoped direct table reads always returned an
// empty list. All rule reads/writes go through the service client here,
// gated by `authorizeWorkspaceAccess`.
// ─────────────────────────────────────────────────────────────────────────

// GET /api/workspaces/:workspaceId/smart-rules
workspaceSmartRulesRouter.get('/:workspaceId/smart-rules', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const sb = getServiceClient(serverConfigOf(req));
    const { data, error } = await sb
      .from('widget_smart_rules')
      .select(LIST_SELECT)
      .eq('workspace_id', workspaceId)
      .order('priority', { ascending: false })
      .order('updated_at', { ascending: false });
    if (error) return res.status(500).json({ error: errorText(error) });
    res.json({ rules: ((data || []) as unknown as RuleRow[]).map(listedRule) });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// GET /api/workspaces/:workspaceId/smart-rules/stats
workspaceSmartRulesRouter.get('/:workspaceId/smart-rules/stats', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const sb = getServiceClient(serverConfigOf(req));
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    // Counted whole by the database (migration 323b), the rules' own events only.
    const { data, error } = await sb.rpc('widget_smart_rule_stats', { p_workspace_id: workspaceId, p_since: since });
    if (error) return res.status(500).json({ error: errorText(error) });
    const map: Record<string, { shown: number; opened: number; dismissed: number; cta: number; conversations: number }> = {};
    for (const [ruleId, counts] of Object.entries((data || {}) as Record<string, Record<string, number>>)) {
      const of = (type: string) => Number(counts[type]) || 0;
      map[ruleId] = {
        shown: of('shown'),
        opened: of('opened') + of('widget_opened'),
        dismissed: of('dismissed'),
        cta: of('cta_clicked'),
        conversations: of('conversation_started'),
      };
    }
    res.json({ stats: map });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

const configSchema = z.custom<Record<string, unknown>>((v) => isPlainObject(v), 'Expected an object');

/**
 * What a rule's row can hold. A draft may be unfinished, so its configs are
 * only checked to be objects here; publishing checks them whole.
 */
const ruleSchema = z.object({
  // Characters as the column counts them.
  name: z.string().refine((v) => v.trim().length > 0 && [...v].length <= SMART_LIMITS.maxNameLength, 'Expected 1 to 80 characters'),
  description: z.string().nullable().optional(),
  status: z.enum(SMART_STATUSES).optional(),
  priority: z.number().int().min(0).max(1000).optional(),
  schema_version: z.number().int().min(1).max(1000).optional(),
  trigger_config: configSchema.optional(),
  audience_config: configSchema.optional(),
  content_config: configSchema.optional(),
  presentation_config: configSchema.optional(),
  schedule_config: configSchema.optional(),
  frequency_config: configSchema.optional(),
  behavior_config: configSchema.optional(),
});
const rulePatchSchema = ruleSchema.partial();

/** The fields to write, or what is wrong with them, in the shape publishing answers. */
function readRule(schema: typeof ruleSchema | typeof rulePatchSchema, body: unknown) {
  const parsed = schema.safeParse(body ?? {});
  if (!parsed.success) {
    return { issues: parsed.error.issues.map((issue) => ({ path: issue.path.join('.'), message: issue.message })) };
  }
  // `active` is only reachable through the publish endpoint.
  const { status, ...fields } = parsed.data;
  return { fields: status === undefined || status === 'active' ? fields : { ...fields, status } };
}

// POST /api/workspaces/:workspaceId/smart-rules  (create draft)
workspaceSmartRulesRouter.post('/:workspaceId/smart-rules', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const input = readRule(ruleSchema, req.body);
  if (input.issues) return res.status(400).json({ error: 'validation_failed', issues: input.issues });
  try {
    const config = serverConfigOf(req);
    if (!(await flowAllowed(res, config, workspaceId, input.fields.presentation_config, null))) return;
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('widget_smart_rules')
      .insert({ ...input.fields, workspace_id: workspaceId })
      .select(SELECT)
      .single();
    if (error) return res.status(500).json({ error: errorText(error) });
    // The widget config serves the published, active rules.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    res.json({ rule: data });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// PATCH /api/workspaces/:workspaceId/smart-rules/:ruleId
workspaceSmartRulesRouter.patch('/:workspaceId/smart-rules/:ruleId', async (req, res) => {
  const { workspaceId, ruleId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const input = readRule(rulePatchSchema, req.body);
  if (input.issues) return res.status(400).json({ error: 'validation_failed', issues: input.issues });
  try {
    const sb = getServiceClient(serverConfigOf(req));
    const rule = await loadRule(sb, workspaceId, ruleId);
    if (!rule) return res.status(404).json({ error: 'not_found' });
    // Nothing to write (`active` alone is not): the rule as it is.
    if (Object.keys(input.fields).length === 0) return res.json({ rule });
    if (!(await flowAllowed(res, serverConfigOf(req), workspaceId, input.fields.presentation_config, rule.presentation_config))) return;
    const { data, error } = await sb
      .from('widget_smart_rules')
      .update(input.fields)
      .eq('id', ruleId)
      .eq('workspace_id', workspaceId)
      .select(SELECT)
      .maybeSingle();
    if (error) return res.status(500).json({ error: errorText(error) });
    // Deleted since it was read.
    if (!data) return res.status(404).json({ error: 'not_found' });
    // The widget config serves the published, active rules.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    res.json({ rule: data });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// DELETE /api/workspaces/:workspaceId/smart-rules/:ruleId
workspaceSmartRulesRouter.delete('/:workspaceId/smart-rules/:ruleId', async (req, res) => {
  const { workspaceId, ruleId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  // No rule has such an id; deleting one that is gone answers the same.
  if (!UUID_RE.test(ruleId)) return res.json({ ok: true });
  try {
    const sb = getServiceClient(serverConfigOf(req));
    const { error } = await sb
      .from('widget_smart_rules')
      .delete()
      .eq('id', ruleId)
      .eq('workspace_id', workspaceId);
    if (error) return res.status(500).json({ error: errorText(error) });
    publishCacheInvalidation([`widget:${workspaceId}`]);
    res.json({ ok: true });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// ═══════════════════════════════════════════════════════════════════════
// AI Proactive Nudge — workspace configuration, stats, preview.
// Additive to the Smart Engagement surface above; not a second engine.
// ═══════════════════════════════════════════════════════════════════════
const AI_NUDGE_WRITABLE_KEYS = [
  'enabled', 'mode', 'include_paths', 'exclude_paths', 'guidance',
  'use_kb', 'use_journey', 'use_returning_visitor',
  'max_per_session', 'cooldown_seconds',
  'stop_after_dismiss', 'stop_after_widget_open', 'stop_after_conversation',
  'mobile_enabled',
] as const;

function pickAiNudgeWritable(body: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of AI_NUDGE_WRITABLE_KEYS) {
    if (body && Object.prototype.hasOwnProperty.call(body, key)) out[key] = (body as Record<string, unknown>)[key];
  }
  if (Array.isArray(out.include_paths)) out.include_paths = out.include_paths.slice(0, 50).map((v: unknown) => String(v).slice(0, 300));
  if (Array.isArray(out.exclude_paths)) out.exclude_paths = out.exclude_paths.slice(0, 50).map((v: unknown) => String(v).slice(0, 300));
  if (typeof out.guidance === 'string') out.guidance = out.guidance.slice(0, 500);
  return out;
}

/** The nudge settings in their columns' types; the numbers' ranges are invalidAiNudgeNumber's. */
const aiNudgePatchSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['off', 'conservative', 'balanced', 'active']),
  include_paths: boundedArray(z.string(), 50),
  exclude_paths: boundedArray(z.string(), 50),
  guidance: z.string().nullable(),
  use_kb: z.boolean(),
  use_journey: z.boolean(),
  use_returning_visitor: z.boolean(),
  max_per_session: z.number(),
  cooldown_seconds: z.number(),
  stop_after_dismiss: z.boolean(),
  stop_after_widget_open: z.boolean(),
  stop_after_conversation: z.boolean(),
  mobile_enabled: z.boolean(),
}).partial();

/** The first number the settings cannot hold, as its error code. The platform's own ceilings apply where a value is used. */
function invalidAiNudgeNumber(patch: Record<string, unknown>): string | null {
  for (const [key, { min, max }] of Object.entries(AI_NUDGE_SETTING_RANGES)) {
    const value = patch[key];
    if (key in patch && !(typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max)) return `invalid_${key}`;
  }
  return null;
}

// GET /api/workspaces/:workspaceId/ai-nudge-settings — raw row + platform-clamped effective policy.
workspaceSmartRulesRouter.get('/:workspaceId/ai-nudge-settings', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    const [settings, effective] = await Promise.all([
      getWidgetAiNudgeSettings(config, workspaceId),
      resolveEffectiveAiNudgePolicy(config, workspaceId),
    ]);
    res.json({ settings, effective });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// PATCH /api/workspaces/:workspaceId/ai-nudge-settings
workspaceSmartRulesRouter.patch('/:workspaceId/ai-nudge-settings', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    const writable = pickAiNudgeWritable(req.body);
    const invalid = invalidAiNudgeNumber(writable);
    if (invalid) return res.status(400).json({ error: invalid });
    const parsed = aiNudgePatchSchema.safeParse(writable);
    if (!parsed.success) {
      return res.status(400).json({ error: 'invalid_body', details: parsed.error.flatten().fieldErrors });
    }
    const patch = parsed.data;
    const { data, error } = await sb
      .from('widget_ai_nudge_settings')
      .upsert({ workspace_id: workspaceId, ...patch }, { onConflict: 'workspace_id' })
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: errorText(error) });
    // The widget config carries the nudge's {enabled, mode}.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    const effective = await resolveEffectiveAiNudgePolicy(config, workspaceId);
    res.json({ settings: data, effective });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

// GET /api/workspaces/:workspaceId/ai-nudge-settings/stats — 30-day lifecycle counters, and what the
// workspace was charged for the AI, in its account's currency. The provider's cost is never answered
// (aiBilling.ts: a workspace sees final numbers only).
workspaceSmartRulesRouter.get('/:workspaceId/ai-nudge-settings/stats', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    // Counted whole by the database (migration 323b); a failed read is an error, never zeros.
    const [{ data, error }, currency] = await Promise.all([
      sb.rpc('widget_ai_nudge_stats', { p_workspace_id: workspaceId, p_since: since }),
      accountCurrency(config, workspaceId).catch(() => null),
    ]);
    if (error) return res.status(500).json({ error: errorText(error) });
    const found = (data || {}) as {
      events?: Record<string, number>;
      nudges?: number;
      topics?: Array<{ topic: string; count: number }>;
      pages?: Array<{ page: string; count: number }>;
      runs?: number;
      charge_irr?: number;
    };
    const of = (type: string) => Number(found.events?.[type]) || 0;
    // The AI wallet counts in IRR; without a rate no amount is answered.
    const rate = currency ? await aiWalletRate(config, currency) : null;
    const charge = rate === null ? null : Math.round(((Number(found.charge_irr) || 0) / rate) * 1e6) / 1e6;
    res.json({
      counters: {
        shown: of('shown'),
        dismissed: of('dismissed'),
        cta_clicked: of('cta_clicked'),
        widget_opened: of('widget_opened'),
        conversation_started: of('conversation_started'),
      },
      nudgesGenerated: Number(found.nudges) || 0,
      topTopics: found.topics || [],
      topPages: found.pages || [],
      // costUsd and chargeIrr: a page opened before 2026-12-24's release formats them as numbers and
      // breaks without them. Always 0; to be removed with the next release after that one.
      aiUsage: { charge, currency, runs: Number(found.runs) || 0, costUsd: 0, chargeIrr: 0 },
    });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

const previewSignalsSchema = {
  path: '/',
  title: '',
} as const;

// POST /api/workspaces/:workspaceId/ai-nudge-settings/preview — deterministic gate only (no AI call, no cost, no impression).
workspaceSmartRulesRouter.post('/:workspaceId/ai-nudge-settings/preview', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    const effective = await resolveEffectiveAiNudgePolicy(config, workspaceId);
    if (!effective.available) {
      return res.json({ eligible: false, reasons: [effective.unavailableReason || 'unavailable'], effective });
    }
    const body = req.body || {};
    const path = String(body.path || previewSignalsSchema.path).slice(0, 500);
    const journey: AiJourneyContext = {
      current: { path, title: String(body.title || previewSignalsSchema.title).slice(0, 300), ts: Date.now() },
      recentPages: Array.isArray(body.recentPages) ? body.recentPages.slice(0, 12) : [],
      sessionPageCount: Number(body.sessionPageCount) || 1,
      returning: !!body.returning,
      previousNudge: body.previousNudge || null,
    };
    const ctx: SmartEvalContext = {
      masterEnabled: true,
      mode: 'preview',
      page: { url: path, path, hostname: '' },
      device: body.device === 'mobile' ? 'mobile' : 'desktop',
      locale: body.locale || 'en',
      visitor: { isReturning: journey.returning, sessionPageCount: journey.sessionPageCount },
      availability: { online: true },
      interaction: {},
      signals: {
        elapsedMs: Number(body.elapsedMs) || 0,
        scrollPercent: Number(body.scrollPercent) || 0,
        inactiveMs: 0,
        exitIntent: false,
      },
    };
    const result = evaluateAiProactiveEligibility(
      {
        mode: effective.mode,
        includePaths: effective.includePaths,
        excludePaths: effective.excludePaths,
        maxPerSession: effective.maxPerSession,
        cooldownSeconds: effective.cooldownSeconds,
        stopAfterDismiss: effective.stopAfterDismiss,
        stopAfterWidgetOpen: effective.stopAfterWidgetOpen,
        stopAfterConversation: effective.stopAfterConversation,
        mobileEnabled: effective.mobileEnabled,
      },
      ctx,
      journey,
      {},
      new Date(),
    );
    res.json({ ...result, effective });
  } catch (err) {
    res.status(500).json({ error: errorText(err) });
  }
});

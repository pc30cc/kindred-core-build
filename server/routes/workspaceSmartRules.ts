/**
 * Workspace Smart Engagement — server-side publish boundary.
 *
 * Publishing (draft -> live visitor payload) must happen here, not from the
 * browser: the server re-validates the full rule with the shared Zod schema,
 * rejects unsafe URLs / incomplete config / unknown schema versions, and is
 * the only writer of `published_version` and the `published_*` snapshot
 * columns that `loadPublicSmartRules` serves to visitors.
 */
import { Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { wholeNumberIn } from '../lib/pageParams.js';
import { isPlainObject } from '../lib/secretRedaction.js';
import {
  validateSmartRuleForPublish,
  SMART_LIMITS,
  SMART_SNAPSHOT_CONFIG_KEYS,
  SMART_STATUSES,
} from '../../src/lib/widget/smartRules.js';
import { resolveEffectiveAiNudgePolicy, getWidgetAiNudgeSettings } from '../services/widget/aiNudge/policy.js';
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

async function loadRule(sb: ServiceClient, workspaceId: string, ruleId: string): Promise<RuleRow | null> {
  if (!UUID_RE.test(ruleId)) return null;
  const { data, error } = await sb
    .from('widget_smart_rules')
    .select(SELECT)
    .eq('id', ruleId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw error;
  return (data as unknown as RuleRow | null) ?? null;
}

// POST /api/workspaces/:workspaceId/smart-rules/:ruleId/publish
workspaceSmartRulesRouter.post('/:workspaceId/smart-rules/:ruleId/publish', async (req, res) => {
  const { workspaceId, ruleId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);
    const rule = await loadRule(sb, workspaceId, ruleId);
    if (!rule) return res.status(404).json({ error: 'not_found' });

    const issues = validateSmartRuleForPublish({ ...rule, status: 'active' });
    if (issues.length) return res.status(400).json({ error: 'validation_failed', issues });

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
    // Up to 5000 events, page by page: the data layer caps a single read at
    // DATABASE_MAX_ROWS (1000).
    const { data, error } = await readRows<{ id: string; rule_id: string; event_type: string }>((from, to) => sb
      .from('widget_smart_events')
      .select('id, rule_id, event_type')
      .eq('workspace_id', workspaceId)
      .gte('created_at', since)
      .order('id', { ascending: true })
      .range(from, to), 5000);
    if (error) return res.status(500).json({ error: errorText(error) });
    const map: Record<string, { shown: number; opened: number; dismissed: number; cta: number; conversations: number }> = {};
    for (const row of (data || []) as Array<{ rule_id: string; event_type: string }>) {
      const entry = (map[row.rule_id] ||= { shown: 0, opened: 0, dismissed: 0, cta: 0, conversations: 0 });
      if (row.event_type === 'shown') entry.shown++;
      else if (row.event_type === 'opened' || row.event_type === 'widget_opened') entry.opened++;
      else if (row.event_type === 'dismissed') entry.dismissed++;
      else if (row.event_type === 'cta_clicked') entry.cta++;
      else if (row.event_type === 'conversation_started') entry.conversations++;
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
    const sb = getServiceClient(serverConfigOf(req));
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
  if (typeof out.max_per_session === 'number') out.max_per_session = wholeNumberIn(out.max_per_session, 0, 0, 10);
  if (typeof out.cooldown_seconds === 'number') out.cooldown_seconds = wholeNumberIn(out.cooldown_seconds, 0, 0, 3600);
  return out;
}

/** The nudge settings in their columns' types, after pickAiNudgeWritable brought them into range. */
const aiNudgePatchSchema = z.object({
  enabled: z.boolean(),
  mode: z.enum(['off', 'conservative', 'balanced', 'active']),
  include_paths: z.array(z.string()),
  exclude_paths: z.array(z.string()),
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
    const parsed = aiNudgePatchSchema.safeParse(pickAiNudgeWritable(req.body));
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

// GET /api/workspaces/:workspaceId/ai-nudge-settings/stats — 30-day lifecycle counters + AI usage/cost.
workspaceSmartRulesRouter.get('/:workspaceId/ai-nudge-settings/stats', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    const sb = getServiceClient(config);
    const since = new Date(Date.now() - 30 * 24 * 3600 * 1000).toISOString();
    const [{ data: events }, { data: nudges }, { data: runs }] = await Promise.all([
      // Up to the same bounds as before, page by page: the data layer caps a
      // single read at DATABASE_MAX_ROWS (1000).
      readRows<{ id: string; event_type: string }>((from, to) => sb.from('widget_smart_events').select('id, event_type, ai_nudge_id')
        .eq('workspace_id', workspaceId).eq('source', 'ai_proactive').gte('created_at', since)
        .order('id', { ascending: true }).range(from, to), 5000),
      readRows<{ id: string; topic?: string | null; page_path?: string | null }>((from, to) => sb.from('widget_ai_nudges').select('id, topic, page_path, status')
        .eq('workspace_id', workspaceId).gte('created_at', since)
        .order('id', { ascending: true }).range(from, to), 2000),
      readRows<{ id: string; provider_cost_usd?: unknown; customer_charge_irr?: unknown }>((from, to) => sb.from('ai_runs').select('id, customer_charge_irr, provider_cost_usd')
        .eq('workspace_id', workspaceId).eq('entry_point', 'proactive_nudge').gte('created_at', since)
        .order('id', { ascending: true }).range(from, to), 5000),
    ]);
    const counters = { shown: 0, dismissed: 0, cta_clicked: 0, widget_opened: 0, conversation_started: 0 };
    for (const row of (events || []) as Array<{ event_type: string }>) {
      if (row.event_type in counters) (counters as Record<string, number>)[row.event_type]++;
    }
    const topicCounts: Record<string, number> = {};
    const pageCounts: Record<string, number> = {};
    for (const n of (nudges || []) as Array<{ topic?: string | null; page_path?: string | null }>) {
      if (n.topic) topicCounts[n.topic] = (topicCounts[n.topic] || 0) + 1;
      if (n.page_path) pageCounts[n.page_path] = (pageCounts[n.page_path] || 0) + 1;
    }
    let costUsd = 0;
    let chargeIrr = 0;
    for (const r of (runs || []) as Array<{ provider_cost_usd?: unknown; customer_charge_irr?: unknown }>) {
      costUsd += Number(r.provider_cost_usd) || 0;
      chargeIrr += Number(r.customer_charge_irr) || 0;
    }
    res.json({
      counters,
      nudgesGenerated: (nudges || []).length,
      topTopics: Object.entries(topicCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([topic, count]) => ({ topic, count })),
      topPages: Object.entries(pageCounts).sort((a, b) => b[1] - a[1]).slice(0, 10).map(([page, count]) => ({ page, count })),
      aiUsage: { costUsd, chargeIrr, runs: (runs || []).length },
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

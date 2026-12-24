/**
 * Phase 7.5 — Enforcement engine.
 *
 * Reads enforcement_rules and converts them into reversible auto-action
 * activations. Reuses the existing auto_action_events store so that the
 * autoActionsCache (hot-path) and effective_policy resolver pick up
 * everything automatically — no second runtime path.
 *
 * Hard rules:
 *   • Read-only of rules / breaches / health. Writes only to
 *     auto_action_events + enforcement_actions audit.
 *   • Honors global kill switch (app_runtime_config.enforcement_kill_switch).
 *   • Honors dry-run mode (app_runtime_config.enforcement_dry_run) — logs
 *     the would-be action without inserting into auto_action_events.
 *   • A target one workspace missed is answered for that workspace only: the
 *     cooldown, the cap, what is already active and an admin's override are
 *     each its own. Everything else is for the whole platform.
 *   • Honors per-rule cooldown_seconds and the max_concurrent cap: at most so
 *     many actions at once on the platform, or on one workspace, those of the
 *     platform included.
 *   • Idempotent: never starts a duplicate action while another of the same
 *     type is already active there.
 *   • Honors an admin's override: an action they ended is not started again
 *     for the breach or the alerts that were there when they did.
 *   • Fail-open: never throws.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { emitLog } from './metrics.js';
import { forceRefreshAutoActionsCache, workspaceOfScope } from './autoActionsCache.js';
import { MAX_BUCKET_AGE_MS } from './sloEvaluator.js';
import {
  resolveEnforcementConflicts,
  type RawEnforcementCandidate,
  type NormalizedEnforcementCandidate,
} from './enforcementConflictResolver.js';

type TriggerType = 'slo_breach' | 'health_score' | 'alert_rate';

export type EnforcementActionType =
  | 'disable_typing_temporarily'
  | 'force_polling_mode'
  | 'increase_reconnect_backoff'
  | 'mark_system_degraded'
  | 'throttle_new_conversations'
  | 'slow_mode_messages'
  | 'operator_load_shedding'
  | 'priority_only_mode';

interface EnforcementRule {
  id: string;
  slug: string;
  trigger_type: TriggerType;
  condition_json: Record<string, unknown>;
  actions_json: EnforcementActionType[];
  cooldown_seconds: number;
  ttl_seconds: number;
  enabled: boolean;
  priority: number;
}

export interface EnforcementCycleResult {
  evaluated: number;
  triggered: number;
  skipped_cooldown: number;
  skipped_kill_switch: boolean;
  skipped_max_concurrent: boolean;
  dry_run: boolean;
  normalized: boolean;
  ran_at: string;
}

export async function runEnforcementCycle(
  config: ServerConfig,
): Promise<EnforcementCycleResult> {
  const out: EnforcementCycleResult = {
    evaluated: 0,
    triggered: 0,
    skipped_cooldown: 0,
    skipped_kill_switch: false,
    skipped_max_concurrent: false,
    dry_run: false,
    normalized: false,
    ran_at: new Date().toISOString(),
  };

  try {
    const sb = getServiceClient(config);

    const { kill, dryRun, maxConcurrent } = await loadRuntimeFlags(config);
    out.dry_run = dryRun;
    if (kill) {
      out.skipped_kill_switch = true;
      emitLog(config, 'info', 'enforcement_kill_switch_active', {});
      return out;
    }

    // Concurrent active enforcement actions cap. What is active for the
    // platform is active in every workspace too.
    const activeCount = await countActive(config);
    const platformActive = activeCount.get(PLATFORM) ?? 0;
    if (platformActive >= maxConcurrent) {
      out.skipped_max_concurrent = true;
      emitLog(config, 'warn', 'enforcement_max_concurrent_reached', {
        active: platformActive,
        max: maxConcurrent,
      });
      return out;
    }

    const { data: rules, error } = await sb
      .from('enforcement_rules')
      .select('*')
      .eq('enabled', true);
    if (error) {
      emitLog(config, 'warn', 'enforcement_rules_load_failed', { error: error.message });
      return out;
    }

    // Phase 7.6 — two-pass evaluation:
    //   1. Collect every (rule, action_type) candidate that matches AND
    //      is past cooldown.
    //   2. Run the conflict resolver to deduplicate and normalize.
    //   3. Apply only the normalized candidates.
    //
    // Sorting rules by priority DESC (then slug) here makes the cooldown
    // pass deterministic and gives the resolver a stable input order.
    const ruleList = ((rules || []) as EnforcementRule[]).sort((a, b) => {
      const pa = Number(a.priority ?? 100);
      const pb = Number(b.priority ?? 100);
      if (pa !== pb) return pb - pa;
      return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
    });

    const ruleById = new Map<string, EnforcementRule>();
    // The platform's candidates and those of each workspace are resolved apart.
    const candidatesByScope = new Map<string, RawEnforcementCandidate[]>([[PLATFORM, []]]);

    for (const rule of ruleList) {
      try {
        out.evaluated += 1;
        const matches = await evaluateRule(config, rule);
        if (matches.length === 0) continue;

        ruleById.set(rule.id, rule);
        const cooling = await loadCoolingScopes(config, rule);
        const overridden = await loadOverrides(config, rule);
        for (const matched of matches) {
          const scope = scopeOf(matched);
          if (cooling.has(scope)) {
            out.skipped_cooldown += 1;
            continue;
          }
          for (const at of rule.actions_json || []) {
            if ((overridden.get(`${at}|${scope}`) ?? 0) >= matched.began_at) continue;
            if (!candidatesByScope.has(scope)) candidatesByScope.set(scope, []);
            candidatesByScope.get(scope)!.push({
              rule_id: rule.id,
              rule_slug: rule.slug,
              rule_priority: Number(rule.priority ?? 100),
              action_type: at,
              scope_type: matched.scope_type,
              scope_key: matched.scope_key,
              trigger_payload: matched.trigger_payload,
            });
          }
        }
      } catch (err) {
        emitLog(config, 'warn', 'enforcement_rule_threw', {
          slug: rule.slug,
          error: (err as Error)?.message || 'unknown',
        });
      }
    }

    for (const [scope, candidates] of candidatesByScope) {
      if (candidates.length === 0) continue;
      const resolution = resolveEnforcementConflicts(candidates);

      // Audit any normalization that actually changed the set.
      if (resolution.changed) {
        out.normalized = true;
        try {
          await sb.from('enforcement_normalizations').insert({
            cycle_ran_at: out.ran_at,
            raw_actions: resolution.raw.map((c) => ({
              rule_slug: c.rule_slug,
              rule_priority: c.rule_priority,
              action_type: c.action_type,
            })),
            normalized_actions: resolution.normalized.map((n) => ({
              rule_slug: n.rule_slug,
              rule_priority: n.rule_priority,
              action_type: n.action_type,
              merged_with: n.merged_with,
              suppressed: n.suppressed,
              annotations: n.annotations,
            })),
            reasons: resolution.reasons,
            context: { cycle: 'enforcement', ...(scope === PLATFORM ? {} : { workspace_id: scope }) },
          });
        } catch (err) {
          emitLog(config, 'warn', 'enforcement_normalization_audit_failed', {
            error: (err as Error)?.message,
          });
        }
      }

      // Apply normalized candidates honoring the live max_concurrent cap. The
      // platform's come first, so a workspace counts those of this cycle too.
      for (const cand of resolution.normalized) {
        const active = (activeCount.get(PLATFORM) ?? 0) + (scope === PLATFORM ? 0 : activeCount.get(scope) ?? 0);
        if (active >= maxConcurrent) {
          out.skipped_max_concurrent = true;
          break;
        }
        const rule = ruleById.get(cand.rule_id);
        if (!rule) continue;
        const ok = await applyCandidate(config, rule, cand, dryRun);
        if (ok) {
          out.triggered += 1;
          if (!dryRun) activeCount.set(scope, (activeCount.get(scope) ?? 0) + 1);
        }
      }
    }
  } catch (err) {
    emitLog(config, 'warn', 'enforcement_cycle_threw', { error: (err as Error)?.message || 'unknown' });
  }

  if (out.triggered > 0) {
    emitLog(config, 'info', 'enforcement_cycle', out as unknown as Record<string, unknown>);
    void forceRefreshAutoActionsCache(config);
  }
  return out;
}

interface RuntimeFlags {
  kill: boolean;
  dryRun: boolean;
  maxConcurrent: number;
}

async function loadRuntimeFlags(config: ServerConfig): Promise<RuntimeFlags> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('app_runtime_config')
    .select('key, value')
    .in('key', ['enforcement_kill_switch', 'enforcement_dry_run', 'enforcement_max_concurrent']);
  // Unread switches are not "off": without them no action is taken this cycle.
  if (error) throw new Error(`enforcement switches could not be read: ${error.message}`);
  let kill = false;
  let dryRun = false;
  let maxConcurrent = 5;
  for (const row of (data || []) as { key: string; value: { enabled?: unknown; value?: unknown } | null }[]) {
    if (row.key === 'enforcement_kill_switch') kill = !!row.value?.enabled;
    else if (row.key === 'enforcement_dry_run') dryRun = !!row.value?.enabled;
    else if (row.key === 'enforcement_max_concurrent') {
      const v = Number(row.value?.value);
      if (Number.isFinite(v) && v >= 1 && v <= 50) maxConcurrent = v;
    }
  }
  return { kill, dryRun, maxConcurrent };
}

interface RuleMatch {
  scope_type: string;
  scope_key: string;
  trigger_payload: Record<string, unknown>;
}

/** Whom a match, an action or an audit row is for: one workspace's id, or the whole platform. */
const PLATFORM = '';
const scopeOf = (row: { scope_type?: unknown; scope_key?: unknown } | null | undefined): string => workspaceOfScope(row) ?? PLATFORM;

/** How many actions are active for the platform and for each workspace. */
async function countActive(config: ServerConfig): Promise<Map<string, number>> {
  const { data, error } = await getServiceClient(config)
    .from('auto_action_events')
    .select('id, details')
    .eq('state', 'active')
    .gt('expires_at', new Date().toISOString())
    .limit(1000);
  if (error) throw new Error(error.message);
  const active = new Map<string, number>();
  for (const row of data || []) active.set(scopeOf(row.details), (active.get(scopeOf(row.details)) ?? 0) + 1);
  return active;
}

/** The scopes this rule acted on within its cooldown. */
async function loadCoolingScopes(config: ServerConfig, rule: EnforcementRule): Promise<Set<string>> {
  const { data, error } = await getServiceClient(config)
    .from('enforcement_actions')
    .select('scope_type, scope_key')
    .eq('rule_id', rule.id)
    .gt('created_at', new Date(Date.now() - rule.cooldown_seconds * 1000).toISOString())
    .limit(1000);
  if (error) throw new Error(error.message);
  return new Set((data || []).map(scopeOf));
}

/** When an admin last ended each action of the rule (ms), by action type and scope. */
async function loadOverrides(config: ServerConfig, rule: EnforcementRule): Promise<Map<string, number>> {
  const { data, error } = await getServiceClient(config)
    .from('auto_action_events')
    .select('action_type, ended_at, details')
    .eq('trigger_rule_slug', rule.slug)
    .eq('state', 'overridden')
    .order('ended_at', { ascending: false })
    .limit(500);
  if (error) throw new Error(error.message);
  const latest = new Map<string, number>();
  for (const row of data || []) {
    const key = `${row.action_type}|${scopeOf(row.details)}`;
    if (!latest.has(key)) latest.set(key, Date.parse(row.ended_at));
  }
  return latest;
}

/** What the rule answers now: one match per scope whose target is missed, or one for the platform. */
async function evaluateRule(
  config: ServerConfig,
  rule: EnforcementRule,
): Promise<(RuleMatch & { began_at: number })[]> {
  const sb = getServiceClient(config);

  if (rule.trigger_type === 'slo_breach') {
    const sloSlug = String(rule.condition_json?.slo_slug || '');
    const minBreaches = Math.max(1, Number(rule.condition_json?.min_consecutive_breaches || 1));
    if (!sloSlug) return [];
    // A breach is measured every hour: one that has not been is not known to
    // last, and is no reason to act.
    const { data } = await sb
      .from('slo_breach_events')
      .select('id, slo_slug, scope_type, scope_key, consecutive_breaches, first_breach_at')
      .eq('slo_slug', sloSlug)
      .eq('state', 'open')
      .gte('consecutive_breaches', minBreaches)
      .gte('last_breach_at', new Date(Date.now() - MAX_BUCKET_AGE_MS).toISOString())
      .order('last_breach_at', { ascending: false })
      .limit(1000);
    return (data || []).map((breach) => ({
      scope_type: breach.scope_type,
      scope_key: breach.scope_key,
      trigger_payload: {
        slo_slug: breach.slo_slug,
        breach_event_id: breach.id,
        consecutive_breaches: breach.consecutive_breaches,
      },
      began_at: Date.parse(breach.first_breach_at),
    }));
  }

  if (rule.trigger_type === 'health_score') {
    // The workspace_health_snapshots family was dropped from the database, so
    // there is no snapshot to compare a threshold against. Never firing is
    // the safe direction for an ENFORCEMENT rule: an auto-action that
    // suspends or throttles a workspace must not be triggered off an absent
    // signal that reads as "score 0". A rule left configured for this trigger
    // is inert until the source comes back.
    return [];
  }

  if (rule.trigger_type === 'alert_rate') {
    const minCritical = Math.max(1, Number(rule.condition_json?.min_critical_in_window || 5));
    const windowSec = Math.max(60, Number(rule.condition_json?.window_seconds || 600));
    const since = new Date(Date.now() - windowSec * 1000).toISOString();
    const { data: newest, count } = await sb
      .from('alert_events')
      .select('fired_at', { count: 'exact' })
      .gte('fired_at', since)
      .eq('severity', 'critical')
      .order('fired_at', { ascending: false })
      .limit(minCritical);
    const oldestNeeded = (newest || [])[minCritical - 1];
    if (!oldestNeeded) return [];
    return [{
      scope_type: 'platform',
      scope_key: 'platform',
      trigger_payload: { critical_count: count, window_seconds: windowSec },
      began_at: Date.parse(oldestNeeded.fired_at),
    }];
  }

  return [];
}

/**
 * Apply ONE normalized candidate (single action_type owned by a rule).
 *   • locate the matching auto_action_definition (by action_type, builtin)
 *   • if dry-run, just record an enforcement_actions audit row
 *   • else insert a new auto_action_events row (state=active, expires_at=now+ttl)
 *     and a linked enforcement_actions audit row
 *
 * Skips silently if an active event of the same action_type already exists
 * for the platform or for the same workspace — we never stack effects of the
 * same kind.
 */
async function applyCandidate(
  config: ServerConfig,
  rule: EnforcementRule,
  cand: NormalizedEnforcementCandidate,
  dryRun: boolean,
): Promise<boolean> {
  const sb = getServiceClient(config);
  const actionType = cand.action_type;
  const match: RuleMatch = {
    scope_type: cand.scope_type,
    scope_key: cand.scope_key,
    trigger_payload: cand.trigger_payload,
  };
  try {
      // Lookup definition (prefer enabled built-in for that action type).
      const { data: defs } = await sb
        .from('auto_action_definitions')
        .select('id, slug, max_duration_seconds')
        .eq('action_type', actionType)
        .order('is_builtin', { ascending: false })
        .limit(1);
      const def = (defs || [])[0];
      if (!def) {
        emitLog(config, 'warn', 'enforcement_no_definition', {
          rule: rule.slug,
          action_type: actionType,
        });
        return false;
      }

      // Skip if a same-type action is already active there.
      const { data: sameType } = await sb
        .from('auto_action_events')
        .select('id, details')
        .eq('action_type', actionType)
        .eq('state', 'active')
        .gt('expires_at', new Date().toISOString())
        .limit(1000);
      if ((sameType || []).some((a) => [PLATFORM, scopeOf(match)].includes(scopeOf(a.details)))) {
        // Still record the audit so operators can see the rule "tried".
        await sb.from('enforcement_actions').insert({
          rule_id: rule.id,
          rule_slug: rule.slug,
          trigger_type: rule.trigger_type,
          trigger_payload: { ...match.trigger_payload, skipped: 'already_active' },
          scope_type: match.scope_type,
          scope_key: match.scope_key,
          dry_run: dryRun,
        });
        return false;
      }

      if (dryRun) {
        await sb.from('enforcement_actions').insert({
          rule_id: rule.id,
          rule_slug: rule.slug,
          trigger_type: rule.trigger_type,
          trigger_payload: {
            ...match.trigger_payload,
            dry_run: true,
            action_type: actionType,
            merged_with: cand.merged_with,
            suppressed: cand.suppressed,
            annotations: cand.annotations,
          },
          scope_type: match.scope_type,
          scope_key: match.scope_key,
          dry_run: true,
        });
        emitLog(config, 'info', 'enforcement_dry_run', {
          rule: rule.slug,
          action_type: actionType,
        });
        return true;
      }

      // TTL — clamped to the definition's max_duration_seconds.
      const ttlSec = Math.min(
        rule.ttl_seconds,
        def.max_duration_seconds || rule.ttl_seconds,
      );
      const now = new Date();
      const expiresAt = new Date(now.getTime() + ttlSec * 1000);

      const { data: inserted, error: insertErr } = await sb
        .from('auto_action_events')
        .insert({
          definition_id: def.id,
          action_slug: def.slug,
          action_type: actionType,
          trigger_rule_slug: rule.slug,
          trigger_severity: 'critical',
          state: 'active',
          started_at: now.toISOString(),
          expires_at: expiresAt.toISOString(),
          details: {
            source: 'enforcement_engine',
            rule_slug: rule.slug,
            trigger_type: rule.trigger_type,
            scope_type: match.scope_type,
            scope_key: match.scope_key,
            trigger_payload: match.trigger_payload,
            rule_priority: cand.rule_priority,
            merged_with: cand.merged_with,
            suppressed: cand.suppressed,
            annotations: cand.annotations,
          },
        })
        .select('id')
        .maybeSingle();

      if (insertErr || !inserted) {
        emitLog(config, 'warn', 'enforcement_action_insert_failed', {
          rule: rule.slug,
          action_type: actionType,
          error: insertErr?.message,
        });
        return false;
      }

      await sb.from('enforcement_actions').insert({
        rule_id: rule.id,
        rule_slug: rule.slug,
        trigger_type: rule.trigger_type,
        trigger_payload: {
          ...match.trigger_payload,
          action_type: actionType,
          ttl_seconds: ttlSec,
          rule_priority: cand.rule_priority,
          merged_with: cand.merged_with,
          suppressed: cand.suppressed,
          annotations: cand.annotations,
        },
        auto_action_event_id: inserted.id,
        scope_type: match.scope_type,
        scope_key: match.scope_key,
        dry_run: false,
      });

      emitLog(config, 'info', 'enforcement_action_applied', {
        rule: rule.slug,
        action_type: actionType,
        scope_type: match.scope_type,
        scope_key: match.scope_key,
        ttl_seconds: ttlSec,
        rule_priority: cand.rule_priority,
      });
      return true;
  } catch (err) {
    emitLog(config, 'warn', 'enforcement_action_threw', {
      rule: rule.slug,
      action_type: actionType,
      error: (err as Error)?.message,
    });
    return false;
  }
}

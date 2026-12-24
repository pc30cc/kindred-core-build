/**
 * Plan limits for a service that enforces them itself (SEO, Web/Bot
 * Analytics, Brand Radar, AI Agent data sources, AI KB Builder).
 *
 * A limit the capability registry defines resolves exactly as
 * GET /api/plans/workspace/:id/effective shows it —
 * `override ?? plan (legacy aliases included) ?? registry default`
 * (effectiveEntitlements.ts) — so a service never enforces a number the
 * workspace is not shown. These services used to fill a key missing from the
 * plan JSON from their own per-plan-slug tables instead, so a Pro plan without
 * the key was shown the registry default and enforced another number.
 *
 * Keys the registry does not define (crawler tuning knobs, legacy AI KB
 * Builder keys) are not plan capabilities and are shown nowhere; they keep a
 * per-plan fallback of their own through {@link unregisteredLimits}.
 *
 * -1 is unlimited for every limit (docs/USAGE_LIMIT_OVERRIDE_MODEL.md). A
 * service gets it as the most the platform does ({@link UNLIMITED_IS}), a
 * number it can compare with and store, and the key in `unlimited`, so the
 * panel can say so. 0 stays "not on this plan".
 */
import type { ServerConfig } from '../../config.js';
import { getWorkspacePlanInfo, type WorkspacePlanInfo } from '../../middleware/featureGating.js';
import { resolveEffectiveLimit } from './effectiveEntitlements.js';
import { isUnlimited, limitOrCeiling, planFallbackSlug } from '../../../shared/planLimits.js';

export type PlanLimitSource = Pick<WorkspacePlanInfo, 'plan' | 'limits' | 'planLimits' | 'limitOverrides'>;

/**
 * The plan in force (planSelection.ts), or null when it cannot be read — for
 * instance on a self-host install without billing plans. A null plan
 * resolves every registry limit to its registry default, as a plan that sets
 * nothing would.
 */
export async function readServicePlanInfo(config: ServerConfig, workspaceId: string): Promise<WorkspacePlanInfo | null> {
  try {
    return await getWorkspacePlanInfo(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId);
  } catch {
    return null;
  }
}

/** The plan's slug ('free' when unreadable) and name, as the services report them. */
export function servicePlanIdentity(info: PlanLimitSource | null | undefined): { planSlug: string; planName: string | null } {
  return { planSlug: info?.plan?.slug || 'free', planName: info?.plan?.name || null };
}

/** A count nothing in the work itself bounds: the largest number a column holds. */
const ANY_COUNT = 2_147_483_647;

/**
 * What an unlimited limit is served as. The wait keys (`*_frequency_hours`)
 * are not here: a wait of -1 is no wait, and every reader of one takes 0 or
 * less so (seo/cooldown.ts, `seo_run_start`); the one that is an interval,
 * not a wait, is daily.
 */
export const UNLIMITED_IS: Readonly<Record<string, number>> = {
  seo_max_pages_per_crawl: 10_000,
  seo_max_depth: 20,
  seo_workspace_concurrent_jobs: 100,
  seo_site_concurrent_jobs: 100,
  seo_backlinks_max_per_scan: 1_000, // a vendor answer's most
  seo_backlinks_workspace_concurrent_scans: 100,
  seo_keywords_max_per_lookup: 1_000, // a request's most
  seo_keywords_workspace_concurrent_runs: 100,
  seo_rank_tracking_max_keywords: ANY_COUNT,
  seo_rank_tracking_check_frequency_hours: 24,
  seo_performance_max_pages_per_audit: 500, // each page is a vendor's measurement
  seo_gsc_max_properties: ANY_COUNT,
  seo_explorer_max_backlinks_per_scan: 1_000,
  seo_explorer_max_keywords_per_scan: 1_000,
  seo_explorer_workspace_concurrent_scans: 100,
  web_analytics_max_funnels: ANY_COUNT,
  bot_analytics_max_log_lines: 1_000_000, // a file is at most 15 MB
  brand_radar_max_topics: ANY_COUNT,
  brand_radar_max_competitors: ANY_COUNT,
  ai_agent_web_source_max_pages: 5_000, // a source's own most
  ai_agent_web_source_max_depth: 5,
  ai_agent_web_source_jobs_per_month: ANY_COUNT,
  ai_kb_file_count: ANY_COUNT,
  ai_kb_file_size_mb: 50, // the platform's own most
  ai_kb_max_pages: 5_000,
  ai_kb_max_depth: 10,
  ai_kb_jobs_per_month: ANY_COUNT,
  ai_kb_max_articles: 5_000,
  ai_kb_max_chars: 5_000_000,
  ai_kb_monthly_credits: ANY_COUNT,
};

export interface ServiceLimits<K extends string> {
  limits: Record<K, number>;
  /** The keys the plan does not limit. */
  unlimited: string[];
}

/**
 * Registry limits by key, each `override ?? plan ?? registry default`, and
 * which of them are unlimited. A key without a numeric registry default
 * resolves to 0 (fail-closed); the services' key lists are pinned against the
 * registry by tests.
 */
export function registryLimits<K extends string>(info: PlanLimitSource | null | undefined, keys: readonly K[]): ServiceLimits<K> {
  const limits = {} as Record<K, number>;
  const unlimited: string[] = [];
  for (const key of keys) {
    const value = resolveEffectiveLimit(info, key) ?? 0;
    if (isUnlimited(value)) unlimited.push(key);
    limits[key] = limitOrCeiling(value, UNLIMITED_IS[key] ?? value);
  }
  return { limits, unlimited };
}

function finiteNumber(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/**
 * Limits the registry does not define: the plan's value (workspace override
 * applied; unlimited as {@link UNLIMITED_IS}, where the key has one) or the
 * service's own fallback for the plan's slug (Free's for an unknown slug or
 * an unreadable plan). The table is read under
 * planFallbackSlug: lower-cased, and a Human + AI plan (startup-ai, pro-ai,
 * business-ai) under its base plan's slug.
 */
export function unregisteredLimits<K extends string>(
  info: PlanLimitSource | null | undefined,
  fallbacks: Readonly<Record<string, Readonly<Record<K, number>>>> & { free: Readonly<Record<K, number>> },
): Record<K, number> {
  const fallback = fallbacks[planFallbackSlug(servicePlanIdentity(info).planSlug)] || fallbacks.free;
  const values: Record<string, unknown> = info?.limits || {};
  const out = {} as Record<K, number>;
  for (const key of Object.keys(fallback) as K[]) {
    out[key] = limitOrCeiling(finiteNumber(values[key]) ?? fallback[key], UNLIMITED_IS[key] ?? fallback[key]);
  }
  return out;
}

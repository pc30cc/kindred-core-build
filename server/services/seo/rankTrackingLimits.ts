/**
 * SEO Rank Tracking — plan-limit resolver.
 *
 * Every limit here is a registry capability and resolves exactly as
 * GET /api/plans/workspace/:id/effective shows it: workspace override ??
 * plan ?? registry default (billing/servicePlanLimits.ts). A platform admin
 * changes them per plan in the existing plan editor.
 *
 * Two limits here, neither shaped like a "per-request" cap:
 * `seo_rank_tracking_max_keywords` bounds the size of a site's persistent
 * watchlist (enforced when a keyword is added, in
 * server/services/seo/rankTrackingService.ts), and
 * `seo_rank_tracking_check_frequency_hours` is read by rankTrackingTicker.ts
 * to decide how often each tracked keyword is re-checked. Opt-in per plan
 * (registry default 0 keywords) because every check costs the platform real
 * money.
 */
import type { ServerConfig } from '../../config.js';
import { checkModuleAccess } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { readServicePlanInfo, registryLimits, servicePlanIdentity, UNLIMITED_IS } from '../billing/servicePlanLimits.js';
import { getServiceClient } from '../../supabase.js';

export interface SeoRankTrackingLimits {
  seo_rank_tracking_max_keywords: number;
  seo_rank_tracking_check_frequency_hours: number;
}

/** Registry limits: override ?? plan ?? registry default. */
export const SEO_RANK_TRACKING_PLAN_KEYS = [
  'seo_rank_tracking_max_keywords',
  'seo_rank_tracking_check_frequency_hours',
] as const satisfies readonly (keyof SeoRankTrackingLimits)[];

export interface ResolvedSeoRankTrackingLimits {
  limits: SeoRankTrackingLimits;
  unlimited: string[];
  planSlug: string | null;
  planName: string | null;
}

export async function resolveRankTrackingLimits(config: ServerConfig, workspaceId: string): Promise<ResolvedSeoRankTrackingLimits> {
  const info = await readServicePlanInfo(config, workspaceId);
  const { limits, unlimited } = registryLimits(info, SEO_RANK_TRACKING_PLAN_KEYS);
  // An interval, not a wait: 0 is as often as the platform re-checks, like -1.
  limits.seo_rank_tracking_check_frequency_hours ||= UNLIMITED_IS.seo_rank_tracking_check_frequency_hours;
  return { ...servicePlanIdentity(info), limits, unlimited };
}

export type RankTrackingRefusal = 'module_not_available' | 'max_keywords_reached';

/**
 * Why the plan in force does not cover checking this keyword, or null when it
 * does. A keyword stays on the list when the plan ends or gets smaller: it is
 * not checked while the plan has no rank tracking, and of a list longer than
 * the plan's number the oldest are checked. A plan that cannot be read is an
 * error, not a yes: every check is a paid vendor call.
 */
export async function rankTrackingRefusal(
  config: ServerConfig,
  row: { workspace_id: string; website_id: string; created_at: string },
  limits: SeoRankTrackingLimits,
): Promise<RankTrackingRefusal | null> {
  for (const module of ['seo', 'seo_rank_tracking']) {
    const access = await checkModuleAccess(config.supabaseUrl, config.supabaseServiceRoleKey, row.workspace_id, module, {
      selfHostBillingUnlimited: config.selfHostBillingUnlimited === true,
    });
    if (access.allowed) continue;
    if (isUnreadableEntitlementReason(access.reason)) throw new Error('rank_tracking_plan_unreadable');
    return 'module_not_available';
  }
  const max = limits.seo_rank_tracking_max_keywords;
  if (max === 0) return 'module_not_available';
  if (max < 0) return null;
  const { count, error } = await getServiceClient(config)
    .from('seo_tracked_keywords')
    .select('id', { count: 'exact', head: true })
    .eq('website_id', row.website_id)
    .eq('is_active', true)
    .lt('created_at', row.created_at);
  if (error) throw new Error(`rank_tracking_count_failed: ${error.message}`);
  return (count || 0) >= max ? 'max_keywords_reached' : null;
}

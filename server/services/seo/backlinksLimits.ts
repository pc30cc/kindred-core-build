/**
 * SEO Backlinks — plan-limit resolver.
 *
 * Every limit here is a registry capability and resolves exactly as
 * GET /api/plans/workspace/:id/effective shows it: workspace override ??
 * plan ?? registry default (billing/servicePlanLimits.ts). A platform admin
 * changes them per plan in the existing plan editor.
 *
 * Unlike the SEO crawl module (always on, defaultValue: true in the
 * registry), backlink scans call a paid external vendor per request, so the
 * registry default is 0 backlinks per scan (the module is opt-in per plan).
 *
 * The UI NEVER hardcodes a limit number; every limit shown to the user comes
 * from the API response, which comes from here.
 */
import type { ServerConfig } from '../../config.js';
import { readServicePlanInfo, registryLimits, servicePlanIdentity } from '../billing/servicePlanLimits.js';

export interface SeoBacklinksLimits {
  seo_backlinks_max_per_scan: number;
  seo_backlinks_workspace_concurrent_scans: number;
  seo_backlinks_scan_frequency_hours: number;
}

/** Registry limits: override ?? plan ?? registry default. */
export const SEO_BACKLINKS_PLAN_KEYS = [
  'seo_backlinks_max_per_scan',
  'seo_backlinks_workspace_concurrent_scans',
  'seo_backlinks_scan_frequency_hours',
] as const satisfies readonly (keyof SeoBacklinksLimits)[];

export interface ResolvedSeoBacklinksLimits {
  limits: SeoBacklinksLimits;
  unlimited: string[];
  planSlug: string | null;
  planName: string | null;
}

export async function resolveBacklinksLimits(config: ServerConfig, workspaceId: string): Promise<ResolvedSeoBacklinksLimits> {
  const info = await readServicePlanInfo(config, workspaceId);
  return { ...servicePlanIdentity(info), ...registryLimits(info, SEO_BACKLINKS_PLAN_KEYS) };
}

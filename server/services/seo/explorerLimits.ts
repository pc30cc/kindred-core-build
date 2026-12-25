/**
 * SEO Site Explorer — plan-limit resolver.
 *
 * Every limit here is a registry capability and resolves exactly as
 * GET /api/plans/workspace/:id/effective shows it: workspace override ??
 * plan ?? registry default (billing/servicePlanLimits.ts). A platform admin
 * changes them per plan in the existing plan editor.
 *
 * The per-scan registry defaults are 0 (opt-in per plan) since every lookup
 * costs the platform a real DataForSEO API call against a domain the
 * workspace doesn't necessarily own.
 *
 * The UI NEVER hardcodes a limit number; every limit shown to the user comes
 * from the API response, which comes from here.
 */
import type { ServerConfig } from '../../config.js';
import { readServicePlanInfo, registryLimits, servicePlanIdentity } from '../billing/servicePlanLimits.js';

export interface SeoExplorerLimits {
  seo_explorer_max_backlinks_per_scan: number;
  seo_explorer_max_keywords_per_scan: number;
  seo_explorer_workspace_concurrent_scans: number;
  seo_explorer_scan_frequency_hours: number;
}

/** Registry limits: override ?? plan ?? registry default. */
export const SEO_EXPLORER_PLAN_KEYS = [
  'seo_explorer_max_backlinks_per_scan',
  'seo_explorer_max_keywords_per_scan',
  'seo_explorer_workspace_concurrent_scans',
  'seo_explorer_scan_frequency_hours',
] as const satisfies readonly (keyof SeoExplorerLimits)[];

export interface ResolvedSeoExplorerLimits {
  limits: SeoExplorerLimits;
  unlimited: string[];
  planSlug: string | null;
  planName: string | null;
}

export async function resolveExplorerLimits(config: ServerConfig, workspaceId: string): Promise<ResolvedSeoExplorerLimits> {
  const info = await readServicePlanInfo(config, workspaceId);
  return { ...servicePlanIdentity(info), ...registryLimits(info, SEO_EXPLORER_PLAN_KEYS) };
}

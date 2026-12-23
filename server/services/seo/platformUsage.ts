/**
 * SEO — how many workspaces used each module and what its runs brought, for
 * the Super Admin's provider pages. Added up in the database (migration 390):
 * a read of the rows returns DATABASE_MAX_ROWS of them at most, so counting
 * them here would stop growing there. Cross-workspace: admin routes only.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export type SeoUsageModule = 'backlinks' | 'keywords' | 'performance' | 'rank_tracking' | 'explorer';

export async function getSeoPlatformUsage(config: ServerConfig, module: SeoUsageModule): Promise<{ workspaces: number; results: number }> {
  const { data, error } = await getServiceClient(config).rpc('seo_platform_usage');
  if (error) throw new Error(`seo_platform_usage_failed: ${error.message}`);
  const row = ((data || []) as Array<{ module: string; workspaces: number; results: number | string | null }>).find((r) => r.module === module);
  return { workspaces: row?.workspaces ?? 0, results: Number(row?.results ?? 0) };
}

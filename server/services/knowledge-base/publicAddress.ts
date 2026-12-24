/**
 * The public address of a help article, in one place.
 *
 * The help center answers by host (routes/kb.ts): a page opens only where the
 * request's host belongs to the article's workspace (workspace_domains). So
 * an article has an address where the deployment's help center (Super Admin →
 * Domains: the help center's address, else the app's) belongs to that
 * workspace, and none anywhere else: there the same path is another
 * workspace's help center, or no page at all.
 *
 * What is stored with an indexed article is the path only (helpArticlePath);
 * the origin is added when it is read, so a new domain needs no new index.
 */
import type { ServerConfig } from '../../config.js';
import { MemoCache } from '../../lib/memoCache.js';
import { canonicalWorkspaceId } from '../../lib/workspaceId.js';
import { checkModuleAccess } from '../../middleware/featureGating.js';
import { getServiceClient } from '../../supabase.js';
import { toStrictOrigin } from '../../utils/domain.js';
import { resolveWorkspaceIdFromOrigin } from '../widget/public.js';

/** The path of a published article's page; null without a slug or a language, which name no page. */
export function helpArticlePath(article: { slug?: string | null; locale?: string | null }): string | null {
  const locale = String(article.locale || '').toLowerCase().split(/[-_]/)[0];
  return article.slug && locale ? `/help/${locale}/a/${article.slug}` : null;
}

/** The page's full address, as a link people can open. */
export function helpArticleAddress(origin: string | null, article: { slug?: string | null; locale?: string | null }): string | null {
  const path = origin ? helpArticlePath(article) : null;
  return path && `${origin}${path.split('/').map(encodeURIComponent).join('/')}`;
}

const origins = new MemoCache<string | null>({ name: 'help-center-origin', ttlMs: () => 60_000, max: () => 4 });

async function deploymentHelpOrigin(config: ServerConfig): Promise<string | null> {
  return origins.get('origin', async () => {
    const { data, error } = await getServiceClient(config)
      .from('platform_domains')
      .select('help_center_base_url, app_base_url')
      .limit(1)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const row = data as { help_center_base_url?: string | null; app_base_url?: string | null } | null;
    return (row?.help_center_base_url && toStrictOrigin(row.help_center_base_url))
      || (row?.app_base_url && toStrictOrigin(row.app_base_url))
      || null;
  });
}

/** Whether the workspace has the help center: its own module switch, else its plan. */
async function helpCenterIsOn(config: ServerConfig, workspaceId: string): Promise<boolean> {
  const { allowed } = await checkModuleAccess(
    config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, 'help_center',
    { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
  );
  return allowed;
}

/** Where this workspace's help center opens, or null when it has no public address (or that cannot be read: no link rather than a dead one). */
export async function helpCenterOrigin(config: ServerConfig, workspaceId: string): Promise<string | null> {
  try {
    const origin = await deploymentHelpOrigin(config);
    const owner = origin && await resolveWorkspaceIdFromOrigin(config, origin);
    const own = !!owner && (canonicalWorkspaceId(owner) ?? owner) === (canonicalWorkspaceId(workspaceId) ?? workspaceId);
    return own && (await helpCenterIsOn(config, workspaceId)) ? origin : null;
  } catch (err) {
    console.warn('[kb] help center address unreadable:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** Test-only. */
export function __resetHelpCenterOrigin(): void {
  origins.clear();
}

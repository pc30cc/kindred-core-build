/** How the Plugins list orders and groups what the server sends. */
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { pluginKindOf, type PluginKind } from './panel';

export type PluginGroup = PluginKind | 'comingSoon';

/** The list's groups, in order. What is only announced comes last, whatever it is. */
export const PLUGIN_GROUPS: readonly PluginGroup[] = ['messaging', 'mail', 'store', 'other', 'comingSoon'];

export function pluginGroupOf(plugin: Pick<PluginCatalogItem, 'id' | 'category' | 'state'>): PluginGroup {
  return plugin.state === 'coming_soon' ? 'comingSoon' : pluginKindOf(plugin);
}

const BEST_KNOWN_FIRST: readonly string[] = [
  'telegram', 'bale', 'whatsapp', 'instagram', 'x', 'gmail', 'yahoomail', 'woocommerce', 'whmcs', 'opencart',
];

function rankOf(id: string): number {
  const index = BEST_KNOWN_FIRST.indexOf(id);
  return index === -1 ? BEST_KNOWN_FIRST.length : index;
}

/** Super Admin's order (featured, then the sort order); among equals the best known first. */
export function byDisplayOrder(a: PluginCatalogItem, b: PluginCatalogItem): number {
  return Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || rankOf(a.id) - rankOf(b.id);
}

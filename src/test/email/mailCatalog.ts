/** The mailboxes of a workspace as the plugins' catalogue says them (GET /api/plugins/catalog). */
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { account, plugin } from '../plugins/pluginsPages';

/** Its address when it is connected, what is wrong with a connected one, null when there is none. */
export type Box = string | { address: string; problem: string } | null;

export function mailCatalog(boxes: { gmail?: Box; yahoo?: Box }): PluginCatalogItem[] {
  const item = (id: 'gmail' | 'yahoomail', box: Box = null) =>
    typeof box === 'string' ? plugin(id, 'active', { accounts: [account({ label: box })] })
      : box ? plugin(id, 'attention', { accounts: [account({ label: box.address, problem: box.problem })] })
        : plugin(id, 'available');
  return [item('gmail', boxes.gmail), item('yahoomail', boxes.yahoo)];
}

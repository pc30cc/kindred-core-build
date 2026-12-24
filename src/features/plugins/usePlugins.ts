/**
 * The plugins of a workspace and what the panel can do with one of them.
 *
 * One query (`['plugins', 'catalog', workspaceId]`, GET /api/plugins/catalog)
 * serves the list, a plugin's page and the menus. Whatever changes a plugin
 * calls `refresh`, so the three never disagree: the channels in the sidebar
 * and the stores' connections are read again with it.
 */
import { useCallback } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { pluginsApi, type PluginCatalogItem } from '@/lib/plugins-api';

export const pluginCatalogKey = (workspaceId: string | null | undefined) => ['plugins', 'catalog', workspaceId ?? null] as const;

export function usePluginCatalog(workspaceId: string | null | undefined) {
  return useQuery({
    queryKey: pluginCatalogKey(workspaceId),
    queryFn: async (): Promise<PluginCatalogItem[]> => (await pluginsApi.catalog(workspaceId!)).items,
    enabled: !!workspaceId,
  });
}

/** Reads everything that shows a plugin's state again. */
export function useRefreshPlugins(workspaceId: string | null | undefined): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    await Promise.all([
      client.invalidateQueries({ queryKey: ['plugins'] }),
      client.invalidateQueries({ queryKey: ['sidebar-plugin-channels'] }),
      client.invalidateQueries({ queryKey: ['commerce-connections', workspaceId] }),
    ]);
  }, [client, workspaceId]);
}

/** Install, switch on or off, and remove. Each refreshes the state, also after a failure. */
export function usePluginActions(workspaceId: string | null | undefined, pluginId: string) {
  const refresh = useRefreshPlugins(workspaceId);
  const install = useMutation({ mutationFn: () => pluginsApi.install(workspaceId!, pluginId), onSettled: refresh });
  const setEnabled = useMutation({
    mutationFn: (input: { enabled: boolean; connectionId?: string | null }) =>
      pluginsApi.setEnabled(workspaceId!, pluginId, input.enabled, input.connectionId),
    onSettled: refresh,
  });
  const remove = useMutation({ mutationFn: () => pluginsApi.uninstall(workspaceId!, pluginId), onSettled: refresh });
  return { install, setEnabled, remove, refresh };
}

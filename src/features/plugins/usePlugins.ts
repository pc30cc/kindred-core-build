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
import { useTranslation } from '@/i18n';
import { clearWorkspaceEmailCache } from '@/lib/emailCache';
import { PluginApiError, pluginsApi, type PluginCatalogItem } from '@/lib/plugins-api';
import { toast } from '@/lib/toast';
import { pluginStateOf } from '../../../shared/plugins/state';
import { mailPluginOf } from './mail/mailboxes';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';

export const pluginCatalogKey = (workspaceId: string | null | undefined) => ['plugins', 'catalog', workspaceId ?? null] as const;

/** How soon a service that is not ready for this panel is asked again. */
const ASK_AGAIN_MS = 15_000;

/**
 * The catalog, or an error. While a release goes out, or after the API alone
 * was rolled back, the one before this panel's may answer: its items do not
 * say what a plugin is in the workspace, so there is nothing to show of them.
 */
async function readCatalog(workspaceId: string): Promise<PluginCatalogItem[]> {
  const { items } = await pluginsApi.catalog(workspaceId);
  if (items.some((item) => typeof item.state !== 'string' || !Array.isArray(item.accounts))) {
    throw new PluginApiError('service_not_ready', 503);
  }
  return items;
}

export function usePluginCatalog(workspaceId: string | null | undefined) {
  return useQuery({
    queryKey: pluginCatalogKey(workspaceId),
    queryFn: () => readCatalog(workspaceId!),
    enabled: !!workspaceId,
    refetchInterval: ({ state: { error } }) =>
      error instanceof PluginApiError && error.code === 'service_not_ready' ? ASK_AGAIN_MS : false,
  });
}

/** Reads everything that shows a plugin's state again. */
export function useRefreshPlugins(workspaceId: string | null | undefined): () => Promise<void> {
  const client = useQueryClient();
  return useCallback(async () => {
    // A first reading still under way would be waited for in place of a new one, and it began before the change.
    await client.cancelQueries({ queryKey: ['plugins'] });
    await Promise.all([
      client.invalidateQueries({ queryKey: ['plugins'] }),
      client.invalidateQueries({ queryKey: ['sidebar-plugin-channels'] }),
      client.invalidateQueries({ queryKey: ['commerce-connections', workspaceId] }),
    ]);
  }, [client, workspaceId]);
}

/** One store of a plugin that holds several, for its own switch. */
export interface SwitchedStore {
  connectionId: string;
  label: string;
}

/**
 * Install, switch on or off, and remove. What is said about it, and what has
 * to follow, is here and not with the button: the new state may take the
 * button off the page before the answer to it is worked through.
 */
export function usePluginActions(workspaceId: string | null | undefined, pluginId: string) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const name = usePluginNames().nameOf(pluginId);
  const { toastError } = usePluginErrors(name);
  const refresh = useRefreshPlugins(workspaceId);
  // `always`: without a connection it fails at once and says so. Held back until there is one,
  // it would keep its dialog locked, and be carried out by itself long after.
  const every = { networkMode: 'always', onError: toastError } as const;

  const install = useMutation({
    ...every,
    mutationFn: () => pluginsApi.install(workspaceId!, pluginId),
    onSuccess: () => {
      toast.success(t('plugins.install.done', { name }));
    },
    onSettled: refresh,
  });

  const setEnabled = useMutation({
    ...every,
    mutationFn: ({ enabled, store }: { enabled: boolean; store?: SwitchedStore }) =>
      pluginsApi.setEnabled(workspaceId!, pluginId, enabled, store?.connectionId),
    onSuccess: (_answer, { enabled, store }) => {
      toast.success(t(enabled ? 'plugins.switch.turnedOn' : 'plugins.switch.turnedOff', { name: store?.label ?? name }));
    },
    onSettled: refresh,
  });

  const remove = useMutation({
    ...every,
    mutationFn: () => pluginsApi.uninstall(workspaceId!, pluginId),
    onSuccess: () => {
      // What this browser kept of the mailbox goes with it.
      if (mailPluginOf(pluginId)) void clearWorkspaceEmailCache(workspaceId!);
      // The list is next, and shows it as it is now before the server is asked.
      client.setQueryData<PluginCatalogItem[]>(pluginCatalogKey(workspaceId), (items) =>
        items?.map((item) => (item.id === pluginId ? asRemoved(item) : item)));
      toast.success(t('plugins.remove.done', { name }));
    },
    // Not waited for: the page is left.
    onSettled: () => void refresh(),
  });

  return { install, setEnabled, remove, refresh };
}

const asRemoved = (item: PluginCatalogItem): PluginCatalogItem => ({
  ...item,
  installed: false,
  accounts: [],
  state: pluginStateOf({ accounts: [], blocked: item.blockedReason, planStopped: false, started: false }),
});

/**
 * Uninstalling a plugin ends what it connected before the installation is
 * marked `uninstalled`: that row only hides the plugin, and a webhook, a
 * mailbox or a store would go on working behind it.
 *
 * Whatever cannot be ended throws, so the plugin stays installed and
 * uninstalling it again finishes the rest.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isBotProvider } from '../../../shared/channels/botProviders.js';
import { GMAIL_PLUGIN_ID, disconnectGmail } from '../channels/gmail/oauth.js';
import { YAHOO_PLUGIN_ID, disconnectYahoo } from '../channels/yahoo/oauth.js';
import { requestTelegramDisconnect } from '../channels/telegram/setup.js';
import { disconnectConnection } from '../commerce/lifecycle.js';
import { setInstallationStatus } from './state.js';

export async function uninstallPlugin(
  config: ServerConfig,
  workspaceId: string,
  pluginId: string,
  userId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  // Every instance: a store plugin may have one installation per store.
  const { data, error } = await sb
    .from('workspace_plugin_installations')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('plugin_id', pluginId);
  if (error) throw new Error(`installations read failed: ${error.message}`);
  const installationIds = ((data ?? []) as Array<{ id: string }>).map((row) => row.id);
  if (!installationIds.length) return;

  if (isBotProvider(pluginId)) {
    // The queued disconnect removes the webhook and then the credential.
    for (const installationId of installationIds) await requestTelegramDisconnect(config, installationId, userId);
  } else if (pluginId === GMAIL_PLUGIN_ID) {
    await disconnectGmail(config, workspaceId);
  } else if (pluginId === YAHOO_PLUGIN_ID) {
    await disconnectYahoo(config, workspaceId);
  } else {
    const { data: stores, error: storesError } = await sb
      .from('commerce_connections')
      .select('id')
      .eq('workspace_id', workspaceId)
      .in('installation_id', installationIds)
      .is('revoked_at', null);
    if (storesError) throw new Error(`store connections read failed: ${storesError.message}`);
    for (const store of (stores ?? []) as Array<{ id: string }>) {
      await disconnectConnection(config, workspaceId, store.id, userId);
    }
  }

  for (const installationId of installationIds) await setInstallationStatus(config, installationId, 'uninstalled');
}

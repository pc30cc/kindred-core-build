/**
 * TURNING A PLUGIN ON AND OFF, AND REMOVING IT.
 *
 * Three different things, and each does what its name says:
 *
 *   off     the installation becomes `disabled` and everything that asks
 *           pause.ts stops at once. What was already waiting to go out is
 *           cancelled, and its message says so. The credential, the settings
 *           and the conversations stay, so switching on needs nothing from
 *           the owner.
 *   on      the installation becomes `installed` again, and what does not
 *           come back on its own is started: a poll loop (X, Yahoo Mail), and
 *           a full catalogue sync for a store whose changes were ignored
 *           while it was off. A cancelled reply is not sent after all: the
 *           team decides what still needs an answer.
 *   remove  the connection is ended for real — a bot's webhook taken off, a
 *           mailbox's access given up, a store's key destroyed — and only
 *           then is the plugin `uninstalled`. Until 2026-12 "uninstall" wrote
 *           that one word and nothing else for mailboxes and stores, which
 *           stayed connected and working behind it.
 *
 * Conversations, messages and settings are kept in all three.
 */
import type { ServerConfig } from '../../config.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { getServiceClient } from '../../supabase.js';
import { findBotProvider, isBotProvider } from '../../../shared/channels/botProviders.js';
import { isChannelLinked } from '../../../shared/plugins/state.js';
import { disconnectGmail } from '../channels/gmail/oauth.js';
import { getIntegrationForInstallation, type ChannelIntegration } from '../channels/integrations.js';
import { seedPollLoop, stopPollLoop } from '../channels/jobs.js';
import { cancelStoppedDeliveries } from '../channels/outbound.js';
import { requestTelegramDisconnect } from '../channels/telegram/setup.js';
import { startXPolling } from '../channels/x/polling.js';
import { disconnectYahoo } from '../channels/yahoo/oauth.js';
import { getProviderDescriptor, type ProviderDescriptor } from '../commerce/connectors/registry.js';
import { disconnectConnection, followStoreSwitch } from '../commerce/lifecycle.js';
import { auditPluginAction } from './audit.js';
import { getInstallation, listInstallations, setInstallationStatus } from './state.js';

type StoreConnection = { id: string; installation_id: string };

/** The store connector behind a plugin, or null for a channel. */
function storeProviderOf(pluginId: string): ProviderDescriptor | null {
  const descriptor = getProviderDescriptor(pluginId);
  return descriptor?.pluginId === pluginId ? descriptor : null;
}

async function liveStoreConnections(
  config: ServerConfig,
  workspaceId: string,
  providerType: string,
  connectionId?: string | null,
): Promise<StoreConnection[]> {
  let query = getServiceClient(config)
    .from('commerce_connections')
    .select('id, installation_id')
    .eq('workspace_id', workspaceId)
    .eq('provider_type', providerType)
    .is('revoked_at', null);
  if (connectionId) query = query.eq('id', connectionId);
  const { data, error } = await query;
  if (error) throw new Error(`store connections read failed: ${error.message}`);
  return (data ?? []) as StoreConnection[];
}

/** The loop that reads this account, where the provider has no push, starts or ends with the switch. */
async function followSwitch(config: ServerConfig, integration: ChannelIntegration, wasOff: boolean, enabled: boolean): Promise<void> {
  const sb = getServiceClient(config);
  if (findBotProvider(integration.provider)?.supportsPolling) {
    // Messages of the pause are not received, as on every messenger.
    if (enabled) await startXPolling(config, integration.id, { goOn: !wasOff });
    else await stopPollLoop(sb, integration.id, 'x_poll_dm_events');
  } else if (integration.provider === 'yahoo') {
    if (!enabled) return stopPollLoop(sb, integration.id, 'yahoo_poll_inbox');
    const uid = (value: unknown) => (typeof value === 'number' ? value : null);
    await seedPollLoop(sb, {
      provider: integration.provider,
      jobType: 'yahoo_poll_inbox',
      workspaceId: integration.workspace_id,
      integrationId: integration.id,
      // From where it stopped, so the mail of the pause is read too.
      payload: {
        email_address: integration.external_account_id,
        since_uid: uid(integration.metadata?.yahoo_last_uid),
        spam_since_uid: uid(integration.metadata?.yahoo_last_spam_uid),
      },
    });
  }
}

export type SetPluginEnabledResult = { ok: true } | { ok: false; reason: 'not_connected' };

/**
 * Switches a connected plugin on or off. `connectionId` limits it to one
 * store of a plugin that holds several (OpenCart). Safe to repeat: switching
 * on again starts the loop or the sync afresh.
 */
export async function setPluginEnabled(
  config: ServerConfig,
  input: { workspaceId: string; pluginId: string; enabled: boolean; userId: string; connectionId?: string | null },
): Promise<SetPluginEnabledResult> {
  const { workspaceId, pluginId, enabled, userId } = input;
  const status = enabled ? 'installed' : 'disabled';
  const action = enabled ? 'plugin.enabled' : 'plugin.disabled';

  const store = storeProviderOf(pluginId);
  if (store) {
    const connections = await liveStoreConnections(config, workspaceId, store.providerType, input.connectionId);
    if (!connections.length) return { ok: false, reason: 'not_connected' };
    for (const connection of connections) {
      await setInstallationStatus(config, connection.installation_id, status);
      await followStoreSwitch(config, { workspaceId, connectionId: connection.id, usesCatalogIndex: store.usesCatalogIndex }, enabled);
      await auditPluginAction(config, { workspaceId, userId, action, pluginId, installationId: connection.installation_id, connectionId: connection.id });
    }
    // The widget's "track order" row belongs to the store.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    return { ok: true };
  }

  const installation = await getInstallation(config, workspaceId, pluginId);
  const integration = installation ? await getIntegrationForInstallation(config, installation.id) : null;
  if (!installation || !integration || !isChannelLinked(integration)) return { ok: false, reason: 'not_connected' };

  await setInstallationStatus(config, installation.id, status);
  await followSwitch(config, integration, installation.status === 'disabled', enabled);
  if (!enabled) {
    // Never undoes the switch: the worker refuses whatever is left.
    await cancelStoppedDeliveries(config, { workspaceId, integrationId: integration.id, reason: 'plugin_paused' })
      .catch((err: unknown) => console.warn('[plugins] waiting deliveries not cancelled:', err instanceof Error ? err.message : err));
  }
  await auditPluginAction(config, { workspaceId, userId, action, pluginId, installationId: installation.id });
  return { ok: true };
}

/** Ends everything a plugin has connected, then removes it. Safe to repeat. */
export async function removePlugin(
  config: ServerConfig,
  input: { workspaceId: string; pluginId: string; userId: string },
): Promise<void> {
  const { workspaceId, pluginId, userId } = input;
  const store = storeProviderOf(pluginId);
  if (store) {
    for (const connection of await liveStoreConnections(config, workspaceId, store.providerType)) {
      await disconnectConnection(config, workspaceId, connection.id, userId);
      await auditPluginAction(config, {
        workspaceId, userId, action: 'plugin.removed', pluginId, installationId: connection.installation_id, connectionId: connection.id,
      });
    }
    // Each OpenCart store has a row of its own; one may be left of a store
    // that is long gone.
    for (const left of (await listInstallations(config, workspaceId)).filter((row) => row.plugin_id === pluginId)) {
      await setInstallationStatus(config, left.id, 'uninstalled');
      await auditPluginAction(config, { workspaceId, userId, action: 'plugin.removed', pluginId, installationId: left.id });
    }
    return;
  }

  const installation = await getInstallation(config, workspaceId, pluginId);
  if (!installation) return;
  if (isBotProvider(pluginId)) {
    // The credential goes once the worker has taken the webhook off with it.
    await requestTelegramDisconnect(config, installation.id, userId);
  } else if (pluginId === 'gmail') {
    await disconnectGmail(config, workspaceId);
  } else if (pluginId === 'yahoomail') {
    await disconnectYahoo(config, workspaceId);
  }
  await setInstallationStatus(config, installation.id, 'uninstalled');
  await auditPluginAction(config, { workspaceId, userId, action: 'plugin.removed', pluginId, installationId: installation.id });
}

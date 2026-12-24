/**
 * What is really connected for each plugin of a workspace: the bots, pages
 * and mailboxes of `channel_integrations` and the stores of
 * `commerce_connections`. The catalog's states (shared/plugins/state.ts) are
 * decided from this, never from the installation row alone.
 *
 * No credential, no protocol detail and no message content is read here.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { findBotProvider, hasManualWebhook } from '../../../shared/channels/botProviders.js';
import {
  channelProblemOf,
  channelWarningOf,
  isChannelLinked,
  latestTime,
  storeProblemOf,
  type PluginAccount,
} from '../../../shared/plugins/state.js';
import { connectedSince } from '../channels/integrations.js';
import { getProviderDescriptor } from '../commerce/connectors/registry.js';
import { pausedInstallationIds } from './pause.js';

type IntegrationRow = {
  installation_id: string;
  provider: string;
  status: string;
  external_account_id: string | null;
  display_name: string | null;
  username: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  /** Read for what a connect and the provider left there (channelProblemOf) and since when it is connected. */
  metadata: Record<string, unknown> | null;
  created_at: string | null;
};

type StoreRow = {
  id: string;
  installation_id: string;
  provider_type: string;
  store_id: string | null;
  store_name: string | null;
  approved_origin: string | null;
  health: string | null;
  last_error_code: string | null;
  last_seen_at: string | null;
  last_success_at: string | null;
  last_event_at: string | null;
  last_live_read_at: string | null;
  created_at: string | null;
};

/** `yahoo` is the provider's name in the channels tables; the plugin is `yahoomail`. */
export function pluginIdOfProvider(provider: string): string {
  return provider === 'yahoo' ? 'yahoomail' : provider;
}

/** …and back, for reading a plugin's jobs and events. */
export function providerOfPluginId(pluginId: string): string {
  return pluginId === 'yahoomail' ? 'yahoo' : pluginId;
}

function channelAccount(row: IntegrationRow, paused: boolean): PluginAccount {
  const bot = findBotProvider(row.provider);
  const username = row.username?.trim() || null;
  // Telegram, Bale, Instagram and X are known by @name; WhatsApp by its
  // number and a mailbox by its address, both stored as the username.
  const handle = !!bot && bot.id !== 'whatsapp' && !!username && !username.startsWith('@');
  return {
    connectionId: null,
    label: username ? (handle ? `@${username}` : username) : row.display_name?.trim() || null,
    name: row.display_name?.trim() || null,
    connectedAt: connectedSince(row),
    lastActivityAt: latestTime(row.last_inbound_at, row.last_outbound_at),
    paused,
    problem: channelProblemOf(row, { manualWebhook: hasManualWebhook(row.provider) }),
    warning: channelWarningOf(row),
  };
}

/** `https://shop.example/store` as the owner writes it: `shop.example/store`. */
function storeLabel(row: StoreRow): string | null {
  const address = String(row.store_id || row.approved_origin || '').trim();
  return address.replace(/^https?:\/\//i, '').replace(/\/+$/, '') || null;
}

/** The connected accounts of every plugin, newest store first. */
export async function listPluginAccounts(
  config: ServerConfig,
  workspaceId: string,
): Promise<Map<string, PluginAccount[]>> {
  const sb = getServiceClient(config);
  const [integrations, stores, paused] = await Promise.all([
    sb
      .from('channel_integrations')
      .select(
        'installation_id, provider, status, external_account_id, display_name, username, last_inbound_at, last_outbound_at, last_error_code, last_error_at, metadata, created_at',
      )
      .eq('workspace_id', workspaceId)
      .in('status', ['connected', 'error']),
    sb
      .from('commerce_connections')
      .select(
        'id, installation_id, provider_type, store_id, store_name, approved_origin, health, last_error_code, last_seen_at, last_success_at, last_event_at, last_live_read_at, created_at',
      )
      .eq('workspace_id', workspaceId)
      .is('revoked_at', null)
      .order('created_at', { ascending: false }),
    pausedInstallationIds(config, workspaceId),
  ]);
  if (integrations.error) throw new Error(`integrations read failed: ${integrations.error.message}`);
  if (stores.error) throw new Error(`store connections read failed: ${stores.error.message}`);

  const accounts = new Map<string, PluginAccount[]>();
  const add = (pluginId: string, account: PluginAccount) => {
    const list = accounts.get(pluginId);
    if (list) list.push(account);
    else accounts.set(pluginId, [account]);
  };

  for (const row of (integrations.data ?? []) as IntegrationRow[]) {
    if (!isChannelLinked(row)) continue;
    add(pluginIdOfProvider(row.provider), channelAccount(row, paused.has(row.installation_id)));
  }
  for (const row of (stores.data ?? []) as StoreRow[]) {
    const pluginId = getProviderDescriptor(row.provider_type)?.pluginId;
    if (!pluginId) continue;
    add(pluginId, {
      connectionId: row.id,
      label: storeLabel(row),
      name: row.store_name?.trim() || null,
      connectedAt: row.created_at,
      lastActivityAt: latestTime(row.last_success_at, row.last_seen_at, row.last_event_at, row.last_live_read_at),
      paused: paused.has(row.installation_id),
      problem: storeProblemOf(row.health, row.last_error_code),
    });
  }
  return accounts;
}

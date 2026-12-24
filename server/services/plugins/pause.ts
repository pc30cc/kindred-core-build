/**
 * PLUGINS A WORKSPACE HAS SWITCHED OFF.
 *
 * Panel → Plugins has one on/off switch per plugin (and per OpenCart store).
 * "Off" is an installation row whose status is `disabled`
 * (workspace_plugin_installations, migration 048): the credential, the
 * settings and the conversations stay, and nothing is received or sent until
 * it is switched on again. Removing the plugin is another action
 * (services/plugins/lifecycle.ts).
 *
 * WHERE IT IS ASKED. For messengers and mailboxes in one question with the
 * plan's own stop (channelStopReason below; services/billing/planStops.ts), so
 * "off" and "not in the plan" stop the same messages:
 *   - bots and X:  internalChannels.ts (/ingest, /process-inbound) and
 *                  channels/x/polling.ts for what comes in; for what goes out
 *                  channels/outbound.ts (operators' replies, the AI's
 *                  messages), channels/providerActions.ts (menus, buttons,
 *                  screens) and channels/telegram/offlineDelivery.ts;
 *   - mailboxes:   email/inbox.ts, email/gmailChangeNotifier.ts,
 *                  channels/yahoo/polling.ts and internalChannels.ts
 *                  (/yahoo/upsert-thread-message);
 *   - stores:      the status comes with the connection's own row, so nothing
 *                  there asks this file (commerce/storeSwitch.ts). A plan
 *                  without them stops less: what the assistant reads, not the
 *                  store's events and the copy of its products.
 * The loops that read X and Yahoo Mail end with the switch. Without the plan
 * they only slow down, so nobody has to start them when it has them again.
 *
 * What was already queued when the switch was turned off is cancelled by
 * lifecycle.ts; the channels worker, which hears no cache bus, reads the
 * switch itself once more before it sends anything (worker/channels/index.ts).
 *
 * One read per workspace, kept 15 s and dropped on every process when an
 * installation's status changes (cache bus scope `plugins`, published by
 * state.ts). It never throws: a read that fails switches nothing off.
 *
 * A row can be `disabled` with nothing connected: Gmail and Yahoo Mail were
 * left that way by "disconnect". Nothing runs for such a row, so counting it
 * as off changes nothing; the panel shows it as "not connected"
 * (shared/plugins/state.ts).
 */
import type { ServerConfig } from '../../config.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { getServiceClient } from '../../supabase.js';
import { isProviderStopped, planLockedBody } from '../billing/planStops.js';

const TTL_MS = 15_000;
const MAX_ENTRIES = 5000;

interface PausedPlugins {
  /** Plugins with no row left switched on. */
  pluginIds: ReadonlySet<string>;
  /** Every switched-off installation (an OpenCart store has its own). */
  installationIds: ReadonlySet<string>;
}

const NOTHING_PAUSED: PausedPlugins = Object.freeze({ pluginIds: new Set<string>(), installationIds: new Set<string>() });

const cache = new Map<string, { value: PausedPlugins; expiresAt: number }>();
const loading = new Map<string, Promise<PausedPlugins>>();
/** Bumped by every invalidation: a read that began before it is not kept. */
let generation = 0;

/** Forget what is known about one workspace's switches, or all of them. */
export function clearPluginPauseCache(workspaceId?: string | null): void {
  generation += 1;
  if (!workspaceId) {
    cache.clear();
    loading.clear();
    return;
  }
  cache.delete(workspaceId);
  loading.delete(workspaceId);
}

onInvalidate('plugins', (workspaceId) => clearPluginPauseCache(workspaceId));

async function load(config: ServerConfig, workspaceId: string): Promise<PausedPlugins> {
  const { data, error } = await getServiceClient(config)
    .from('workspace_plugin_installations')
    .select('id, plugin_id, status')
    .eq('workspace_id', workspaceId)
    .neq('status', 'uninstalled');
  if (error) throw new Error(error.message);
  const rows = (data ?? []) as Array<{ id: string; plugin_id: string; status: string }>;
  const off = rows.filter((row) => row.status === 'disabled');
  if (!off.length) return NOTHING_PAUSED;
  const on = new Set(rows.filter((row) => row.status === 'installed').map((row) => row.plugin_id));
  return {
    pluginIds: new Set(off.map((row) => row.plugin_id).filter((id) => !on.has(id))),
    installationIds: new Set(off.map((row) => row.id)),
  };
}

async function pausedPlugins(config: ServerConfig, workspaceId: string): Promise<PausedPlugins> {
  if (!workspaceId) return NOTHING_PAUSED;
  const hit = cache.get(workspaceId);
  if (hit && hit.expiresAt > Date.now()) return hit.value;
  const running = loading.get(workspaceId);
  if (running) return running;

  const startedAt = generation;
  const read = load(config, workspaceId)
    .then((value) => {
      if (generation === startedAt) {
        cache.set(workspaceId, { value, expiresAt: Date.now() + TTL_MS });
        if (cache.size > MAX_ENTRIES) {
          const oldest = cache.keys().next().value;
          if (oldest !== undefined) cache.delete(oldest);
        }
      }
      return value;
    })
    .catch((err: unknown) => {
      console.warn('[plugins] switches unreadable, nothing switched off:', err instanceof Error ? err.message : err);
      return NOTHING_PAUSED;
    })
    .finally(() => {
      if (loading.get(workspaceId) === read) loading.delete(workspaceId);
    });
  loading.set(workspaceId, read);
  return read;
}

/** Channel jobs name the provider `yahoo`; the plugin is `yahoomail`. */
function pluginIdOf(providerOrPluginId: string): string {
  return providerOrPluginId === 'yahoo' ? 'yahoomail' : providerOrPluginId;
}

/** Whether the workspace has switched this plugin (or channel provider) off. */
export async function isPluginPaused(
  config: ServerConfig,
  workspaceId: string,
  providerOrPluginId: string | null | undefined,
): Promise<boolean> {
  if (!providerOrPluginId) return false;
  return (await pausedPlugins(config, workspaceId)).pluginIds.has(pluginIdOf(providerOrPluginId));
}

/** The workspace's switched-off installations, for a list of store connections. */
export async function pausedInstallationIds(config: ServerConfig, workspaceId: string): Promise<ReadonlySet<string>> {
  return (await pausedPlugins(config, workspaceId)).installationIds;
}

export const CHANNEL_STOP_REASONS = ['plan_locked', 'plugin_paused'] as const;
export type ChannelStopReason = (typeof CHANNEL_STOP_REASONS)[number];

/** Our own refusal to send, which is no fault of the account it was for. */
export function isChannelStopReason(value: unknown): value is ChannelStopReason {
  return (CHANNEL_STOP_REASONS as readonly unknown[]).includes(value);
}

/**
 * Why a channel receives and sends nothing right now: the plan no longer has
 * it, or the workspace switched it off. Null while it works.
 */
export async function channelStopReason(
  config: ServerConfig,
  workspaceId: string,
  providerOrPluginId: string | null | undefined,
): Promise<ChannelStopReason | null> {
  if (await isProviderStopped(config, workspaceId, providerOrPluginId)) return 'plan_locked';
  if (await isPluginPaused(config, workspaceId, providerOrPluginId)) return 'plugin_paused';
  return null;
}

/** The 403 body a sender is refused with. */
export function channelStopBody(reason: ChannelStopReason): { error: ChannelStopReason; upgrade_required?: true } {
  return reason === 'plan_locked' ? planLockedBody() : { error: 'plugin_paused' };
}

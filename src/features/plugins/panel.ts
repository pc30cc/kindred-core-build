/**
 * What a plugin's page is made of: its sections, and what a plugin's own
 * panel is given.
 *
 * The page (src/pages/app/PluginDetailPage.tsx) owns everything plugins share:
 * the header with its state, switch and Install button, the notices, the
 * sections, the guide, the activity and removing. A plugin's panel draws one
 * section of the plugin's own: how it is connected, its messages, its menu.
 */
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { isPluginConnected } from '../../../shared/plugins/state';
import { findBotProvider } from '../../../shared/channels/botProviders';

/** The sections a plugin's own panel draws. */
export type PluginPanelSection = 'setup' | 'messages' | 'menu' | 'profile';
export type PluginSection = PluginPanelSection | 'activity' | 'guide';

export interface PluginPanelProps {
  workspaceId: string;
  plugin: PluginCatalogItem;
  section: PluginPanelSection;
  /**
   * An account can be connected, or its credential replaced, now. False when
   * the plan or the platform takes no new connection: what is connected still
   * works, and only in the state `stopped` is disconnecting all that is left.
   */
  canSetUp: boolean;
  /**
   * The sign-in at the provider that brought the browser back here is being
   * finished: starting another one now would only be in its way.
   */
  finishing: boolean;
  /** The page itself says why that sign-in did not work: the section need not say it too. */
  refused?: boolean;
  /** Call after anything that changes the plugin's state. */
  onChanged: () => Promise<void>;
}

export type PluginKind = 'messaging' | 'mail' | 'store' | 'other';

export function pluginKindOf(plugin: Pick<PluginCatalogItem, 'id' | 'category'>): PluginKind {
  if (findBotProvider(plugin.id)) return 'messaging';
  if (plugin.id === 'gmail' || plugin.id === 'yahoomail') return 'mail';
  if (plugin.category === 'commerce') return 'store';
  return 'other';
}

/** The sections this plugin has now, in order. The first one opens. */
export function pluginSectionsOf(plugin: PluginCatalogItem): PluginSection[] {
  const kind = pluginKindOf(plugin);
  if (kind === 'other') return [];
  const connected = isPluginConnected(plugin.state);
  if (!connected) {
    // A store is installed on the shop's own site: there is nothing to
    // install here first, so its set-up is open as soon as it can be used.
    const settingUp = plugin.state === 'setup' || (kind === 'store' && plugin.state === 'available');
    return settingUp ? ['setup', 'guide'] : ['guide'];
  }
  if (kind === 'store') return ['setup', 'guide'];
  if (kind === 'mail') return ['setup', 'activity', 'guide'];
  const bot = findBotProvider(plugin.id)!;
  return [
    'setup',
    'messages',
    ...(bot.keyboardStyle === 'none' ? [] : (['menu'] as const)),
    ...(bot.supportsBotProfile ? (['profile'] as const) : []),
    'activity',
    'guide',
  ];
}

/** Whether an account can be connected, or its credential replaced, now. */
export function canSetUp(plugin: PluginCatalogItem): boolean {
  return plugin.blockedReason === null && plugin.state !== 'stopped';
}

/** It is off, and the server would refuse to switch it on. Switching off is always allowed. */
export function cannotSwitchOn(plugin: PluginCatalogItem): boolean {
  return plugin.state === 'paused' && plugin.blockedReason !== null;
}

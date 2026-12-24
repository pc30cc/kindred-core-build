/**
 * WHETHER A WORKSPACE CAN SET A PLUGIN UP, AND IF NOT, WHY.
 *
 * One order of reasons for the catalog and for every route that starts or
 * finishes a set-up, so the panel never offers what the server then refuses:
 * the edition, the platform's own switches and set-up, then the plan.
 */
import type { ServerConfig } from '../../config.js';
import { checkChannelAccess, checkModuleAccess } from '../../middleware/featureGating.js';
import { getPluginDefinition, type PluginDefinition } from '../../plugins/registry.js';
import { isChannelAllowedInEdition, isIranianChannel } from '../../../shared/edition.js';
import { isBotProvider } from '../../../shared/channels/botProviders.js';
import type { PluginBlockReason } from '../../../shared/plugins/state.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { getGmailPubSubTopic, isGmailPlatformConfigured } from '../channels/gmail/oauth.js';
import { isYahooPlatformConfigured } from '../channels/yahoo/oauthConfig.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import { pluginCryptoReady } from './secrets.js';
import { getPlatformState, type PluginPlatformState } from './state.js';

/** The plan keys a plugin needs: the one it is sold under, then any other. */
export interface PluginPlanKeys {
  channel: string | null;
  modules: string[];
}

export function planKeysOf(def: PluginDefinition): PluginPlanKeys {
  return {
    channel: def.planChannelKey,
    modules: [
      ...(!def.planChannelKey && def.planModuleKey ? [def.planModuleKey] : []),
      ...(def.alsoRequiresModules ?? []),
    ],
  };
}

export interface PluginPlanAccess {
  /** The key the plugin is sold under is in the plan. */
  sold: boolean;
  /** So is every other module it needs: a mailbox is useless without the mailbox page. */
  usable: boolean;
  /** No answer could be read, which is not the same as "not in the plan". */
  unreadable: boolean;
}

/**
 * Reads what the plan says of a plugin. Channel plugins (Telegram, Gmail…)
 * are sold as plan CHANNELS and checked with the key the Super Admin's Plans
 * screen toggles; the stores under the `commerce` module. Answers are kept
 * for the life of the reader, so a catalog asks each key once.
 */
export function pluginPlanReader(config: ServerConfig, workspaceId: string): (def: PluginDefinition) => Promise<PluginPlanAccess> {
  const answers = new Map<string, Promise<{ allowed: boolean; unreadable: boolean }>>();
  const ask = (kind: 'channel' | 'module', key: string) => {
    const id = `${kind}:${key}`;
    let answer = answers.get(id);
    if (!answer) {
      const check = kind === 'channel' ? checkChannelAccess : checkModuleAccess;
      // An install without plan limits (SELF_HOST_BILLING_MODE=unlimited) has every plugin.
      const unlimited = { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true };
      answer = check(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, key, unlimited).then((result) => ({
        allowed: result.allowed === true,
        unreadable: result.allowed !== true && isUnreadableEntitlementReason(result.reason),
      }));
      answers.set(id, answer);
    }
    return answer;
  };

  return async (def) => {
    const sold = def.planChannelKey
      ? await ask('channel', def.planChannelKey)
      : def.planModuleKey
        ? await ask('module', def.planModuleKey)
        : { allowed: true, unreadable: false };
    const extras = await Promise.all((def.alsoRequiresModules ?? []).map((key) => ask('module', key)));
    return {
      sold: sold.allowed,
      usable: extras.every((answer) => answer.allowed),
      unreadable: sold.unreadable || extras.some((answer) => answer.unreadable),
    };
  };
}

/**
 * Is this plugin part of the platform's edition? Bale (an Iranian messenger)
 * is listed and usable in the Iranian edition only; an unknown edition lists
 * everything, as before.
 */
export async function pluginAllowedInEdition(config: ServerConfig, pluginId: string): Promise<boolean> {
  if (!isIranianChannel(pluginId)) return true;
  const edition = await getPlatformEditionOrNull(config);
  return isChannelAllowedInEdition(pluginId, edition ?? 'iran');
}

/**
 * Whether this installation of the platform can connect the plugin at all:
 * the encryption key, the public address of the channels service, the Google
 * or Yahoo app. The owner of a workspace can do nothing about any of them.
 */
export function isPluginConfigured(config: ServerConfig, pluginId: string): boolean {
  if (!pluginCryptoReady(config)) return false;
  if (isBotProvider(pluginId)) return !!config.channelsWebhookSigningKey && !!config.publicChannelsBaseUrl;
  if (pluginId === 'gmail') return isGmailPlatformConfigured() && !!getGmailPubSubTopic();
  if (pluginId === 'yahoomail') return isYahooPlatformConfigured();
  return true;
}

/** The platform's own reasons, before the plan is asked. */
export function platformBlockOf(config: ServerConfig, def: PluginDefinition, state: PluginPlatformState): PluginBlockReason | null {
  if (def.status !== 'available' || state.rollout_status === 'coming_soon') return 'coming_soon';
  if (!state.enabled) return 'disabled_by_platform';
  if (state.maintenance_mode) return 'maintenance_mode';
  if (!state.installable || !def.workspaceInstallable) return 'not_installable';
  if (!isPluginConfigured(config, def.id)) return 'not_configured';
  return null;
}

export function planBlockOf(access: PluginPlanAccess): PluginBlockReason | null {
  if (access.sold && access.usable) return null;
  return access.unreadable ? 'plan_unreadable' : 'plan_locked';
}

/**
 * Whether the plan stops what is already connected. A store answers nothing
 * without its module (services/commerce/gateway.ts) and a mailbox nothing
 * without its page (billing/planStops.ts, isProviderStopped), whatever the
 * billing locks say; a messenger works on until they are switched on. An
 * unreadable plan stops nothing.
 */
export function isStoppedByPlan(def: PluginDefinition, access: PluginPlanAccess, locksOn: boolean): boolean {
  if (!planBlockOf(access) || access.unreadable) return false;
  return locksOn || def.category === 'commerce' || !access.usable;
}

export type PluginAvailability =
  | { ok: true; def: PluginDefinition }
  | { ok: false; reason: PluginBlockReason | 'unknown_plugin' | 'not_available_in_edition' };

/** A plugin can be set up only when the edition, the platform AND the plan all allow it. */
export async function resolvePluginAvailability(
  config: ServerConfig,
  workspaceId: string,
  pluginId: string,
): Promise<PluginAvailability> {
  const def = getPluginDefinition(pluginId);
  if (!def) return { ok: false, reason: 'unknown_plugin' };
  if (!(await pluginAllowedInEdition(config, pluginId))) return { ok: false, reason: 'not_available_in_edition' };
  const blocked =
    platformBlockOf(config, def, await getPlatformState(config, pluginId)) ??
    planBlockOf(await pluginPlanReader(config, workspaceId)(def));
  return blocked ? { ok: false, reason: blocked } : { ok: true, def };
}

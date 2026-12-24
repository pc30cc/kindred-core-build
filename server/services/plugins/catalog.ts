/**
 * THE PLUGINS OF ONE WORKSPACE — what GET /api/plugins/catalog answers.
 *
 * Every native app reads `slug`, `installed`, `supportsInbox` and
 * `planAllowed` from this same answer, so fields are only ever added and
 * these four keep their meaning. The panel goes by `state`, `accounts` and
 * `blockedReason`, which say what is really connected.
 */
import type { ServerConfig } from '../../config.js';
import { PLUGIN_REGISTRY } from '../../plugins/registry.js';
import { isChannelAllowedInEdition } from '../../../shared/edition.js';
import { pluginStateOf, type PluginAccount, type PluginBlockReason, type PluginState } from '../../../shared/plugins/state.js';
import { planStopsActive } from '../billing/planStops.js';
import { platformAllowsLiveReads, providerProfile } from '../commerce/providers.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import { listPluginAccounts } from './accounts.js';
import { isStoppedByPlan, planBlockOf, planKeysOf, platformBlockOf, pluginPlanReader, type PluginPlanKeys } from './availability.js';
import { listInstallations, listPlatformState, toCatalogEntry, type PluginInstallation } from './state.js';

export type PluginCatalogItem = ReturnType<typeof toCatalogEntry> & {
  planAllowed: boolean;
  /** Installed, but the plan no longer has it and billing locks are on: nothing is received or sent (settings kept). */
  stopped: boolean;
  installed: boolean;
  installationStatus: PluginInstallation['status'] | null;
  installationId: string | null;
  state: PluginState;
  /** Why it cannot be set up or connected again now; null when it can. */
  blockedReason: PluginBlockReason | null;
  /** What is connected: one entry, or one per store. */
  accounts: PluginAccount[];
  /** The platform's own switches keep the assistant from reading what is connected (a store that answers it live). */
  readsHeld: boolean;
  /** What a plan must have for it, to name the plan that does. */
  planKeys: PluginPlanKeys;
};

export async function listPluginCatalog(config: ServerConfig, workspaceId: string): Promise<PluginCatalogItem[]> {
  const [states, installations, accountsById, edition, stopsActive] = await Promise.all([
    listPlatformState(config),
    listInstallations(config, workspaceId),
    listPluginAccounts(config, workspaceId),
    getPlatformEditionOrNull(config),
    planStopsActive(config),
  ]);
  const stateById = new Map(states.map((state) => [state.plugin_id, state]));
  const rowsById = new Map<string, PluginInstallation[]>();
  for (const row of installations) rowsById.set(row.plugin_id, [...(rowsById.get(row.plugin_id) ?? []), row]);
  const planAccessOf = pluginPlanReader(config, workspaceId);

  const items = await Promise.all(
    PLUGIN_REGISTRY.filter((def) => {
      if (!isChannelAllowedInEdition(def.id, edition ?? 'iran')) return false;
      const state = stateById.get(def.id)!;
      // Hidden from the marketplace is not hidden from whoever has it
      // connected: they must still be able to switch it off and remove it.
      return (state.marketplace_visible && state.rollout_status !== 'hidden') || accountsById.has(def.id);
    }).map(async (def): Promise<PluginCatalogItem> => {
      const state = stateById.get(def.id)!;
      const rows = rowsById.get(def.id) ?? [];
      const accounts = accountsById.get(def.id) ?? [];
      const plan = await planAccessOf(def);
      const installed = rows.length > 0;
      const blockedReason = platformBlockOf(config, def, state) ?? planBlockOf(plan);
      return {
        ...toCatalogEntry(def, state),
        planAllowed: plan.sold,
        stopped: stopsActive && installed && !plan.sold,
        installed,
        installationStatus: rows.some((row) => row.status === 'installed') ? 'installed' : (rows[0]?.status ?? null),
        installationId: (rows.find((row) => row.instance_key === 'default') ?? rows[0])?.id ?? null,
        state: pluginStateOf({
          accounts,
          blocked: blockedReason,
          planStopped: isStoppedByPlan(def, plan, stopsActive),
          // A store is set up on the shop's own site: a row of ours left from
          // a removed store does not mean a set-up is under way.
          started: installed && def.category !== 'commerce',
        }),
        blockedReason,
        accounts,
        readsHeld: accounts.length > 0 && def.category === 'commerce' && !providerProfile(def.id).catalogSync && !platformAllowsLiveReads(state),
        planKeys: planKeysOf(def),
      };
    }),
  );

  return items.sort((a, b) => Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
}

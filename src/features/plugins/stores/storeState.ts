/**
 * What a connected store's row says to its owner: its health in a word, what
 * has to be put right, and how far the copy of its products is.
 */
import type { Tone } from '@/features/calls/callCenterUi';
import { pluginErrorKeyOf } from '../../../../shared/plugins/errorCodes';
import { latestTime, storeProblemOf } from '../../../../shared/plugins/state';
import type { StoreConnection } from './api';

const HEALTH_TONES = {
  connected: 'success',
  degraded: 'warning',
  reconnecting: 'info',
  authentication_error: 'danger',
  plugin_outdated: 'danger',
  protocol_mismatch: 'danger',
  stale_origin: 'danger',
  offline: 'danger',
  disconnected: 'neutral',
} satisfies Record<string, Tone>;

/** Its name (plugins.stores.health.*) and colour. A word this panel does not know yet reads as "needs attention". */
export function healthLook(store: StoreConnection): { health: keyof typeof HEALTH_TONES; tone: Tone } {
  const health = store.health in HEALTH_TONES ? (store.health as keyof typeof HEALTH_TONES) : 'degraded';
  return { health, tone: HEALTH_TONES[health] };
}

/**
 * The code of what the owner has to put right (shared/plugins/errorCodes.ts),
 * or null while the store answers. "Unreachable" and "needs attention" say
 * little on their own: there, the last error says why.
 */
export function storeProblem(store: StoreConnection): string | null {
  const { health, last_error_code: lastError } = store;
  if (health === 'connected' || health === 'reconnecting') return null;
  if ((health === 'offline' || health === 'degraded') && pluginErrorKeyOf(lastError)) return lastError;
  return store.problem ?? storeProblemOf(health);
}

/** Our plugin on the store has to be updated: a newer one is out, or the store's is too old to be read. */
export function needsUpdate(store: StoreConnection): boolean {
  if (store.outdated) return true;
  const problem = pluginErrorKeyOf(storeProblem(store));
  return problem === 'store_plugin_outdated' || problem === 'store_protocol_mismatch';
}

/** WooCommerce's products are copied to us; the other two are read when a visitor asks. */
export const copiesProducts = (provider: string): boolean => provider === 'woocommerce';

export const isCopying = ({ sync }: StoreConnection): boolean => sync?.status === 'queued' || sync?.status === 'running';

/** The assistant cannot answer about products yet: the first copy is on its way. */
export function awaitsFirstCopy(store: StoreConnection): boolean {
  return copiesProducts(store.provider_type)
    && store.catalog_ready === false
    && !store.paused
    && store.sync?.status !== 'failed'
    && storeProblem(store) === null;
}

/** Something is under way that ends by itself: the page looks again until it has. */
export function isUnderWay(store: StoreConnection): boolean {
  return !store.paused && (store.health === 'reconnecting' || isCopying(store) || awaitsFirstCopy(store));
}

/** When the state on the page was last seen to be true, by any contact with the store. */
export function lastCheckOf(store: StoreConnection): string | null {
  return latestTime(store.last_health_check_at, store.last_success_at, store.last_error_at, store.last_seen_at);
}

/** An address without its protocol, for where a name is wanted: `shop.example.com`, `example.com/billing`. */
export const shortAddress = (address: string): string => address.replace(/^https?:\/\//i, '').replace(/\/+$/, '');

/** Only WHMCS tells us its company's name; the others go by their address. */
export const storeName = (store: StoreConnection): string => store.store_name || shortAddress(store.store_id);

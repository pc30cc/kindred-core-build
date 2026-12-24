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
  unanswered: 'info',
  authentication_error: 'danger',
  plugin_outdated: 'danger',
  protocol_mismatch: 'danger',
  stale_origin: 'danger',
  offline: 'danger',
  plugin_inactive: 'danger',
  disconnected: 'neutral',
} satisfies Record<string, Tone>;

/**
 * Its name (plugins.stores.health.*) and colour. `degraded` with nothing to
 * put right is one answer that did not come, which passes by itself. `offline`
 * is also a site that did answer, without our plugin: it is not out of reach.
 * A word this panel does not know yet reads as "needs attention".
 */
export function healthLook(store: StoreConnection): { health: keyof typeof HEALTH_TONES; tone: Tone } {
  const known = store.health in HEALTH_TONES ? (store.health as keyof typeof HEALTH_TONES) : 'degraded';
  const problem = storeProblem(store);
  const health = store.health === 'degraded' && !problem ? 'unanswered'
    : pluginErrorKeyOf(problem) === 'store_plugin_inactive' ? 'plugin_inactive'
    : known;
  return { health, tone: HEALTH_TONES[health] };
}

/** The code of what the owner has to put right (shared/plugins/errorCodes.ts), or null. */
export function storeProblem(store: StoreConnection): string | null {
  return storeProblemOf(store.health, store.last_error_code) ?? store.problem ?? null;
}

/** Our plugin on the store has to be updated: a newer one is out, or the store's is too old to be read. */
export function needsUpdate(store: StoreConnection): boolean {
  if (store.outdated) return true;
  const problem = pluginErrorKeyOf(storeProblem(store));
  return problem === 'store_plugin_outdated' || problem === 'store_protocol_mismatch';
}

/** WooCommerce's products are copied to us; the other two are read when a visitor asks. */
export const copiesProducts = (provider: string): boolean => provider === 'woocommerce';

/** The last copy did not work out. One that waits for its next try is `queued` with the reason. */
export const copyFailed = ({ sync }: StoreConnection): boolean => sync?.status === 'failed' || (sync?.status === 'queued' && !!sync.error);

export const isCopyDue = ({ sync }: StoreConnection): boolean => sync?.status === 'queued' || sync?.status === 'running';

export const isCopying = (store: StoreConnection): boolean => isCopyDue(store) && !copyFailed(store);

/** Until its products have been copied once, the assistant answers nothing about them. */
const hasNoCopy = (store: StoreConnection): boolean => copiesProducts(store.provider_type) && store.catalog_ready === false;

/** The first copy is on its way. */
export function awaitsFirstCopy(store: StoreConnection): boolean {
  return hasNoCopy(store) && !store.paused && !copyFailed(store) && storeProblem(store) === null;
}

/** Something is under way that ends by itself: the page looks again until it has. */
export function isUnderWay(store: StoreConnection): boolean {
  return !store.paused && (store.health === 'reconnecting' || isCopyDue(store) || awaitsFirstCopy(store));
}

/** When the state on the page was last seen to be true, by any contact with the store. */
export function lastCheckOf(store: StoreConnection): string | null {
  return latestTime(store.last_health_check_at, store.last_success_at, store.last_error_at, store.last_seen_at);
}

/** An address without its protocol, for where a name is wanted: `shop.example.com`, `example.com/billing`. */
export const shortAddress = (address: string): string => address.replace(/^https?:\/\//i, '').replace(/\/+$/, '');

/** Only WHMCS tells us its company's name; the others go by their address. */
export const storeName = (store: StoreConnection): string => store.store_name || shortAddress(store.store_id);

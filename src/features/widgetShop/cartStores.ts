/**
 * What stands between a connected store and "Add to cart" in the chat
 * (docs/visitor-widget/P4.md §5), or a price on its cards: said on Widget →
 * Shopping, the cart's part on the store's own page too. The server decides
 * again on every card.
 */
import type { StoreConnection } from '@/features/plugins/stores/api';
import { storeProblem } from '@/features/plugins/stores/storeState';
import { SHOP_CART_CAPABILITY } from '../../../shared/widgetShop';

/** The first version of our plugin that can add to the store's cart. */
export const CART_SINCE = { woocommerce: '1.3.0', opencart: '1.2.0' } as const;
export type CardStoreProvider = keyof typeof CART_SINCE;
/** Our first WooCommerce plugin that says whether a shop hides a price from its visitors: until then a card has none (server/services/widget/shop/cards.ts). */
export const PRICE_SINCE = '1.3.0';

/** WHMCS sells services: it has no cards. */
export const hasCards = (provider: string): provider is CardStoreProvider => Object.prototype.hasOwnProperty.call(CART_SINCE, provider);

export type CardProblem = 'paused' | 'trouble' | 'products_off';
export type CartState = 'ready' | 'prices_off' | 'off_in_plugin' | 'update' | 'not_released';
export type PriceWait = 'update' | 'not_released';

/** Why this store's products are not shown as cards now, or null. */
export function cardProblem(store: StoreConnection): CardProblem | null {
  if (store.paused) return 'paused';
  if (store.permissions?.products === false) return 'products_off';
  return storeProblem(store) ? 'trouble' : null;
}

/** `a` is an older version than `b`; false when one of them cannot be read. */
function older(a: string | null | undefined, b: string): boolean {
  const read = (v: string) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
  const [x, y] = [read(a ?? ''), read(b)];
  if (!x || !y) return false;
  const at = x.findIndex((n, i) => n !== y[i]);
  return at >= 0 && x[at] < y[at];
}

/** An update is asked for only once there is one that has what is missing. */
const waitsFor = (store: StoreConnection, since: string): PriceWait =>
  store.latest_version && !older(store.latest_version, since) ? 'update' : 'not_released';

/** What this store's cards wait for to have a price, or null: they have one, the workspace keeps it from the assistant, or there are no cards now. */
export function priceWait(store: StoreConnection): PriceWait | null {
  if (cardProblem(store) || store.permissions?.prices === false) return null;
  return store.provider_type === 'woocommerce' && older(store.connector_version, PRICE_SINCE) ? waitsFor(store, PRICE_SINCE) : null;
}

export function cartState(store: StoreConnection): CartState {
  if (store.permissions?.prices === false) return 'prices_off';
  if (store.capabilities?.includes(SHOP_CART_CAPABILITY)) return 'ready';
  const since = hasCards(store.provider_type) ? CART_SINCE[store.provider_type] : '';
  return older(store.connector_version, since) ? waitsFor(store, since) : 'off_in_plugin';
}

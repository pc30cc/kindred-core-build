/**
 * What the owner lets the AI assistant read in a store, switch by switch. The
 * store's page and the page where a connection is approved show the same rows;
 * their names and sentences are plugins.<provider>.permissions.<key>(Hint).
 */
import { WHMCS_CONNECTION_PERMISSIONS, WHMCS_DEFAULT_PERMISSIONS } from '../../../../shared/commerce/whmcs';
import type { StoreFeatures, StoreProvider } from './api';

export type Permissions = Record<string, boolean>;

/** Its sentence is plugins.stores.permissions.partly.<part>: what the assistant does not find without it. */
type OrderPart = keyof typeof ORDER_PARTS;

export interface StorePermission {
  key: string;
  /**
   * The stored keys the switch sets: its own first. An order is read by
   * number or from the customer's history, each behind a key of its own, and
   * neither without `orders`.
   */
  stored: readonly string[];
  /**
   * Those of them that are asked for one by one, each with what it needs of
   * the plan: the row can be on while a part of it answers nothing.
   */
  parts?: Readonly<Partial<Record<OrderPart, keyof StoreFeatures>>>;
  /** What counts until the owner chooses. */
  unset: boolean;
  /** What the plan needs beside the store module: any one of these. */
  plan: readonly (keyof StoreFeatures)[];
  /** Without this one it answers nothing. */
  needs?: string;
}

const row = (key: string, rest: Partial<StorePermission> = {}): StorePermission => ({ key, stored: [key], unset: false, plan: [], ...rest });

const ORDER_KEYS = ['orders', 'order_status', 'customer_history'] as const;
/** An order by its number, and the customer's latest one. */
const ORDER_PARTS = { order_status: 'orders', customer_history: 'customer_history' } as const;

const SHOP: readonly StorePermission[] = [row('products'), row('prices', { unset: true }), row('stock')];
const TRACKING = row('tracking', { plan: ['orders'], needs: 'orders' });

export const STORE_PERMISSIONS: Record<StoreProvider, readonly StorePermission[]> = {
  woocommerce: [...SHOP, row('orders', { stored: ORDER_KEYS, parts: ORDER_PARTS, plan: Object.values(ORDER_PARTS) }), TRACKING],
  opencart: [...SHOP, row('reviews', { unset: true }), row('orders', { stored: ORDER_KEYS, plan: ['orders'] }), TRACKING],
  whmcs: WHMCS_CONNECTION_PERMISSIONS.map((key) =>
    row(key, {
      unset: WHMCS_DEFAULT_PERMISSIONS[key],
      plan: key === 'orders' ? ['orders'] : ['services', 'domains', 'invoices', 'tickets'].includes(key) ? ['customer_history'] : [],
    }),
  ),
};

/** Every stored key of these rows, with what counts for one that was never set. */
export function permissionsOf(rows: readonly StorePermission[], stored: Permissions | null | undefined): Permissions {
  return Object.fromEntries(
    rows.flatMap(({ stored: keys, unset }) => keys.map((key) => [key, typeof stored?.[key] === 'boolean' ? stored[key] : unset])),
  );
}

/** The parts of a row, and which of them answer: the owner and the plan both have to allow one. */
function partsOf({ parts = {} }: StorePermission, permissions: Permissions, features: StoreFeatures) {
  return (Object.keys(parts) as OrderPart[]).map((part) => {
    const inPlan = features[parts[part]];
    return { part, inPlan, answers: inPlan && permissions[part] };
  });
}

/** Allowed, and it answers something: a row of which no part does is off, whatever its own key says. */
export function isAllowed(row: StorePermission, permissions: Permissions, features: StoreFeatures): boolean {
  const parts = partsOf(row, permissions, features);
  return permissions[row.key] && (parts.length === 0 || parts.some(({ answers }) => answers));
}

export function allow({ stored }: StorePermission, permissions: Permissions, allowed: boolean): Permissions {
  return { ...permissions, ...Object.fromEntries(stored.map((key) => [key, allowed])) };
}

/** Whether the plan has what this row needs. */
export const isInPlan = ({ plan }: StorePermission, features: StoreFeatures): boolean =>
  plan.length === 0 || plan.some((feature) => features[feature]);

/** The part of an allowed row that answers nothing: the plan does not have it, or else the owner switched it off. */
export const missingPart = (row: StorePermission, permissions: Permissions, features: StoreFeatures) =>
  partsOf(row, permissions, features).find(({ answers }) => !answers);

/** What a shop is connected with unless its owner decides otherwise on the approve page: what any visitor can see there too. */
export const startingPermissions = (provider: StoreProvider): Permissions =>
  permissionsOf(STORE_PERMISSIONS[provider], { products: true, prices: true, stock: true });

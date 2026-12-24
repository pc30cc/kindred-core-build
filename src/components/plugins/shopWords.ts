/**
 * What the shop panels (WooCommerce, OpenCart, WHMCS) say about a connection
 * instead of the server's codes: the capabilities a store reports, and what is
 * wrong with a connection that is not healthy.
 */
import type { TranslationKey } from '@/i18n';

type T = (key: TranslationKey) => string;

/** The answer of POST /commerce/connections/:id/test. */
export interface ShopCheck {
  ok: boolean;
  health: string;
  lastErrorCode: string | null;
  checkedAt: string;
}

const CAPABILITIES = [
  'products.read', 'availability.read', 'reviews.read', 'orders.read', 'tracking.read', 'returns.read', 'customer_context',
] as const;
export type ShopCapability = (typeof CAPABILITIES)[number];

export function capabilityLabel(t: T, capability: ShopCapability): string {
  return t(`plugins.shop.capabilities.${capability.replace('.', '_')}` as TranslationKey);
}

const ERRORS = [
  'commerce_permission_denied', 'commerce_live_unavailable', 'commerce_timeout', 'commerce_invalid_response',
  'connector_outdated', 'protocol_mismatch', 'schema_unsupported', 'rate_limited',
];

export function shopErrorText(t: T, code: string | null): string {
  return t(`plugins.shop.errors.${code && ERRORS.includes(code) ? code : 'other'}` as TranslationKey);
}

/** What a check found. Two states say it themselves and may leave an older code beside them. */
export function shopCheckText(t: T, check: Pick<ShopCheck, 'health' | 'lastErrorCode'>): string {
  if (check.health === 'stale_origin') return t('plugins.shop.errors.stale_origin');
  if (check.health === 'protocol_mismatch') return shopErrorText(t, 'protocol_mismatch');
  if (check.health === 'authentication_error') return shopErrorText(t, 'commerce_permission_denied');
  return shopErrorText(t, check.lastErrorCode);
}

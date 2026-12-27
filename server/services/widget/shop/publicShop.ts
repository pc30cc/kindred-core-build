/**
 * What GET /api/widget/config says of shopping in the chat
 * (docs/visitor-widget/P4.md §4): which parts are on, and the words the cards
 * need. The whole key is absent while neither product cards nor coupons are
 * on; no product, no store and no coupon is ever in it.
 */
import { shopParts, SHOP_PARTS_OFF, type ShopParts } from '../../../../shared/widgetShop.js';
import type { ShopWordKey } from '../../../../shared/widgetShopWords.js';
import type { WidgetEntitlements } from '../entitlements.js';
import { visitorShopWords } from '../visitorWords.js';

export interface PublicShopConfig extends ShopParts {
  words: Record<ShopWordKey, string>;
  styleUrl: string | null;
}

/** The parts that are on for visitors: nothing while the plan cannot be read or the chat is off. */
export function visitorShopParts(entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined, settings: Readonly<Record<string, unknown>> | null | undefined): ShopParts {
  return settings?.chat_enabled === false ? SHOP_PARTS_OFF : shopParts(entitlements?.features, settings);
}

export function publicShopConfig(input: {
  entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined;
  settings: Readonly<Record<string, unknown>> | null | undefined;
  language: string;
  styleUrl: string | null;
}): PublicShopConfig | null {
  const parts = visitorShopParts(input.entitlements, input.settings);
  return parts.products || parts.coupons ? { ...parts, words: visitorShopWords(input.language).words, styleUrl: input.styleUrl } : null;
}

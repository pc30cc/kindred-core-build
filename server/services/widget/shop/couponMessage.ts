/**
 * An operator sends one of the workspace's coupons (docs/visitor-widget/P4.md
 * §4.6): an ordinary message that says the offer and its terms, for every
 * reader that draws no card (the phone apps, mail, an older widget), and names
 * the coupon by its id. The code is in neither: the card reads it when it is
 * looked at.
 *
 * POST /api/conversations/send-message { coupon_id } writes it, with everything
 * a send does.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { WIDGET_COUPONS_KEY } from '../../../../shared/visitorWidgetPlanKeys.js';
import { couponState, shopMeta, SHOP_META_KEY, type ShopMeta } from '../../../../shared/widgetShop.js';
import { getPlatformAllowedLocales } from '../../platformRegion.js';
import { readTranslationSettings, visitorLanguageOf } from '../../translation/settings.js';
import { getWorkspaceWidgetSnapshot, widgetLocaleFor, type WorkspaceWidgetSnapshot } from '../configSnapshot.js';
import { visitorShopWords } from '../visitorWords.js';
import { couponTexts } from './coupon.js';
import { readCoupon } from './coupons.js';
import { visitorShopParts } from './publicShop.js';

export interface CouponMessage { body: string; metadata: { [SHOP_META_KEY]: ShopMeta } }

/** The language of the conversation: the visitor's as it is known there, else the widget's. */
async function conversationLanguage(config: ServerConfig, conversationId: string, snap: WorkspaceWidgetSnapshot): Promise<string> {
  // Before 449b, or while it cannot be read, nothing was chosen or detected.
  const kept = await readTranslationSettings(config, conversationId).catch(() => null);
  const { language } = await visitorLanguageOf(config, conversationId, kept);
  return language ?? widgetLocaleFor((snap.settings ?? {}) as { widget_language?: string | null; locale?: string | null }, null, await getPlatformAllowedLocales(config));
}

/** The coupon as a message of that conversation, or why not. Throws when unreadable. */
export async function couponMessageFor(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, conversationId: string, couponId: string,
): Promise<{ message: CouponMessage } | { refused: { status: number; body: Record<string, unknown> } }> {
  const [coupon, snap] = await Promise.all([readCoupon(sb, workspaceId, couponId), getWorkspaceWidgetSnapshot(config, workspaceId)]);
  if (!visitorShopParts(snap.entitlements, snap.settings).coupons) {
    if (snap.widgetRowUnreadable || !snap.entitlements || (snap.entitlements.degraded && !snap.entitlements.features[WIDGET_COUPONS_KEY])) {
      return { refused: { status: 503, body: { error: 'entitlements_unavailable', retryable: true } } };
    }
    return snap.entitlements.features[WIDGET_COUPONS_KEY]
      // The plan has them and the workspace turned them off: no visitor would see the card.
      ? { refused: { status: 409, body: { error: 'coupon_not_active' } } }
      : { refused: { status: 403, body: { error: 'plan_upgrade_required', denied: [WIDGET_COUPONS_KEY] } } };
  }
  if (!coupon) return { refused: { status: 404, body: { error: 'coupon_not_found' } } };
  const shop = shopMeta({ couponId: coupon.id });
  if (!shop || couponState(coupon, Date.now()) !== 'on') return { refused: { status: 409, body: { error: 'coupon_not_active' } } };
  const language = await conversationLanguage(config, conversationId, snap);
  const { title, terms } = await couponTexts(config, workspaceId, coupon, language);
  return { message: { body: [`${visitorShopWords(language).words.coupon}: ${title}`, terms].filter(Boolean).join('\n'), metadata: { [SHOP_META_KEY]: shop } } };
}

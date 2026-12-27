/**
 * The coupon a message names, as its visitor may use it now
 * (docs/visitor-widget/P4.md §4.4): the code leaves the server only here and in
 * the panel. Whatever keeps it from being used, an offer that never was
 * included, reads the same: ended. Only one that is on at another of the
 * workspace's stores says so: it is true there.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { couponState, type ShopCouponAnswer, type WorkspaceCoupon } from '../../../../shared/widgetShop.js';
import { publishedItemTexts } from '../../contentTranslation/resolve.js';
import { originOf } from './cards.js';
import { readCoupon } from './coupons.js';

export const COUPON_KIND = 'shop_coupon';

/** Whether it may be used on that page now. */
export const isCouponOn = (coupon: WorkspaceCoupon, pageOrigin: string | null | undefined, now = Date.now()): boolean =>
  couponState(coupon, now) === 'on' && (coupon.store_origin === null || coupon.store_origin === originOf(pageOrigin));

/** Its texts in the language they are read in: the published translations, read now, else its own words. */
export async function couponTexts(config: ServerConfig, workspaceId: string, coupon: WorkspaceCoupon, language: string): Promise<Pick<WorkspaceCoupon, 'title' | 'terms' | 'success'>> {
  const texts = await publishedItemTexts(config, { workspaceId, language, kind: COUPON_KIND, itemIds: [coupon.id] });
  const read = (field: 'title' | 'terms' | 'success') => texts.text(COUPON_KIND, coupon.id, field, coupon[field]);
  return { title: read('title'), terms: read('terms'), success: read('success') };
}

export async function visitorCoupon(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, couponId: string, page: string | null, language: () => Promise<string>,
): Promise<ShopCouponAnswer> {
  const coupon = await readCoupon(sb, workspaceId, couponId);
  if (!coupon || couponState(coupon, Date.now()) !== 'on') return { state: 'ended' };
  if (coupon.store_origin !== null && !isCouponOn(coupon, page)) return { state: 'elsewhere', store: new URL(coupon.store_origin).host };
  return { state: 'on', code: coupon.code, ...await couponTexts(config, workspaceId, coupon, await language()), ends_at: coupon.ends_at };
}


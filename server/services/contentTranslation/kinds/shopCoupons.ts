/**
 * What a coupon card says besides its code: the title, the terms and the word
 * after copying. A translation made for older terms is never shown
 * (`whenOutdated: 'original'`): it could promise what the coupon does not give.
 */
import { getServiceClient } from '../../../supabase.js';
import { SHOP_LIMITS } from '../../../../shared/widgetShop.js';
import { readCoupons } from '../../widget/shop/coupons.js';
import { registerContentKind } from '../registry.js';

registerContentKind({
  id: 'shop_coupon',
  screen: () => 'widget?tab=shop',
  async list({ config, workspaceId, itemId }) {
    const coupons = (await readCoupons(getServiceClient(config), workspaceId)).filter((coupon) => !itemId || coupon.id === itemId);
    return {
      texts: coupons.flatMap((coupon) => ([
        ['title', coupon.title, SHOP_LIMITS.couponTitle, 'label', 'couponTitle'],
        ['terms', coupon.terms, SHOP_LIMITS.couponTerms, 'text', 'couponTerms'],
        ['success', coupon.success, SHOP_LIMITS.couponSuccess, 'label', 'couponSuccess'],
      ] as const).flatMap(([field, source, max, format, key]) => (source
        ? [{ itemId: coupon.id, field, source, max, format, label: { key: `contentTranslation.fields.${key}`, params: { name: coupon.title } } }] : []))),
    };
  },
});

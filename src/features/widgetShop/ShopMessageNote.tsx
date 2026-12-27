/**
 * Under a message in the Inbox: which cards the visitor sees with it. Only
 * what the message itself names (shared/widgetShop.ts, `metadata.shop`):
 * neither the store nor the coupon is asked again, so no price is shown that
 * may have changed since.
 */
import { LayoutGrid, TicketPercent } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { isolateBidi } from '@/lib/bidi';
import { readShopMeta } from '../../../shared/widgetShop';
import type { SendableCoupon } from './api';
import { shopWords } from './words';

export function ShopMessageNote({ metadata, coupons }: {
  metadata: unknown;
  /** Those the page has read for its menu: a message keeps a coupon's id only. */
  coupons: readonly SendableCoupon[] | undefined;
}) {
  const { t, locale } = useTranslation();
  const w = shopWords(t, locale);
  const shop = readShopMeta(metadata);
  if (!shop) return null;
  const title = shop.coupon && coupons?.find((coupon) => coupon.id === shop.coupon!.id)?.title;
  return (
    <div data-shop-note className="mt-2 space-y-1.5 border-t border-foreground/10 pt-2 text-[12px] leading-relaxed text-muted-foreground">
      {shop.products && (
        <div>
          <p className="flex items-center gap-1.5"><LayoutGrid className="h-3.5 w-3.5 shrink-0" aria-hidden />{w('inbox.products')}</p>
          <ul className="mt-1 flex flex-wrap gap-1">
            {shop.products.items.map((item) => (
              <li key={item.id} dir="auto" data-latin-digits="" className="max-w-full rounded-md border border-border/60 bg-background/70 px-2 py-0.5 text-foreground [overflow-wrap:anywhere]">{item.name}</li>
            ))}
          </ul>
        </div>
      )}
      {shop.coupon && (
        <p className="flex items-start gap-1.5"><TicketPercent className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden /><span>{title ? w('inbox.couponNamed', { name: isolateBidi(title) }) : w('inbox.coupon')}</span></p>
      )}
    </div>
  );
}

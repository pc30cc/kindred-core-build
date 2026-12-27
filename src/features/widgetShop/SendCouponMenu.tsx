/** Inbox, a conversation of the website's chat: one of the workspace's discount codes is sent to the visitor, at once. */
import { useRef } from 'react';
import { TicketPercent } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDate } from '@/lib/date';
import { newClientMessageId } from '@/lib/conversations-api';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import type { SendableCoupon } from './api';
import { shopWords } from './words';

export function SendCouponMenu({ coupons, conversationId, disabled, onSend }: {
  /** Those a visitor could use now; nothing is shown without one. */
  coupons: readonly SendableCoupon[] | undefined;
  conversationId: string;
  disabled: boolean;
  /** Answers whether it went out. The same key for the same coupon until it did: it is sent once. */
  onSend: (coupon: SendableCoupon, clientMessageId: string) => Promise<boolean>;
}) {
  const { t, locale } = useTranslation();
  const w = shopWords(t, locale);
  const failed = useRef(new Map<string, string>());
  if (!coupons?.length) return null;

  const send = async (coupon: SendableCoupon) => {
    const what = `${conversationId}/${coupon.id}`;
    const key = failed.current.get(what) ?? newClientMessageId();
    failed.current.set(what, key);
    if (await onSend(coupon, key)) failed.current.delete(what);
  };

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button" data-send-coupon disabled={disabled}
          className="h-9 w-9 flex items-center justify-center rounded-lg text-muted-foreground hover:text-foreground hover:bg-secondary transition-colors shrink-0 self-center disabled:opacity-40 disabled:cursor-not-allowed"
          title={w('inbox.send')} aria-label={w('inbox.send')}
        >
          <TicketPercent className="w-[18px] h-[18px]" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="max-h-[min(20rem,var(--radix-dropdown-menu-content-available-height))] w-64 overflow-y-auto">
        <DropdownMenuLabel className="space-y-0.5">
          <span className="block text-xs">{w('inbox.menu')}</span>
          <span className="block text-[11px] font-normal text-muted-foreground">{w('inbox.hint')}</span>
        </DropdownMenuLabel>
        {coupons.map((coupon) => (
          <DropdownMenuItem key={coupon.id} data-send-coupon-id={coupon.id} disabled={disabled} onSelect={() => void send(coupon)}>
            <span className="min-w-0 flex-1">
              <span dir="auto" className="block truncate text-start">{coupon.title}</span>
              <span className="flex flex-wrap gap-x-2 text-[11px] text-muted-foreground">
                <bdi dir="ltr" data-latin-digits="" className="break-all font-mono">{coupon.code}</bdi>
                {coupon.store && <span>{w('inbox.store', { store: `\u2068${coupon.store}\u2069` })}</span>}
                {coupon.ends_at && <span>{w('inbox.until', { date: formatDate(coupon.ends_at, undefined, locale) })}</span>}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

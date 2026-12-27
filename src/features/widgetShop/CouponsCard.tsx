/** Widget → Shopping: the workspace's coupons, what is offered of each now, and the way into the editor. */
import { useEffect, useRef, useState } from 'react';
import { Info, Pencil, Plus, TicketPercent, Trash2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { isolateBidi } from '@/lib/bidi';
import { formatDateTime } from '@/lib/date';
import { toast } from '@/hooks/use-toast';
import { TranslateLink } from '@/features/contentTranslation/TranslateLink';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SkeletonCard } from '@/components/common/Skeletons';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { couponState, SHOP_LIMITS, type WorkspaceCoupon } from '../../../shared/widgetShop';
import { couponInputOf } from './api';
import { CouponEditor } from './CouponEditor';
import { useCouponChanges, useCoupons } from './useCoupons';
import { couponErrorWords, shopWords } from './words';

export function CouponsCard({ workspaceId, planned, on, timeZone }: {
  workspaceId: string;
  planned: boolean;
  /** The workspace's switch of the discount codes. */
  on: boolean;
  timeZone: string;
}) {
  const { t, dir, locale } = useTranslation();
  const w = shopWords(t, locale);
  const read = useCoupons(workspaceId);
  const { save, remove } = useCouponChanges(workspaceId);
  const editor = useEditorTarget();
  const [asking, setAsking] = useState<WorkspaceCoupon | null>(null);

  if (!read.data) return read.isError ? <LoadFailed title={w('coupons.loadFailed')} onRetry={read.refetch} /> : <SkeletonCard lines={3} />;
  const { coupons, stores } = read.data;
  if (!planned && !coupons.length) return null;

  const now = Date.now();
  const when = (iso: string) => formatDateTime(iso, { dateStyle: 'medium', timeStyle: 'short', timeZone }, locale);
  const failed = (err: unknown) => toast({ title: w('errors.title'), description: couponErrorWords(t, w, err), variant: 'destructive' });
  const full = coupons.length >= SHOP_LIMITS.coupons;

  const row = (coupon: WorkspaceCoupon) => {
    const name = isolateBidi(coupon.title);
    const state = couponState(coupon, now);
    const saving = save.isPending && !!save.variables && 'update' in save.variables && save.variables.update.id === coupon.id;
    const store = coupon.store_origin && (stores.find((s) => s.origin === coupon.store_origin)?.name || coupon.store_origin.replace(/^https?:\/\//i, ''));
    return (
      <li key={coupon.id} data-coupon={coupon.id} data-coupon-state={state} className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg border border-border/70 p-3">
        <div className="min-w-0 flex-1 basis-52 space-y-1">
          <p dir="auto" className="truncate text-start text-sm font-medium">{coupon.title}</p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
            <Badge variant={state === 'on' && planned && on ? 'default' : 'secondary'} className="text-[10px]">{w(`coupons.states.${state}`)}</Badge>
            <bdi dir="ltr" data-latin-digits="" className="break-all rounded bg-muted px-1.5 py-0.5 font-mono text-foreground">{coupon.code}</bdi>
            {coupon.starts_at && state === 'scheduled' && <span>{w('coupons.from', { date: when(coupon.starts_at) })}</span>}
            {coupon.ends_at && <span>{w('coupons.until', { date: when(coupon.ends_at) })}</span>}
            {store && <span>{w('coupons.onlyAt', { store: isolateBidi(store) })}</span>}
          </div>
        </div>
        {planned && <TranslateLink kind="shop_coupon" item={coupon.id} />}
        <div className="flex items-center gap-1">
          <Switch
            checked={coupon.enabled} disabled={saving || (!planned && !coupon.enabled)} aria-label={w('coupons.switch', { name })} className="me-1"
            onCheckedChange={(enabled) => save.mutate({ update: coupon, to: { ...couponInputOf(coupon), enabled } }, { onError: failed })}
          />
          <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" aria-label={w('coupons.editNamed', { name })} onClick={() => editor.show(coupon)}>
            <Pencil className="me-1 h-3.5 w-3.5" aria-hidden />{w('coupons.edit')}
          </Button>
          <Button type="button" variant="ghost" size="icon" className="h-11 w-11 sm:h-8 sm:w-8" aria-label={w('coupons.removeNamed', { name })} title={w('coupons.remove')} onClick={() => setAsking(coupon)}>
            <Trash2 className="h-4 w-4" aria-hidden />
          </Button>
        </div>
      </li>
    );
  };

  return (
    <Card className="card-elevated" data-shop-coupons>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base"><TicketPercent className="h-4 w-4 text-primary" aria-hidden />{w('coupons.title')}</CardTitle>
        <CardDescription>{planned ? w('coupons.description', { max: SHOP_LIMITS.coupons }) : w('coupons.lockedNote')}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {planned && !on && coupons.length > 0 && (
          <p data-coupons-part-off className="flex items-start gap-2 rounded-lg bg-muted/50 p-2.5 text-xs text-muted-foreground"><Info className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />{w('coupons.partOff')}</p>
        )}
        {coupons.length > 0 ? <ul aria-label={w('coupons.label')} className="space-y-2">{coupons.map(row)}</ul> : <p className="text-xs text-muted-foreground">{w('coupons.empty')}</p>}
        {planned && (full ? <p className="text-[11px] text-muted-foreground">{w('coupons.full', { max: SHOP_LIMITS.coupons })}</p> : (
          <Button type="button" size="sm" className="h-11 sm:h-9" data-new-coupon onClick={() => editor.show(null)}><Plus className="me-1 h-3.5 w-3.5" aria-hidden />{w('coupons.add')}</Button>
        ))}
      </CardContent>

      {editor.target && (
        <CouponEditor
          key={editor.target.coupon?.id ?? 'new'} workspaceId={workspaceId} coupon={editor.target.coupon} stores={stores} planned={planned} timeZone={timeZone} onClose={editor.hide}
        />
      )}

      <AlertDialog open={!!asking} onOpenChange={(open) => { if (!open) setAsking(null); }}>
        {asking && (
          <AlertDialogContent dir={dir}>
            <AlertDialogHeader>
              <AlertDialogTitle>{w('remove.title', { name: isolateBidi(asking.title) })}</AlertDialogTitle>
              <AlertDialogDescription>{w('remove.body')}</AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel>{w('remove.cancel')}</AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                onClick={() => remove.mutate(asking.id, {
                  onSuccess: () => toast({ title: w('remove.done') }),
                  // Somebody else deleted it first: that is what was asked for.
                  onError: (err) => { if (!(err instanceof AiAgentApiError && err.status === 404)) failed(err); },
                })}
              >
                {w('remove.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        )}
      </AlertDialog>
    </Card>
  );
}

/** The coupon being edited, as it was when it was opened: a list read again never replaces what is being typed. */
function useEditorTarget() {
  const [target, setTarget] = useState<{ coupon: WorkspaceCoupon | null } | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const show = (coupon: WorkspaceCoupon | null) => {
    opener.current = document.activeElement as HTMLElement | null;
    setTarget({ coupon });
  };
  // Opened by a state, not by a trigger of the dialog's: the focus goes back to the button it was opened with.
  useEffect(() => {
    if (!target) requestAnimationFrame(() => opener.current?.isConnected && opener.current.focus());
  }, [target]);
  return { target, show, hide: () => setTarget(null) };
}

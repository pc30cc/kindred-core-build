/**
 * Widget → Shopping (docs/visitor-widget/P4.md §7.2): the three switches, the
 * stores behind the cards, and the coupons. What the plan lacks is said once
 * with the way to the plans; what is stored of it stays visible and can be
 * turned off, and coupons stay readable and deletable.
 */
import { useId, useState } from 'react';
import { Info, LayoutGrid, ShoppingBag, ShoppingCart, TicketPercent, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { LockedWidgetFeatures } from '@/components/app/widget/LockedWidgetFeatures';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { capabilityLabel } from '@/lib/capability-i18n';
import type { WidgetSettings } from '@/types/models';
import { SHOP_SWITCHES, type ShopPart, type ShopParts } from '../../../shared/widgetShop';
import { CouponsCard } from './CouponsCard';
import { workspaceTimeZone } from './moment';
import { CardPriceNote, ShopStores } from './ShopStores';
import { shopWords } from './words';

const PARTS = Object.keys(SHOP_SWITCHES) as ShopPart[];
const ICONS: Record<ShopPart, LucideIcon> = { products: LayoutGrid, cart: ShoppingCart, coupons: TicketPercent };
/** What the product cards cannot be without, beside their own key. */
const CARDS_NEED = ['commerce', 'commerce_catalog', 'ai_assistant'] as const;

export function WidgetShopSection({ workspaceId, settings, planned, includes, onSave }: {
  workspaceId: string | undefined;
  /** As the server holds them. */
  settings: Partial<WidgetSettings>;
  planned: ShopParts;
  /** Another module or feature of the plan. */
  includes: (key: string) => boolean;
  /** Resolves false when it was refused, which it has told already. */
  onSave: (patch: Partial<WidgetSettings>) => Promise<boolean>;
}) {
  const { t, dir, locale } = useTranslation();
  const w = shopWords(t, locale);
  const id = useId();
  const [saving, setSaving] = useState<ShopPart | null>(null);
  if (!workspaceId) return null;
  const stored = (part: ShopPart) => settings[SHOP_SWITCHES[part].column] === true;

  // Before migration 463 the page works as before; this part says it is on its way.
  if (typeof settings[SHOP_SWITCHES.products.column] !== 'boolean') {
    return (
      <Card className="card-elevated" dir={dir} data-shop-updating>
        <CardContent className="flex items-start gap-2 p-4 text-sm text-muted-foreground"><Info className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />{w('updating')}</CardContent>
      </Card>
    );
  }

  const change = async (part: ShopPart, on: boolean) => {
    setSaving(part);
    try {
      await onSave({ [SHOP_SWITCHES[part].column]: on } as Partial<WidgetSettings>);
    } finally {
      setSaving(null);
    }
  };
  const notes = (part: ShopPart): string[] => {
    if (!planned[part]) return [w(stored(part) ? 'parts.lockedKept' : 'parts.locked')];
    if (part === 'cart') return stored('products') && planned.products ? [] : [w('parts.cartNeedsCards')];
    if (part === 'coupons') return includes('ai_assistant') ? [] : [w('parts.couponsTeamOnly')];
    const missing = CARDS_NEED.filter((key) => !includes(key));
    return missing.length ? [w('parts.needs', { features: missing.map((key) => capabilityLabel(key, locale)).join(locale === 'fa' ? '، ' : ', ') })] : [];
  };
  const shown = PARTS.filter((part) => planned[part] || stored(part));

  return (
    <div dir={dir} className="space-y-4" data-widget-shop>
      <LockedWidgetFeatures keys={PARTS.filter((part) => !planned[part]).map((part) => SHOP_SWITCHES[part].planKey)} />
      {shown.length > 0 && (
        <Card className="card-elevated">
          <CardHeader className="pb-3">
            <CardTitle className="flex items-center gap-2 text-base"><ShoppingBag className="h-4 w-4 text-primary" aria-hidden />{w('title')}</CardTitle>
            <CardDescription>{w('description')}</CardDescription>
          </CardHeader>
          <CardContent className="divide-y divide-border">
            {shown.map((part) => {
              const Icon = ICONS[part];
              // On without what it needs, it can still be turned off.
              const canTurnOn = planned[part] && (part !== 'cart' || (planned.products && stored('products')));
              return (
                <div key={part} data-shop-part={part} className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
                  <div className="flex min-w-0 items-start gap-3">
                    <div className="shrink-0 rounded-lg bg-primary/10 p-2"><Icon className="h-4 w-4 text-primary" aria-hidden /></div>
                    <div className="min-w-0 space-y-0.5">
                      <Label htmlFor={`${id}-${part}`} className="text-sm">{w(`parts.${part}`)}</Label>
                      <div id={`${id}-${part}-says`} className="space-y-0.5 text-xs leading-relaxed text-muted-foreground">
                        <p>{w(`parts.${part}Hint`)}</p>
                        {notes(part).map((note) => <p key={note} data-shop-note className="font-medium text-foreground">{note}</p>)}
                        {part === 'products' && planned.products && <CardPriceNote workspaceId={workspaceId} />}
                      </div>
                    </div>
                  </div>
                  <Switch
                    id={`${id}-${part}`} checked={stored(part)} disabled={saving !== null || (!stored(part) && !canTurnOn)} aria-describedby={`${id}-${part}-says`}
                    onCheckedChange={(on) => void change(part, on)}
                  />
                </div>
              );
            })}
          </CardContent>
        </Card>
      )}
      {planned.products && <ShopStores workspaceId={workspaceId} cartPlanned={planned.cart} />}
      <CouponsCard key={workspaceId} workspaceId={workspaceId} planned={planned.coupons} on={stored('coupons')} timeZone={workspaceTimeZone(settings.business_hours)} />
    </div>
  );
}

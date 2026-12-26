/**
 * Super Admin → Widget settings → Widget templates, last: where "book a time"
 * goes for this brand (GET / PUT /api/admin/widget-booking). It reaches the
 * platform's own widget only; a customer's workspace has its own link
 * (Widget → Appearance). Without one those topics start a conversation. Before
 * migration 449c the card is read only.
 */
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, CalendarClock, Info, Loader2 } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { widgetCatalogEn } from '@/i18n/widgetCatalog';
import { toast } from '@/hooks/use-toast';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Skeleton } from '@/components/ui/skeleton';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { useAdminWidgetBooking, useSaveAdminWidgetBooking } from '@/hooks/useAdminWidgetBooking';
import { parseBookingUrl } from '../../../../shared/widgetBooking';

export function BrandBookingSection() {
  const { t } = useTranslation();
  const { data, isLoading, refetch, isFetching } = useAdminWidgetBooking();
  const save = useSaveAdminWidgetBooking();
  const [draft, setDraft] = useState<string | null>(null);

  // A new answer refills the field only while it holds no unsaved edit.
  const seeded = useRef<string | null>(null);
  useEffect(() => {
    if (!data) return;
    const next = data.bookingUrl ?? '';
    const before = seeded.current;
    seeded.current = next;
    setDraft((current) => (current === null || current === before ? next : current));
  }, [data]);

  const dirty = !!data && draft !== null && draft.trim() !== (data.bookingUrl ?? '');
  useUnsavedChanges(dirty);

  if (isLoading || (data && draft === null)) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm text-muted-foreground">{t('widgetCatalog.booking.admin.loading')}</p>
          <Skeleton className="h-10 w-full rounded-xl" />
        </CardContent>
      </Card>
    );
  }
  if (!data || draft === null) {
    return (
      <Card>
        <CardContent className="space-y-3 p-6">
          <p className="text-sm font-medium text-destructive">{t('widgetCatalog.booking.admin.loadFailed')}</p>
          <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>{t('widgetCatalog.booking.admin.retry')}</Button>
        </CardContent>
      </Card>
    );
  }

  const parsed = parseBookingUrl(draft);
  const wrong = parsed.ok === false;
  const readOnly = !data.ready || save.isPending;
  const onSave = () => {
    if (parsed.ok === false) return;
    save.mutate(parsed.url, {
      onSuccess: (stored) => {
        // The field shows what was stored.
        seeded.current = stored.bookingUrl ?? '';
        setDraft(seeded.current);
        toast({ title: t('widgetCatalog.booking.admin.saved'), description: t('widgetCatalog.booking.admin.savedHint') });
      },
      onError: (err) => {
        const code = Object.prototype.hasOwnProperty.call(widgetCatalogEn.booking.errors, err.message) ? err.message : 'generic';
        toast({
          title: t('widgetCatalog.booking.admin.saveFailed'),
          description: t(`widgetCatalog.booking.errors.${code}` as TranslationKey),
          variant: 'destructive',
        });
      },
    });
  };

  return (
    <div data-brand-booking>
      <AdminPanel
        icon={CalendarClock}
        title={t('widgetCatalog.booking.admin.title')}
        description={t('widgetCatalog.booking.admin.description')}
        footer={(
          <Button onClick={onSave} disabled={readOnly || !dirty || wrong}>
            {save.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {save.isPending ? t('widgetCatalog.booking.admin.saving') : t('widgetCatalog.booking.admin.save')}
          </Button>
        )}
      >
        <div className="space-y-4">
          {!data.ready && (
            <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
              <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" />
              <span>{t('widgetCatalog.booking.admin.migrationNote')}</span>
            </p>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="brand-booking-link" className="text-xs font-medium">{t('widgetCatalog.booking.label')}</Label>
            <Input
              id="brand-booking-link"
              type="url"
              inputMode="url"
              dir="ltr"
              className="text-start"
              value={draft}
              disabled={readOnly}
              placeholder={t('widgetCatalog.booking.placeholder')}
              aria-invalid={wrong || undefined}
              aria-describedby="brand-booking-link-note"
              onChange={(e) => setDraft(e.target.value)}
            />
            <p id="brand-booking-link-note" className={wrong ? 'text-[11px] text-destructive' : 'text-[11px] leading-relaxed text-muted-foreground'}>
              {wrong ? t('widgetCatalog.booking.errors.invalid_booking_url')
                : draft.trim() ? t('widgetCatalog.booking.hint') : t('widgetCatalog.booking.admin.empty')}
            </p>
          </div>
          <p className="flex items-start gap-2 text-xs leading-relaxed text-muted-foreground">
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{t('widgetCatalog.booking.admin.ownOnly')}</span>
          </p>
        </div>
      </AdminPanel>
    </div>
  );
}

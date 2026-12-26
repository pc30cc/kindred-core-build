/**
 * Widget → Appearance, under the quick topics: the workspace's booking link
 * (`widget_settings.booking_url`, migration 449c; shared/widgetBooking.ts),
 * the page every "book a time" topic opens. Shown while a topic uses it. An
 * address that is not one yet stays in the page's draft (WidgetPage). In the
 * platform's own workspace the line also says when the brand's link is used.
 */
import { useTranslation } from '@/i18n';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { parseBookingUrl } from '../../../../shared/widgetBooking';

export interface BookingLinkSettingProps {
  /** As typed or stored; null: none. */
  value: string | null | undefined;
  /** The brand's link, in the platform's own workspace. */
  brandUrl: string | null;
  onChange: (value: string | null) => void;
}

export function BookingLinkSetting({ value, brandUrl, onChange }: BookingLinkSettingProps) {
  const { t } = useTranslation();
  const wrong = !parseBookingUrl(value).ok;
  const note = wrong ? t('widgetCatalog.booking.errors.invalid_booking_url')
    : value ? t('widgetCatalog.booking.hint')
      : brandUrl ? t('widgetCatalog.booking.brandUsed', { host: new URL(brandUrl).host })
        : t('widgetCatalog.booking.empty');
  return (
    <div className="space-y-1.5 rounded-lg border border-border/70 p-3" data-booking-link>
      <Label htmlFor="widget-booking-link" className="text-xs font-medium">{t('widgetCatalog.booking.label')}</Label>
      <Input
        id="widget-booking-link"
        type="url"
        inputMode="url"
        dir="ltr"
        className="h-9 text-start text-xs"
        value={value ?? ''}
        placeholder={t('widgetCatalog.booking.placeholder')}
        aria-invalid={wrong || undefined}
        aria-describedby="widget-booking-link-note"
        onChange={(e) => onChange(e.target.value === '' ? null : e.target.value)}
      />
      <p id="widget-booking-link-note" className={wrong ? 'text-[11px] text-destructive' : 'break-words text-[11px] text-muted-foreground'}>{note}</p>
    </div>
  );
}

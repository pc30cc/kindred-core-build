/**
 * How the analytics reports (web analytics, bots, Brand Radar) write numbers
 * and the names the server sends as keys: in the panel's language, as the
 * charts beside them do (src/themes/art/charts/format.ts), whatever the
 * browser's own language is.
 */
import { useMemo } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { localizedCountryName } from '@/lib/geo/countryLocalization';
import { artNumberTag, formatArtCompact, formatArtDate, formatArtNumber, formatArtPercent } from '@/themes/art/charts/format';

/** "3m 4s", "۳ دقیقه ۴ ثانیه", "3d 4sn". */
function formatDuration(totalSeconds: number, locale: string): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const part = (value: number, unit: 'minute' | 'second') =>
    // Persian has no one-letter units: its narrow form is the English letter.
    new Intl.NumberFormat(artNumberTag(locale), { style: 'unit', unit, unitDisplay: locale === 'fa' ? 'short' : 'narrow' }).format(value);
  return seconds < 60 ? part(seconds, 'second') : `${part(Math.floor(seconds / 60), 'minute')} ${part(seconds % 60, 'second')}`;
}

function languageName(locale: string, code: string): string | null {
  try {
    const name = new Intl.DisplayNames([locale], { type: 'language' }).of(code);
    return name && name !== code ? name : null; // a browser answers the code itself for a name it does not have
  } catch {
    return null; // not a code
  }
}

export function useReportFormat() {
  const { t, locale } = useTranslation();
  return useMemo(() => {
    const named = (key: string, fallback: string) => {
      const text = t(key as TranslationKey);
      return text && text !== key ? text : fallback;
    };
    return {
      compact: (value: number) => formatArtCompact(value, locale),
      number: (value: number) => formatArtNumber(value, locale),
      /** `value` is of a hundred, as the reports send it (41.5). */
      percent: (value: number) => formatArtPercent(value / 100, locale, 1),
      /** A report's day (2026-12-10): short on an axis, with its weekday in a tooltip. */
      day: (value: unknown, style: 'axis' | 'tooltip' = 'axis') => formatArtDate(value, locale, style),
      duration: (seconds: number) => formatDuration(seconds, locale),
      /** A breakdown row's name: the server's own words for a key are English. */
      rowLabel: (dimension: string, row: { key: string; label: string; code?: string }): string => {
        if (row.key === '(unknown)') return t('seo.webAnalytics.unknown');
        if (dimension === 'channel') return named(`seo.webAnalytics.channel.${row.key}`, row.label);
        if (dimension === 'device') return named(`seo.webAnalytics.device.${row.key.toLowerCase()}`, row.label);
        if (dimension === 'continent') return named(`seo.webAnalytics.continent.${row.key}`, row.label);
        if (dimension === 'country') return localizedCountryName(row.code, locale, row.label) ?? row.label;
        if (dimension === 'language') return languageName(locale, row.key) ?? row.label;
        return row.label;
      },
      botCategory: (row: { key: string; label: string }) => named(`seo.botAnalytics.category.${row.key}`, row.label),
      /** An event property's value; '(not set)' is the server's word for none. */
      propertyValue: (value: string) => (value === '(not set)' ? t('seo.webAnalytics.notSet') : value),
    };
  }, [t, locale]);
}

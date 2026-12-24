/**
 * How the analytics reports (web analytics, bots, Brand Radar) write numbers
 * and the names the server sends as keys: in the panel's language, as the
 * charts beside them do (src/themes/art/charts/format.ts), whatever the
 * browser's own language is.
 */
import { useMemo } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { artNumberTag, formatArtCompact, formatArtNumber, formatArtPercent } from '@/themes/art/charts/format';

/** "3m 4s", "۳ دقیقه ۴ ثانیه", "3d 4sn". */
function formatDuration(totalSeconds: number, locale: string): string {
  const seconds = Math.max(0, Math.round(totalSeconds));
  const part = (value: number, unit: 'minute' | 'second') =>
    // Persian has no one-letter units: its narrow form is the English letter.
    new Intl.NumberFormat(artNumberTag(locale), { style: 'unit', unit, unitDisplay: locale === 'fa' ? 'short' : 'narrow' }).format(value);
  return seconds < 60 ? part(seconds, 'second') : `${part(Math.floor(seconds / 60), 'minute')} ${part(seconds % 60, 'second')}`;
}

/** A continent of the reports as the region `Intl.DisplayNames` knows (UN M49). */
const CONTINENT_REGION: Record<string, string> = { AF: '002', AN: 'AQ', AS: '142', EU: '150', NA: '003', OC: '009', SA: '005' };

function displayName(locale: string, type: 'region' | 'language', code: string): string | null {
  try {
    return new Intl.DisplayNames([locale], { type }).of(code) ?? null;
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
      duration: (seconds: number) => formatDuration(seconds, locale),
      /** A breakdown row's name: the server's own words for a key are English. */
      rowLabel: (dimension: string, row: { key: string; label: string }): string => {
        if (row.key === '(unknown)') return t('seo.webAnalytics.unknown');
        if (dimension === 'channel') return named(`seo.webAnalytics.channel.${row.key}`, row.label);
        if (dimension === 'device') return named(`seo.webAnalytics.device.${row.key}`, row.label);
        if (dimension === 'continent' && CONTINENT_REGION[row.key]) return displayName(locale, 'region', CONTINENT_REGION[row.key]) ?? row.label;
        if (dimension === 'language') return displayName(locale, 'language', row.key) ?? row.label;
        return row.label;
      },
      botCategory: (row: { key: string; label: string }) => named(`seo.botAnalytics.category.${row.key}`, row.label),
      /** An event property's value; '(not set)' is the server's word for none. */
      propertyValue: (value: string) => (value === '(not set)' ? t('seo.webAnalytics.notSet') : value),
    };
  }, [t, locale]);
}

/**
 * Money on Super Admin → Providers → AI.
 *
 *   - Provider prices are always USD (what the rate card stores).
 *   - Customer prices follow the edition: the Iranian edition stores Rial and
 *     shows Toman (src/lib/money.ts), never Rial; the International edition
 *     shows USD or TRY and never Toman or Rial.
 */
import { formatToman } from '@/lib/money';
import type { AiModelsOverview } from '@/lib/aiModelsApi';

export function formatUsd(value: string | number | null | undefined, locale: string): string {
  if (value === null || value === undefined || value === '') return '—';
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return new Intl.NumberFormat(locale, { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 6 }).format(n);
}

/** A customer amount as the overview reports it (IRR in Iran, else in `currency`). */
export function formatCustomer(amount: number | null | undefined, overview: Pick<AiModelsOverview, 'currency' | 'edition'>, locale: string): string {
  if (amount === null || amount === undefined || !Number.isFinite(amount)) return '—';
  if (overview.edition === 'iran' || overview.currency === 'IRR') {
    // Toman; a fraction only for amounts under one Toman.
    return formatToman(amount, locale, { maximumFractionDigits: amount < 10 ? 1 : 0 });
  }
  return new Intl.NumberFormat(locale, {
    style: 'currency', currency: overview.currency, minimumFractionDigits: 2, maximumFractionDigits: 4,
  }).format(amount);
}

/** An integer count in the reader's digits. */
export function formatCount(n: number | null | undefined, locale: string): string {
  if (n === null || n === undefined || !Number.isFinite(n)) return '—';
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(n);
}

/**
 * The plan limit `included_ai_allowance_irr` (the monthly AI credit) holds
 * Rial, like the AI wallet. Super Admin shows and takes it in Toman in the
 * Iranian edition (÷10 shown, ×10 saved), as every Rial amount there; the
 * International edition shows Rial as plain IRR and never Toman (money.ts).
 * Every other limit is a plain number.
 */
import { formatToman } from '@/lib/money';
import { rialFromTomanText, toAsciiDigits, tomanTextFromRial } from '@/lib/planPrice';

export const AI_ALLOWANCE_LIMIT_KEY = 'included_ai_allowance_irr';

/**
 * Whether a limit is the monthly AI credit read in Toman: the limit holds
 * Rial, and the Iranian edition shows and takes it as Toman (÷10 / ×10). The
 * International edition shows Rial as plain IRR and never Toman (money.ts).
 */
export function isTomanLimit(key: string, isIran: boolean): boolean {
  return isIran && key === AI_ALLOWANCE_LIMIT_KEY;
}

/** A limit's stored value as people read it: the AI credit in Toman (one decimal), anything else a number. */
export function limitValueText(key: string, value: number, locale: string, isIran: boolean): string {
  if (value === -1) return '∞';
  if (isTomanLimit(key, isIran)) return formatToman(value, locale, { maximumFractionDigits: 1 });
  return value.toLocaleString(locale);
}

/**
 * A limit as typed: -1 (unlimited) or a whole number; the AI credit in Toman
 * (Iranian edition) as Rial, which must come out whole (at most one decimal of
 * Toman: "1.5" is 15 Rial, "1.55" is refused rather than rounded). Any other
 * negative amount is refused, never read as unlimited. null when invalid or empty.
 */
export function limitOverrideValue(key: string, raw: string, isIran: boolean): number | null {
  const trimmed = toAsciiDigits(raw ?? '').trim();
  if (trimmed === '') return null;
  if (trimmed === '-1') return -1;
  if (isTomanLimit(key, isIran)) {
    const rial = rialFromTomanText(trimmed);
    return rial !== null && Number.isInteger(rial) ? rial : null;
  }
  const n = Number(trimmed);
  return Number.isFinite(n) && Number.isInteger(n) && n >= -1 ? n : null;
}

/** The text a Toman limit field starts with for a stored Rial value (-1 stays -1). */
export function limitFieldText(key: string, value: number, isIran: boolean): string {
  return isTomanLimit(key, isIran) && value !== -1 ? tomanTextFromRial(value) : String(value);
}

/**
 * The plan limit `included_ai_allowance_irr` (the monthly AI credit) holds
 * Rial, like the AI wallet. Super Admin shows and takes it in Toman in the
 * Iranian edition (÷10 shown, ×10 saved), as every Rial amount there; the
 * International edition shows Rial as plain IRR and never Toman (money.ts).
 * An amount of money is never unlimited: -1 is refused, and one stored before
 * that rule grants nothing. Every other limit is a plain number, -1 unlimited.
 */
import { formatToman } from '@/lib/money';
import { rialFromTomanText, toAsciiDigits, tomanTextFromRial } from '@/lib/planPrice';
import { AI_CREDIT_LIMIT_KEY, isUnlimited } from '../../shared/planLimits';

export const AI_ALLOWANCE_LIMIT_KEY = AI_CREDIT_LIMIT_KEY;

/**
 * Whether a limit is the monthly AI credit read in Toman: the limit holds
 * Rial, and the Iranian edition shows and takes it as Toman (÷10 / ×10). The
 * International edition shows Rial as plain IRR and never Toman (money.ts).
 */
export function isTomanLimit(key: string, isIran: boolean): boolean {
  return isIran && key === AI_ALLOWANCE_LIMIT_KEY;
}

/** Whether a limit's stored value means "no limit": never the AI credit's. */
export function limitShowsUnlimited(key: string, value: unknown): boolean {
  return key !== AI_ALLOWANCE_LIMIT_KEY && typeof value === 'number' && isUnlimited(value);
}

/** A limit's stored value as people read it: the AI credit in Toman (one decimal), anything else a number. */
export function limitValueText(key: string, stored: number, locale: string, isIran: boolean): string {
  if (limitShowsUnlimited(key, stored)) return '∞';
  const value = Math.max(0, stored);
  if (isTomanLimit(key, isIran)) return formatToman(value, locale, { maximumFractionDigits: 1 });
  return value.toLocaleString(locale);
}

/**
 * A limit as typed: -1 (unlimited) or a whole number; the AI credit in Toman
 * (Iranian edition) as Rial, which must come out whole (at most one decimal of
 * Toman: "1.5" is 15 Rial, "1.55" is refused rather than rounded). A negative
 * amount of AI credit is refused, -1 included. null when invalid or empty.
 */
export function limitOverrideValue(key: string, raw: string, isIran: boolean): number | null {
  const trimmed = toAsciiDigits(raw ?? '').trim();
  if (trimmed === '') return null;
  if (isTomanLimit(key, isIran)) {
    const rial = rialFromTomanText(trimmed);
    return rial !== null && Number.isInteger(rial) ? rial : null;
  }
  const n = Number(trimmed);
  return Number.isInteger(n) && n >= (key === AI_ALLOWANCE_LIMIT_KEY ? 0 : -1) ? n : null;
}

/** The text a limit field starts with for a stored value: the AI credit in Toman in the Iranian edition, never below 0. */
export function limitFieldText(key: string, value: number, isIran: boolean): string {
  const shown = key === AI_ALLOWANCE_LIMIT_KEY ? Math.max(0, value) : value;
  return isTomanLimit(key, isIran) ? tomanTextFromRial(shown) : String(shown);
}

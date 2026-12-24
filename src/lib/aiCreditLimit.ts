/**
 * The plan limit `included_ai_allowance_irr` (the monthly AI credit) holds
 * Rial, like the AI wallet. Super Admin shows and takes it in Toman in the
 * Iranian edition (÷10 shown, ×10 saved), as every Rial amount there; the
 * International edition shows Rial as plain IRR and never Toman (money.ts).
 * Every other limit is a plain number.
 *
 * -1 means unlimited for every limit but this one: a monthly credit is an
 * amount of money, 0 or more (the server refuses a negative one too). A
 * negative credit stored before that rule grants nothing, so it reads as 0.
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

/** Whether a limit's stored value means unlimited (-1). The monthly AI credit never does. */
export function isUnlimitedLimit(key: string, value: unknown): boolean {
  return value === -1 && key !== AI_ALLOWANCE_LIMIT_KEY;
}

/** The value a limit really has: a negative AI credit is what it grants, nothing. */
function limitInForce(key: string, value: number): number {
  return key === AI_ALLOWANCE_LIMIT_KEY ? Math.max(value, 0) : value;
}

/** A limit's stored value as people read it: the AI credit in Toman (one decimal), anything else a number. */
export function limitValueText(key: string, value: number, locale: string, isIran: boolean): string {
  if (isUnlimitedLimit(key, value)) return '∞';
  const amount = limitInForce(key, value);
  if (isTomanLimit(key, isIran)) return formatToman(amount, locale, { maximumFractionDigits: 1 });
  return amount.toLocaleString(locale);
}

/**
 * A limit as typed: -1 (unlimited) or a whole number. The AI credit is 0 or
 * more, never unlimited: in Toman (Iranian edition) as Rial, which must come
 * out whole (at most one decimal of Toman: "1.5" is 15 Rial, "1.55" is refused
 * rather than rounded). Any other negative amount is refused, never read as
 * unlimited. null when invalid or empty.
 */
export function limitOverrideValue(key: string, raw: string, isIran: boolean): number | null {
  const trimmed = toAsciiDigits(raw ?? '').trim();
  if (trimmed === '') return null;
  if (trimmed === '-1') return key === AI_ALLOWANCE_LIMIT_KEY ? null : -1;
  if (isTomanLimit(key, isIran)) {
    const rial = rialFromTomanText(trimmed);
    return rial !== null && Number.isInteger(rial) ? rial : null;
  }
  const n = Number(trimmed);
  const least = key === AI_ALLOWANCE_LIMIT_KEY ? 0 : -1;
  return Number.isFinite(n) && Number.isInteger(n) && n >= least ? n : null;
}

/** The text a limit field starts with for a stored value (the AI credit in Toman in the Iranian edition; -1 stays -1 for the others). */
export function limitFieldText(key: string, value: number, isIran: boolean): string {
  const amount = limitInForce(key, value);
  return isTomanLimit(key, isIran) ? tomanTextFromRial(amount) : String(amount);
}

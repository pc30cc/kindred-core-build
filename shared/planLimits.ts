/**
 * Plan values every surface reads the same way (server, browser, reports).
 * Pure: no I/O.
 *
 * Storage is counted in megabytes: the plan limit (and its workspace
 * override) is `limits.storage_mb` (-1 = unlimited, 0 = no file storage).
 * Migration 272 removed the gigabyte key that came before it.
 *
 * The monthly AI credit of a plan is `ai_allowance.IRR`, in the AI wallet's
 * unit (Rial), as `billing_plan_ai_allowance` (migration 261) reads it: a
 * workspace override of `included_ai_allowance_irr` first (SQL only), then
 * `ai_allowance.IRR`, then the older `limits.included_ai_allowance_irr` and
 * `limits.ai_credits_per_month`. Migration 271 writes `ai_allowance.IRR` on
 * every plan, so the fallbacks only matter for a plan saved by older code.
 */

/** The storage limit key (megabytes). */
export const STORAGE_LIMIT_KEY = 'storage_mb';
/** Megabytes in one gigabyte (for compatibility values computed from MB). */
export const MB_PER_GB = 1024;
/** Bytes in one megabyte (the usage counter counts bytes). */
export const BYTES_PER_MB = 1024 * 1024;

function finite(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' && value.trim() ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** The storage limit in MB a limits object names (-1 = unlimited); null when it names none. */
export function storageLimitMb(limits: Record<string, unknown> | null | undefined): number | null {
  const mb = finite(limits?.[STORAGE_LIMIT_KEY]);
  return mb === null ? null : mb < 0 ? -1 : mb;
}

/** A limit in MB as gigabytes (-1 stays unlimited), for readers outside this repository that read GB. */
export function mbToGb(mb: number): number {
  return mb < 0 ? -1 : mb / MB_PER_GB;
}

/** Bytes in megabytes (fractional; 0 for nothing or an unreadable value). */
export function bytesToMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return bytes / BYTES_PER_MB;
}

/** The suffix of a Human + AI plan's slug (startup-ai, pro-ai, business-ai; owner, 2026-12-02). */
export const AI_PLAN_SLUG_SUFFIX = '-ai';

/**
 * The slug a per-slug fallback table is read under: lower-cased, and a Human
 * + AI plan's slug (`<base>-ai`) as its base plan's, so startup-ai, pro-ai
 * and business-ai get exactly what startup, pro and business get when they
 * do not set a key. Only the fallback lookup uses it; a plan's own values
 * always win. '' for a missing slug.
 */
export function planFallbackSlug(slug: string | null | undefined): string {
  const s = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (s.length > AI_PLAN_SLUG_SUFFIX.length && s.endsWith(AI_PLAN_SLUG_SUFFIX)) {
    return s.slice(0, -AI_PLAN_SLUG_SUFFIX.length);
  }
  return s;
}

/** The AI wallet's unit: monthly AI credit and every lot count in it. */
export const AI_WALLET_UNIT = 'IRR';

/**
 * A plan's monthly AI credit in the AI wallet's unit, as
 * billing_plan_ai_allowance reads it without a workspace override. Never
 * negative; 0 when the plan names none.
 */
export function planAiAllowance(plan: {
  ai_allowance?: Record<string, unknown> | null;
  limits?: Record<string, unknown> | null;
} | null | undefined): number {
  const value =
    finite(plan?.ai_allowance?.[AI_WALLET_UNIT])
    ?? finite(plan?.limits?.included_ai_allowance_irr)
    ?? finite(plan?.limits?.ai_credits_per_month)
    ?? 0;
  return Math.max(value, 0);
}

/**
 * What one AI conversation costs the AI wallet, in its unit (Rial), for the
 * pricing pages' "about N conversations" next to a plan's monthly AI credit.
 * Measured 2026-12-02 on WebYar's production data: about 700 Rial per AI
 * reply over the last 60 days, about 7 AI replies per conversation (rounded
 * up to 5000). An estimate only, never a limit: revisit it once real usage
 * of the Human + AI plans is known.
 */
export const AI_CONVERSATION_COST_IRR = 5000;

/** A plan's monthly AI credit as the public plan list sends it (`ai_credit`). */
export interface PublicAiCredit {
  /** The credit in the AI wallet's unit (Rial), as planAiAllowance reads it. */
  irr: number;
  /** The same in US dollars at the AI wallet's USD rate, 2 decimals; null without a rate (or when it rounds to $0). */
  usd: number | null;
  /** About how many AI conversations it pays for (a friendly round number, at least 10). */
  conversations: number;
}

/**
 * About how many conversations `irr` pays for (AI_CONVERSATION_COST_IRR
 * each), rounded to a number a pricing page can show: below 100 to the
 * nearest 10, below 1000 to the nearest 50, otherwise to the nearest 100;
 * at least 10 for any credit. 0 for no credit (or an unreadable value).
 */
export function aiConversationsEstimate(irr: number): number {
  if (!Number.isFinite(irr) || irr <= 0) return 0;
  const raw = irr / AI_CONVERSATION_COST_IRR;
  const step = raw < 100 ? 10 : raw < 1000 ? 50 : 100;
  return Math.max(Math.round(raw / step) * step, 10);
}

/**
 * A plan's monthly AI credit for the pricing pages: null when the plan has
 * none, else the Rial amount, the dollars at `usdRate` (AI wallet units per
 * one US dollar, billing_ai_wallet_rate('USD'); null when the rate is
 * missing or unusable, or the amount would show as $0) and the estimated
 * conversations.
 */
export function aiCreditOf(irr: number, usdRate: number | null | undefined): PublicAiCredit | null {
  if (!Number.isFinite(irr) || irr <= 0) return null;
  let usd: number | null = null;
  if (typeof usdRate === 'number' && Number.isFinite(usdRate) && usdRate > 0) {
    const rounded = Math.round((irr / usdRate) * 100) / 100;
    usd = rounded > 0 ? rounded : null;
  }
  return { irr, usd, conversations: aiConversationsEstimate(irr) };
}

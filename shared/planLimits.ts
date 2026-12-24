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

/** The value of a numeric plan limit that means no limit (docs/USAGE_LIMIT_OVERRIDE_MODEL.md). */
export const UNLIMITED = -1;

/** True when a resolved limit means "no limit". */
export function isUnlimited(limit: number | null | undefined): boolean {
  return typeof limit === 'number' && limit < 0;
}

/** True when a limit exists and `used` has reached it. */
export function limitReached(used: number, limit: number): boolean {
  return !isUnlimited(limit) && used >= limit;
}

/** A limit as a number work can be bounded by: unlimited is the most the platform does. */
export function limitOrCeiling(limit: number, ceiling: number): number {
  return isUnlimited(limit) ? ceiling : limit;
}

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

/** `value` held under a plan limit; a negative limit (-1, unlimited) leaves it as it is. */
export function underPlanLimit(value: number, limit: number): number {
  return limit < 0 ? value : Math.min(value, limit);
}

/** Bytes in megabytes (fractional; 0 for nothing or an unreadable value). */
export function bytesToMb(bytes: number): number {
  if (!Number.isFinite(bytes) || bytes <= 0) return 0;
  return bytes / BYTES_PER_MB;
}

/** The plan slug of an install that runs without plan limits (SELF_HOST_BILLING_MODE=unlimited). */
export const SELF_HOST_UNLIMITED_PLAN = 'self-host-unlimited';

/** The suffix of a Human + AI plan's slug (startup-ai, pro-ai, business-ai; owner, 2026-12-02). */
export const AI_PLAN_SLUG_SUFFIX = '-ai';

/**
 * The slug a per-slug fallback table is read under: lower-cased, and a Human
 * + AI plan's slug (`<base>-ai`) as its base plan's, so startup-ai, pro-ai
 * and business-ai get exactly what startup, pro and business get when they
 * do not set a key. An install without plan limits reads business. Only the
 * fallback lookup uses it; a plan's own values always win. '' for a missing slug.
 */
export function planFallbackSlug(slug: string | null | undefined): string {
  const s = typeof slug === 'string' ? slug.trim().toLowerCase() : '';
  if (s.length > AI_PLAN_SLUG_SUFFIX.length && s.endsWith(AI_PLAN_SLUG_SUFFIX)) {
    return s.slice(0, -AI_PLAN_SLUG_SUFFIX.length);
  }
  if (s === SELF_HOST_UNLIMITED_PLAN) return 'business';
  return s;
}

/**
 * The limit that holds the monthly AI credit. It is an amount of money, the
 * one limit that is never unlimited: -1 is refused in a plan and in an
 * override, and a stored one grants nothing.
 */
export const AI_CREDIT_LIMIT_KEY = 'included_ai_allowance_irr';
export const AI_CREDIT_NOT_UNLIMITED = 'The monthly AI credit is an amount: it must be 0 or more and cannot be unlimited (-1)';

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
 * What one AI conversation costs the AI wallet, in its unit (Rial), when it
 * cannot be worked out from a model: the FALLBACK basis of every "about N
 * conversations" (pricing pages, the billing page, the Super Admin's
 * confirmation). 5000 from 2026-12-02 (measured on WebYar: about 700 Rial
 * per AI reply, about 7 replies per conversation); 7000 since 2026-12-17
 * (owner: an interim basis of about 7,000 Rial, from that day's
 * measurement).
 *
 * The basis follows a model: its rate card × FX × sell multiplier × the
 * token profile in use (server/services/ai/conversationPricing.ts; the
 * assumed 5,500 / 900 tokens until a measured profile is in use, which with
 * gpt-6-luna is about 6,936 Rial on WebYar and 8,884 on RESPOK). The website
 * and the billing page count the same way; this constant answers only when
 * a price, the FX rate or the multiplier is missing. An estimate only, never
 * a limit.
 */
export const AI_CONVERSATION_COST_IRR = 7000;

/** A plan's monthly AI credit as the public plan list sends it (`ai_credit`). */
export interface PublicAiCredit {
  /** The credit in the AI wallet's unit (Rial), as planAiAllowance reads it. */
  irr: number;
  /** The same in US dollars at the AI wallet's USD rate, 2 decimals; null without a rate (or when it rounds to $0). */
  usd: number | null;
  /** About how many AI conversations it pays for (a friendly round number, at least 10). */
  conversations: number;
  /** What one conversation was counted at, in Rial (AI_CONVERSATION_COST_IRR when the fallback answered). */
  cost_per_conversation_irr: number;
  /** The model the estimate follows (its display name only: no provider, host or key); null on the fallback. */
  model: { display_name: string } | null;
}

/** The basis of an estimate: a cost per conversation (Rial) and the model it came from, if any. */
export interface ConversationBasis {
  costIrr: number;
  /** Display name of the model the cost follows; null when it is the fixed fallback. */
  modelDisplayName: string | null;
}

/** The fixed fallback basis (AI_CONVERSATION_COST_IRR, no model). */
export const FALLBACK_CONVERSATION_BASIS: ConversationBasis = Object.freeze({ costIrr: AI_CONVERSATION_COST_IRR, modelDisplayName: null });

function usableCost(costIrr: number | null | undefined): number {
  return typeof costIrr === 'number' && Number.isFinite(costIrr) && costIrr > 0 ? costIrr : AI_CONVERSATION_COST_IRR;
}

/**
 * About how many conversations `irr` pays for at `costIrr` each
 * (AI_CONVERSATION_COST_IRR when omitted or unusable), rounded to a number a
 * pricing page can show: below 100 to the nearest 10, below 1000 to the
 * nearest 50, otherwise to the nearest 100; at least 10 for any credit. 0
 * for no credit (or an unreadable value).
 */
export function aiConversationsEstimate(irr: number, costIrr: number | null = AI_CONVERSATION_COST_IRR): number {
  if (!Number.isFinite(irr) || irr <= 0) return 0;
  const raw = irr / usableCost(costIrr);
  const step = raw < 100 ? 10 : raw < 1000 ? 50 : 100;
  return Math.max(Math.round(raw / step) * step, 10);
}

/**
 * A plan's monthly AI credit for the pricing pages: null when the plan has
 * none, else the Rial amount, the dollars at `usdRate` (AI wallet units per
 * one US dollar, billing_ai_wallet_rate('USD'); null when the rate is
 * missing or unusable, or the amount would show as $0), the estimated
 * conversations at `basis` (the fixed fallback when omitted) and the basis
 * itself.
 */
export function aiCreditOf(
  irr: number,
  usdRate: number | null | undefined,
  basis: ConversationBasis = FALLBACK_CONVERSATION_BASIS,
): PublicAiCredit | null {
  if (!Number.isFinite(irr) || irr <= 0) return null;
  let usd: number | null = null;
  if (typeof usdRate === 'number' && Number.isFinite(usdRate) && usdRate > 0) {
    const rounded = Math.round((irr / usdRate) * 100) / 100;
    usd = rounded > 0 ? rounded : null;
  }
  const cost = usableCost(basis.costIrr);
  const model = cost === basis.costIrr && basis.modelDisplayName ? { display_name: basis.modelDisplayName } : null;
  return { irr, usd, conversations: aiConversationsEstimate(irr, cost), cost_per_conversation_irr: cost, model };
}

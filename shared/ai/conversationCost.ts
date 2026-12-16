/**
 * What one AI conversation costs with a given model: the same formula the
 * Super Admin's model list sorts by and the price confirmation shows
 * (docs/design/2026-12-16-ai-models.md §2.3, §2.10).
 *
 *   USD  = profile.input_tokens × in / 1M + profile.output_tokens × out / 1M
 *   IRR  = USD × FX(USD→IRR) × sell multiplier
 *
 * A DISPLAY ESTIMATE, never a charge: the charge is each turn's usage events
 * priced by the rate card the step resolved (server/services/ai-billing).
 * Fixed-point (BigInt, 12 decimals) so the figure is the same in the panel
 * and on the server, with no float drift.
 *
 * The token profile is the measured average of a conversation
 * (`app_runtime_config.ai_conversation_profile`, measured from 30 days of
 * usage). Until one is measured, DEFAULT_CONVERSATION_PROFILE stands in for
 * the ordering and comparison, the billing page's estimates and the model
 * card, and the screens say it is assumed. Anything missing (price, FX,
 * multiplier) answers null: the caller shows "price incomplete" (or keeps
 * AI_CONVERSATION_COST_IRR: the website, and the billing page when no model
 * can be priced).
 */

export interface ConversationProfile {
  input_tokens: number;
  output_tokens: number;
}

/**
 * Assumed until the profile is measured: a short support conversation with
 * its system prompt and knowledge context (about 4,000 input tokens, 500
 * output). Until a profile is measured it sets the Super Admin's sort order
 * and comparison, the billing page's estimates and the workspace model card
 * (the website keeps the fixed 5000 Rial until its switch is on).
 */
export const DEFAULT_CONVERSATION_PROFILE: ConversationProfile = Object.freeze({ input_tokens: 4000, output_tokens: 500 });

const SCALE = 12n;
const ONE = 10n ** SCALE;
const MILLION = 1_000_000n;

function dec(value: string | number | null | undefined): bigint | null {
  if (value === null || value === undefined) return null;
  const s = String(value).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const [int, frac = ''] = s.split('.');
  return BigInt(int) * ONE + BigInt((frac + '0'.repeat(Number(SCALE))).slice(0, Number(SCALE)) || '0');
}

function toDecimalString(v: bigint, digits = 6): string {
  const int = v / ONE;
  const frac = (v % ONE).toString().padStart(Number(SCALE), '0').slice(0, digits).replace(/0+$/, '');
  return frac ? `${int}.${frac}` : `${int}`;
}

export function readProfile(value: unknown): ConversationProfile | null {
  const r = value as { input_tokens?: unknown; output_tokens?: unknown } | null;
  const i = Number(r?.input_tokens);
  const o = Number(r?.output_tokens);
  if (!Number.isFinite(i) || !Number.isFinite(o) || i < 0 || o < 0 || i + o <= 0) return null;
  return { input_tokens: Math.round(i), output_tokens: Math.round(o) };
}

/** USD per conversation, as a decimal string; null without both token prices. */
export function conversationCostUsd(
  price: { input: string | null | undefined; output: string | null | undefined },
  profile: ConversationProfile = DEFAULT_CONVERSATION_PROFILE,
): string | null {
  const inp = dec(price.input);
  const out = dec(price.output);
  if (inp === null || out === null) return null;
  const usd = (BigInt(profile.input_tokens) * inp + BigInt(profile.output_tokens) * out) / MILLION;
  return toDecimalString(usd, 8);
}

/** The customer's price in the wallet's unit (IRR), rounded to a whole Rial; null when anything is missing. */
export function conversationCostIrr(input: {
  price: { input: string | null | undefined; output: string | null | undefined };
  fxUsdToIrr: string | number | null | undefined;
  multiplier: string | number | null | undefined;
  profile?: ConversationProfile | null;
}): number | null {
  const usd = conversationCostUsd(input.price, input.profile ?? DEFAULT_CONVERSATION_PROFILE);
  const fx = dec(input.fxUsdToIrr == null ? null : String(input.fxUsdToIrr));
  const mult = dec(input.multiplier == null ? null : String(input.multiplier));
  if (usd === null || fx === null || mult === null || fx === 0n || mult === 0n) return null;
  const irr = (((dec(usd) as bigint) * fx) / ONE) * mult / ONE;
  // Round half up to a whole Rial.
  return Number((irr + ONE / 2n) / ONE);
}

/** A customer price per 1M tokens in IRR (USD price × FX × multiplier); null when anything is missing. */
export function perMillionIrr(
  usdPerMillion: string | null | undefined,
  fxUsdToIrr: string | number | null | undefined,
  multiplier: string | number | null | undefined,
): number | null {
  const p = dec(usdPerMillion);
  const fx = dec(fxUsdToIrr == null ? null : String(fxUsdToIrr));
  const mult = dec(multiplier == null ? null : String(multiplier));
  if (p === null || fx === null || mult === null) return null;
  return Number((((p * fx) / ONE) * mult / ONE + ONE / 2n) / ONE);
}

/** A USD amount × multiplier (the international customer price), as a decimal string. */
export function sellUsd(usd: string | null | undefined, multiplier: string | number | null | undefined): string | null {
  const a = dec(usd);
  const m = dec(multiplier == null ? null : String(multiplier));
  if (a === null || m === null) return null;
  return toDecimalString((a * m) / ONE, 8);
}

/** How many conversations an IRR amount pays for at `costIrr` each (floored); null without a cost. */
export function conversationsFor(irr: number, costIrr: number | null): number | null {
  if (!costIrr || costIrr <= 0 || !Number.isFinite(irr) || irr <= 0) return costIrr ? 0 : null;
  return Math.floor(irr / costIrr);
}

// ─── The stored profile (`app_runtime_config.ai_conversation_profile`) ─────

/** The runtime-config key; written only by POST/PUT /api/admin/ai/profile… (the generic route refuses it). */
export const AI_CONVERSATION_PROFILE_KEY = 'ai_conversation_profile';

/** The window the Super Admin's "Measure" averages over. */
export const PROFILE_WINDOW_DAYS = 30;

/**
 * The measured profile as stored. `use_for_public_prices` is the Super
 * Admin's switch (owner decision 11, default off), the WEBSITE's only: while
 * it is off the pricing pages (GET /api/plans) keep AI_CONVERSATION_COST_IRR.
 * The billing page and the model card use the stored profile whatever the
 * switch.
 */
export interface StoredConversationProfile extends ConversationProfile {
  window_days: number;
  measured_at: string | null;
  measured_by: string | null;
  /** Conversations the average was taken over. */
  sample_size: number;
  use_for_public_prices: boolean;
}

/** The stored row, or null when nothing usable is stored (the switch then reads off). */
export function readStoredProfile(value: unknown): StoredConversationProfile | null {
  const profile = readProfile(value);
  if (!profile) return null;
  const r = value as Record<string, unknown>;
  const int = (v: unknown, fallback: number) => {
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : fallback;
  };
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    ...profile,
    window_days: int(r.window_days, PROFILE_WINDOW_DAYS),
    measured_at: str(r.measured_at),
    measured_by: str(r.measured_by),
    sample_size: int(r.sample_size, 0),
    use_for_public_prices: r.use_for_public_prices === true,
  };
}

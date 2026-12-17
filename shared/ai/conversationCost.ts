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
 * The token profile: the ASSUMED one (DEFAULT_CONVERSATION_PROFILE) until
 * the Super Admin saves a measured profile that meets PROFILE_MIN_SAMPLE and
 * turns on "Use the measured profile for prices"
 * (`app_runtime_config.ai_conversation_profile`; profileInUse below). One
 * profile for every customer figure: the website, the billing page, the
 * workspace model card and the Super Admin's catalog. Anything missing
 * (price, FX, multiplier) answers null: the caller shows "price incomplete"
 * (or keeps AI_CONVERSATION_COST_IRR: the website and the billing page when
 * no model can be priced).
 */

export interface ConversationProfile {
  input_tokens: number;
  output_tokens: number;
}

/**
 * The assumed profile (owner, 2026-12-17: an interim basis of about 7,000
 * Rial per conversation): 5,500 input and 900 output tokens. From the
 * 2026-12-17 measurement of every AI conversation on record (29, all in
 * WebYar's own workspace; RESPOK had none), each cut at the customers'
 * default cap of 3 AI replies: 5,335 input and 921 output on average, about
 * 3,000 input and 490 output per reply. With gpt-6-luna (USD 0.10 / 0.50 per
 * 1M) at the multiplier 4 that is USD 0.004 a conversation: about 6,936
 * Rial on WebYar and 8,884 on RESPOK (each edition's FX). It stays in use
 * until a measured profile meets PROFILE_MIN_SAMPLE and the Super Admin
 * turns it on (profileInUse).
 */
export const DEFAULT_CONVERSATION_PROFILE: ConversationProfile = Object.freeze({ input_tokens: 5500, output_tokens: 900 });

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
 * What a measured profile needs before it can be saved or used (the
 * 2026-12-17 review: a mean over 29 conversations of one workspace is off by
 * about ±49%; 300 conversations bring that to about ±15%): at least 300
 * conversations, from at least 10 workspaces, none of them holding more than
 * a quarter of the conversations (one workspace's knowledge base, reply cap
 * and handoff style must not set everyone's number).
 */
export const PROFILE_MIN_SAMPLE = Object.freeze({ conversations: 300, workspaces: 10, maxWorkspaceShare: 0.25 });

/** Why a measurement cannot be saved or used, or null when it can. */
export type ProfileSampleProblem = 'no_sample' | 'sample_too_small' | 'too_few_workspaces' | 'workspace_dominates';

export function profileSampleProblem(m: {
  sample_size: number;
  workspaces?: number | null;
  largest_workspace_conversations?: number | null;
  input_tokens?: number;
  output_tokens?: number;
}): ProfileSampleProblem | null {
  const n = Number(m.sample_size);
  if (!Number.isFinite(n) || n <= 0) return 'no_sample';
  if (m.input_tokens !== undefined && m.output_tokens !== undefined && !(m.input_tokens + m.output_tokens > 0)) return 'no_sample';
  if (n < PROFILE_MIN_SAMPLE.conversations) return 'sample_too_small';
  const ws = Number(m.workspaces ?? 0);
  if (!Number.isFinite(ws) || ws < PROFILE_MIN_SAMPLE.workspaces) return 'too_few_workspaces';
  const largest = Number(m.largest_workspace_conversations ?? n);
  if (!Number.isFinite(largest) || largest > n * PROFILE_MIN_SAMPLE.maxWorkspaceShare) return 'workspace_dominates';
  return null;
}

/**
 * The measured profile as stored. `use_for_public_prices` is the Super
 * Admin's switch "Use the measured profile for prices" (default off; the
 * key keeps its first name): while it is off, or the stored sample does not
 * meet PROFILE_MIN_SAMPLE, every customer figure uses
 * DEFAULT_CONVERSATION_PROFILE (profileInUse).
 */
export interface StoredConversationProfile extends ConversationProfile {
  window_days: number;
  measured_at: string | null;
  measured_by: string | null;
  /** Conversations the average was taken over. */
  sample_size: number;
  /** Workspaces those conversations belong to (0 on a row saved before the minimum existed). */
  workspaces: number;
  /** The conversations of the workspace with the most (the whole sample when unknown, so it never qualifies). */
  largest_workspace_conversations: number;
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
  // A count only from a number or a numeric string (Number(null) is 0, which must not read as "known: 0").
  const count = (v: unknown): number | null => {
    if (typeof v !== 'number' && !(typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()))) return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 ? Math.round(n) : null;
  };
  const sample = int(r.sample_size, 0);
  return {
    ...profile,
    window_days: int(r.window_days, PROFILE_WINDOW_DAYS),
    measured_at: str(r.measured_at),
    measured_by: str(r.measured_by),
    sample_size: sample,
    workspaces: int(r.workspaces, 0),
    // Unknown (missing, null, empty, not a count) is all of them: such a row
    // never passes the share rule.
    largest_workspace_conversations: count(r.largest_workspace_conversations) ?? sample,
    use_for_public_prices: r.use_for_public_prices === true,
  };
}

/** Whether a stored profile may be used: measured, the sample meets the minimum. */
export function storedProfileQualifies(stored: StoredConversationProfile | null): boolean {
  return !!stored && !!stored.measured_at && profileSampleProblem(stored) === null;
}

/**
 * THE profile every customer figure uses: the stored measured profile when
 * the Super Admin's switch is on and its sample meets PROFILE_MIN_SAMPLE,
 * else the assumed DEFAULT_CONVERSATION_PROFILE.
 */
export function profileInUse(stored: StoredConversationProfile | null): { profile: ConversationProfile; measured: boolean } {
  if (stored && stored.use_for_public_prices && storedProfileQualifies(stored)) {
    return { profile: { input_tokens: stored.input_tokens, output_tokens: stored.output_tokens }, measured: true };
  }
  return { profile: DEFAULT_CONVERSATION_PROFILE, measured: false };
}

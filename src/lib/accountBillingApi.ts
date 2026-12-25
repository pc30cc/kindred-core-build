/**
 * The simple billing's API client (server/routes/billingAccount.ts).
 *
 * The browser only carries money: balances, VAT, totals and what a payment
 * settled are decided by the server.
 */
import { API_BASE } from './apiBase';
import type { BillingProfile } from '../../shared/simpleBilling';
import type { Edition } from '../../shared/edition';
import type { AiPack } from '../../shared/aiPacks';

export type { AiPack } from '../../shared/aiPacks';

export class AccountApiError extends Error {
  constructor(public code: string, public status: number, public details: unknown, message?: string) {
    super(message || code);
    this.name = 'AccountApiError';
  }
}

async function request<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body: unknown = await res.json().catch(() => ({}));
  if (!res.ok) {
    const failure = (body ?? {}) as { error?: string; message?: string; details?: unknown };
    throw new AccountApiError(failure.error || `HTTP_${res.status}`, res.status, failure.details ?? null, failure.message);
  }
  return body as T;
}

const base = (workspaceId: string) => `/api/billing/account/${encodeURIComponent(workspaceId)}`;

export interface AccountGateway {
  provider_name: string;
  display_name: Record<string, string>;
  is_test: boolean;
}

export interface AccountPlan {
  plan_id: string | null;
  slug: string | null;
  name: string | null;
  localized: Record<string, unknown>;
  is_free: boolean;
  status: string | null;
  billing_interval: string | null;
  current_period_start: string | null;
  current_period_end: string | null;
  trial_end: string | null;
}

export type BillingInterval = 'monthly' | 'yearly';

export interface PaidPeriod {
  plan_id: string;
  billing_interval: BillingInterval;
  current_period_start: string;
  current_period_end: string;
}

/** A plan with an interval and its price per period (null = not sold that way). */
export interface PlanRef {
  plan_id: string;
  name: string;
  localized: Record<string, unknown>;
  billing_interval: BillingInterval;
  price_minor: number | null;
}

/**
 * The workspace's live saved card (Multi Region automatic renewal through a
 * Paddle subscription, server/services/billing/account/card.ts). Paddle
 * charges it a day before the period ends; the server decides every amount.
 */
export interface CardView {
  id: string;
  provider: string;
  status: 'active' | 'past_due';
  /** Paddle's card type ('visa', 'mastercard', …), or null when not known yet. */
  brand: string | null;
  last4: string | null;
  exp_month: number | null;
  exp_year: number | null;
  auto_renew: boolean;
  /** When Paddle charges next; null while a cancel is scheduled. */
  next_charge_at: string | null;
  /** What that charge takes (null when the card will not renew the next period). */
  next_charge_minor: number | null;
  next_charge_plan: { plan_id: string; name: string; localized: Record<string, unknown> } | null;
  next_charge_interval: BillingInterval | null;
  /** Automatic renewal turned off: when Paddle removes the card. */
  scheduled_cancel_at: string | null;
  last_failure: { at: string; code: string | null } | null;
  /** Plan changes wait while Paddle renews, until this time. */
  frozen_until: string | null;
  expires_before_next_charge: boolean;
  /** An upgrade can be charged to this card (its gateway still offers card renewal); else it is paid online or from the balance. */
  chargeable: boolean;
}

export interface AccountView {
  edition: Edition;
  currency: string;
  /** 0, as the billing profile is empty, for a member who cannot manage billing. */
  balance_minor: number;
  auto_renew: boolean;
  billing_profile: BillingProfile;
  vat_percent: number | null;
  plan: AccountPlan;
  has_account: boolean;
  can_manage: boolean;
  gateways: AccountGateway[];
  /** The paid period running now; null on Free, a trial, or after a plan ran out. */
  paid_period: PaidPeriod | null;
  /** The change scheduled for the end of the period. */
  scheduled_plan: { id: string; name: string; localized: Record<string, unknown>; is_free: boolean } | null;
  scheduled_interval: BillingInterval | null;
  /** Already paid for the next period (early renewal). */
  next_period_prepaid_minor: number | null;
  /** The next period is paid for (here, or through billing v2). */
  next_period_paid?: boolean;
  /** The next period: plan, interval and price. */
  renewal: PlanRef | null;
  /** The paid plan that ran out, still sold: "renew" buys it again. */
  lapsed: PlanRef | null;
  days_left: number | null;
  /** The live saved card; null without one (and for members who cannot manage billing). */
  card: CardView | null;
  /** A card can be saved here (Multi Region, a Paddle gateway with automatic renewal on). */
  card_available: boolean;
  /** The gateways that can save one. */
  card_providers: string[];
  /** Iranian edition: the bank account for a card-to-card top-up, when the Super Admin turned it on. */
  card_transfer?: CardTransferAccount | null;
  /**
   * Iranian edition, for a member who manages billing, while both Toman and
   * dollars can be paid: the currencies the account may take. Null elsewhere.
   */
  currency_choice?: CurrencyChoice | null;
}

/**
 * The account currency follows the panel's language (Persian: IRR through
 * the Iranian gateways; any other: USD through the crypto gateway) until
 * money moves; then it stays (PUT …/currency).
 */
export interface CurrencyChoice {
  options: string[];
  /** No money moved and no payment pending: the currency can still change. */
  switchable: boolean;
}

/** The bank account a card-to-card top-up goes to (shared/cardTransfer.ts). */
export interface CardTransferAccount {
  holder_name: string;
  card_number: string;
  iban: string;
  bank: string;
}

export type { CardTransferRequest, CardTransferStatus } from '../../shared/cardTransfer';

export interface CardTransferInput {
  amountMinor: number;
  reference?: string | null;
  paidAt?: string | null;
  payerCardLast4?: string | null;
  note?: string | null;
  receipt: { fileName: string; mimeType: string; dataBase64: string };
}

export interface PlanOption {
  id: string;
  slug: string;
  name: string;
  description: string | null;
  localized: Record<string, unknown>;
  is_free: boolean;
  sort_order: number;
  limits: Record<string, unknown>;
  entitlements: Record<string, unknown>;
  price_monthly_minor: number | null;
  price_yearly_minor: number | null;
  /** The monthly AI credit the plan grants this workspace, in the AI wallet's unit (IRR). */
  ai_credit_monthly?: number;
  /** The same in minor units of the account currency; null without a rate. */
  ai_credit_monthly_minor?: number | null;
  /**
   * About how many AI conversations that credit pays for, rounded down, at
   * this workspace's model and the profile in use (the same rule as the
   * website; the fixed basis only when an input is missing); missing from an
   * older server.
   */
  ai_conversations?: number;
  /** The model the estimate follows (display name only); null on the fixed basis. */
  ai_conversation_model?: string | null;
  /** The pricing-page tab (migration 305); missing from an older server: 'human'. */
  pricing_group?: 'human' | 'human_ai';
  /** The «پیشنهادی» / Most popular badge (migration 305). */
  is_popular?: boolean;
}

export type QuoteKind = 'purchase' | 'upgrade' | 'schedule' | 'cancel_change' | 'current' | 'unavailable';

export interface PlanQuote {
  kind: QuoteKind;
  plan_id: string;
  billing_interval: BillingInterval;
  currency: string;
  /** Taken from the balance now. */
  amount_minor: number;
  /** Returned to the balance now, first (a prepaid next period that costs less). */
  returned_minor: number;
  period_price_minor: number | null;
  /** An upgrade's own price for the rest of the period (amount_minor adds a prepaid next period's re-price). */
  upgrade_cost_minor: number | null;
  effective_at: string | null;
  /** The end of the running paid period, where a next period starts. */
  period_end: string | null;
  months_left: number | null;
  balance_minor: number;
  shortfall_minor: number;
  /** The next period already paid for, and its price after this choice. */
  prepaid_minor: number | null;
  next_period_price_minor: number | null;
  auto_renew: boolean;
  next_period_option: boolean;
  /** "From the next period" on an upgrade: what that change takes and returns now. */
  next_period_amount_minor: number;
  next_period_returned_minor: number;
  reason?: string;
  /**
   * A change to another plan at the period end (kind 'schedule'): what the
   * target plan locks, stops or blocks (phase 4). Absent when the server
   * could not read it (locks fail open).
   */
  lock_report?: LockReport;
}

// ─── Phase 4: computed locks (server/services/billing/locks/report.ts) ────

export interface LockReportCount {
  /** The target plan's limit; null = unlimited. */
  limit: number | null;
  total: number;
  locked: number;
}

/**
 * The downgrade report: what moving to `plan_id` locks now. While the
 * edition's billing locks are off (`locks_enabled: false`) the data counts
 * are a preview and nothing is locked; modules, channels, the monthly quota
 * and storage follow the plan either way.
 */
export interface LockReport {
  locks_enabled: boolean;
  plan_id: string;
  /** Up to 50 of the locked articles, newest last. */
  kb_article: LockReportCount & { items: Array<{ id: string; title: string | null }> };
  contact: LockReportCount;
  /** limit: max_agents (the owner's seat included); total: the seats held now. Names only for managers. */
  member: LockReportCount & { items: Array<{ user_id: string; name: string | null; email: string | null }> };
  /** Chats whose last activity is before `cutoff` are locked. */
  conversation: { retention_days: number | null; total: number; locked: number; cutoff: string | null; oldest_kept: string | null };
  conversation_quota: { limit: number | null; used_this_month: number; full: boolean };
  /** File storage in MB: the target plan's limit (null = unlimited) and what is stored now. */
  storage: { limit_mb: number | null; used_mb: number; uploads_blocked: boolean };
  /** Days locked data is kept before deletion; null = never deleted. */
  locked_data_retention_days: number | null;
  first_deletion_not_before: string | null;
  modules_lost: Array<{ key: string; in_use: boolean }>;
  channels_lost: Array<{ key: string; in_use: boolean }>;
  channels_stop_messages: boolean;
  /**
   * The plan's monthly AI credit now and on the target plan (purchased credit
   * stays), in the AI wallet's unit (`unit`, IRR), and in minor units of the
   * account `currency` (null without a rate).
   */
  ai_credits: {
    current: number | null;
    target: number | null;
    unit?: string;
    currency?: string | null;
    current_minor?: number | null;
    target_minor?: number | null;
  };
  has_locks: boolean;
}

/** The change must be acknowledged (else 409 LOCKS_NOT_ACKNOWLEDGED): locks on and something listed. */
export function lockReportNeedsAck(report: LockReport | null | undefined): boolean {
  return Boolean(report && report.locks_enabled && report.has_locks);
}

/**
 * The owner's export of locked data (server/routes/billingLockExport.ts):
 * a ZIP of what is locked when it runs, kept 7 days.
 */
export type LockedExportStatus = 'pending' | 'running' | 'completed' | 'failed' | 'expired';

export interface LockedExportJob {
  id: string;
  status: LockedExportStatus;
  kinds: string[];
  counts: Record<string, number>;
  artifact_size_bytes?: number | null;
  expires_at: string | null;
  error?: string | null;
  created_at: string;
  updated_at?: string;
}

/** What the quoted action takes from the balance now, net of what it returns first (sent back as expectedNetMinor). */
export function quoteNet(quote: PlanQuote, option: 'now' | 'next_period' = 'now'): number {
  return option === 'next_period' && quote.kind === 'upgrade'
    ? quote.next_period_amount_minor - quote.next_period_returned_minor
    : quote.amount_minor - quote.returned_minor;
}

export type PlanResult = Record<string, unknown> & { action?: string };

export interface LedgerEntry {
  id: string;
  kind: string;
  amount_minor: number;
  balance_after: number;
  currency: string;
  plan_id: string | null;
  billing_interval: string | null;
  period_start: string | null;
  period_end: string | null;
  payment_id: string | null;
  receipt_number: string | null;
  net_minor: number | null;
  tax_minor: number | null;
  tax_percent: number | null;
  buyer: Record<string, string> | null;
  seller: Record<string, string> | null;
  description: Record<string, unknown>;
  created_at: string;
  plan_name?: string | null;
  plan_localized?: Record<string, unknown> | null;
}

export interface LedgerPage {
  items: LedgerEntry[];
  total: number;
  page: number;
  pageSize: number;
}

export interface ClientCheckout {
  provider: string;
  [key: string]: unknown;
}

export interface TopupStarted {
  success: true;
  paymentId: string;
  provider: string;
  purpose?: string;
  currency: string;
  net_minor: number;
  tax_minor: number;
  amount_minor: number;
  paymentUrl?: string;
  clientCheckout?: ClientCheckout;
}

export interface VerifyOutcome {
  status: 'succeeded' | 'pending' | 'failed';
  reason?: string;
  ledgerId?: string | null;
  receiptNumber?: string | null;
  balanceMinor?: number;
  /** A payment for a plan, renewal or upgrade: what spending it did ({ action } or { error }). */
  purpose?: string;
  purposeResult?: Record<string, unknown> | null;
  /** With the reason `not_paid_yet`: the gateway's own page, where the payment can still be made. */
  paymentUrl?: string;
}

export interface PaymentStatus {
  id: string;
  status: 'pending' | 'succeeded' | 'failed' | 'canceled' | 'expired';
  purpose: string;
  currency: string;
  amount_minor: number;
  net_minor: number;
  tax_minor: number;
  ledger_id: string | null;
  failure_reason: string | null;
  purpose_result?: Record<string, unknown> | null;
}

/** An upgrade charged to the saved card: settled at once, or still being confirmed (202). */
export interface CardChargeResult {
  status: 'succeeded' | 'processing';
  paymentId: string;
  purpose_result?: Record<string, unknown> | null;
}

/**
 * The AI part of the billing page (phase 5, GET …/ai): the AI wallet in the
 * account currency, and the credit packs on offer.
 */
export interface AiSection {
  mode: 'METER_ONLY' | 'ENFORCED';
  /** The account currency packs are sold and amounts shown in. */
  currency: string;
  rate_available: boolean;
  /** The AI wallet in its own unit (IRR). */
  wallet: { available: number; reserved: number; plan_remaining: number; purchased_remaining: number };
  /** The same in minor units of the account currency (rounded down); null without a rate. */
  display: { available_minor: number; plan_remaining_minor: number; purchased_remaining_minor: number } | null;
  /** When the plan's monthly credit runs out; null without one. */
  plan_expires_at: string | null;
  /** The packs on offer; empty unless sellable. */
  packs: AiPack[];
  sellable: boolean;
  reason: null | 'mode' | 'plan' | 'no_packs' | 'no_rate';
  /** False when the workspace's plan has no AI; missing from an older server. */
  plan_has_ai?: boolean;
  can_manage?: boolean;
  /** "≈ N conversations" at this workspace's model and the profile in use; missing from an older server. */
  conversations?: {
    /** One conversation in the wallet's unit (IRR). */
    cost_wallet: number;
    /** The same in minor units of the account currency; null without a rate. */
    cost_minor: number | null;
    /** The model it follows (display name only); null on the fixed basis. */
    model: string | null;
    /** What the wallet holds now, rounded down. */
    available: number;
    /** What each offered pack buys, by pack id. */
    packs: Record<string, number>;
  };
}

/** A pack bought from the balance (billing_account_buy_ai_pack). */
export interface AiPackResult {
  action: 'ai_pack';
  replayed: boolean;
  pack_ledger_id: string;
  lot_id: string | null;
  pack_id: string;
  price_minor: number;
  credit_minor: number;
  currency: string;
  wallet_amount: number;
  balance_minor: number;
}

export const accountBillingApi = {
  view: (workspaceId: string) => request<AccountView>(base(workspaceId)),
  cardTransfers: (workspaceId: string) =>
    request<{ items: import('../../shared/cardTransfer').CardTransferRequest[] }>(`${base(workspaceId)}/card-transfers`),
  submitCardTransfer: (workspaceId: string, input: CardTransferInput) =>
    request<{ item: import('../../shared/cardTransfer').CardTransferRequest }>(`${base(workspaceId)}/card-transfers`, {
      method: 'POST',
      body: JSON.stringify(input),
    }),
  cancelCardTransfer: (workspaceId: string, id: string) =>
    request<{ item: import('../../shared/cardTransfer').CardTransferRequest }>(
      `${base(workspaceId)}/card-transfers/${encodeURIComponent(id)}/cancel`,
      { method: 'POST' },
    ),
  /** The uploaded bank receipt, as a blob (sent with the session cookie). */
  cardTransferReceipt: async (workspaceId: string, id: string): Promise<Blob> => {
    const res = await fetch(`${API_BASE}${base(workspaceId)}/card-transfers/${encodeURIComponent(id)}/receipt`, { credentials: 'include' });
    if (!res.ok) throw new AccountApiError(`HTTP_${res.status}`, res.status, null);
    return res.blob();
  },
  ledger: (workspaceId: string, page = 1, pageSize = 20) =>
    request<LedgerPage>(`${base(workspaceId)}/ledger?page=${page}&pageSize=${pageSize}`),
  receipt: (workspaceId: string, ledgerId: string) =>
    request<{ receipt: LedgerEntry }>(`${base(workspaceId)}/receipts/${encodeURIComponent(ledgerId)}`),
  /**
   * Sets the account currency while it can still change (view.currency_choice);
   * 409 CURRENCY_LOCKED, CURRENCY_PAYMENT_PENDING or CURRENCY_NOT_AVAILABLE otherwise.
   */
  setCurrency: (workspaceId: string, currency: string) =>
    request<Record<string, unknown>>(`${base(workspaceId)}/currency`, {
      method: 'PUT',
      body: JSON.stringify({ currency }),
    }),
  saveProfile: (workspaceId: string, profile: BillingProfile) =>
    request<{ billing_profile: BillingProfile }>(`${base(workspaceId)}/profile`, {
      method: 'PUT',
      body: JSON.stringify({ profile }),
    }),
  topup: (workspaceId: string, input: { amountMinor: number; currency: string; providerName?: string; callbackUrl: string }) =>
    request<TopupStarted>(`${base(workspaceId)}/topup`, { method: 'POST', body: JSON.stringify(input) }),
  verify: (workspaceId: string, paymentId: string, provider: string, params: Record<string, string>) =>
    request<VerifyOutcome>(`${base(workspaceId)}/payments/${encodeURIComponent(paymentId)}/verify`, {
      method: 'POST',
      body: JSON.stringify({ provider, params }),
    }),
  payment: (workspaceId: string, paymentId: string) =>
    request<PaymentStatus>(`${base(workspaceId)}/payments/${encodeURIComponent(paymentId)}`),
  plans: (workspaceId: string) => request<{ currency: string; plans: PlanOption[] }>(`${base(workspaceId)}/plans`),
  quote: (workspaceId: string, planId: string, interval: BillingInterval) =>
    request<PlanQuote>(`${base(workspaceId)}/quote?planId=${encodeURIComponent(planId)}&interval=${interval}`),
  buyPlan: (workspaceId: string, input: { planId: string; interval: BillingInterval; key: string; expectedNetMinor?: number; acknowledgeLocks?: boolean }) =>
    request<PlanResult>(`${base(workspaceId)}/plan`, { method: 'POST', body: JSON.stringify(input) }),
  /**
   * `expectedPeriodEnd` and `expectedPriceMinor`: the period and price the
   * page showed; a period renewed meanwhile renews nothing more, and another
   * price answers QUOTE_CHANGED.
   */
  renew: (workspaceId: string, expectedPeriodEnd?: string | null, expectedPriceMinor?: number | null) =>
    request<PlanResult>(`${base(workspaceId)}/renew`, {
      method: 'POST',
      body: JSON.stringify({
        ...(expectedPeriodEnd ? { expectedPeriodEnd } : {}),
        ...(expectedPriceMinor ? { expectedPriceMinor } : {}),
      }),
    }),
  upgrade: (workspaceId: string, planId: string, expectedNetMinor?: number) =>
    request<PlanResult>(`${base(workspaceId)}/upgrade`, { method: 'POST', body: JSON.stringify({ planId, expectedNetMinor }) }),
  /** `acknowledgeLocks`: the customer saw the downgrade report and accepted it. */
  change: (workspaceId: string, planId: string, interval: BillingInterval | null, expectedNetMinor?: number, acknowledgeLocks?: boolean) =>
    request<PlanResult>(`${base(workspaceId)}/change`, {
      method: 'POST',
      body: JSON.stringify({ planId, interval, expectedNetMinor, ...(acknowledgeLocks ? { acknowledgeLocks: true } : {}) }),
    }),
  /** What a plan locks here (default: the plan in force, i.e. what is locked now). Managers only. */
  lockReport: (workspaceId: string, planId?: string | null) =>
    request<LockReport>(`${base(workspaceId)}/lock-report${planId ? `?planId=${encodeURIComponent(planId)}` : ''}`),
  /** The latest export of locked data (owner only), or null. */
  lockedExport: (workspaceId: string) => request<{ job: LockedExportJob | null }>(`${base(workspaceId)}/locked-export`),
  /** Starts an export of what is locked now (owner only; 409 while one runs). */
  startLockedExport: (workspaceId: string, kinds?: string[]) =>
    request<{ job: LockedExportJob }>(`${base(workspaceId)}/locked-export`, {
      method: 'POST',
      body: JSON.stringify(kinds ? { kinds } : {}),
    }),
  /** A single-use download link for a completed export. */
  lockedExportDownloadUrl: async (workspaceId: string, jobId: string) => {
    const { token } = await request<{ token: string; expiresAt?: string | null }>(
      `${base(workspaceId)}/locked-export/${encodeURIComponent(jobId)}/download-token`,
      { method: 'POST' },
    );
    return `${API_BASE}/api/billing/account/locked-export/download?token=${encodeURIComponent(token)}`;
  },
  /** With a saved card the server asks Paddle first; the answer carries the card as it is now. */
  setAutoRenew: (workspaceId: string, enabled: boolean) =>
    request<{ auto_renew: boolean; card?: CardView | null }>(`${base(workspaceId)}/auto-renew`, {
      method: 'PUT',
      body: JSON.stringify({ enabled }),
    }),
  checkout: (
    workspaceId: string,
    input: {
      purpose: 'plan' | 'renewal' | 'upgrade' | 'ai_pack';
      planId?: string;
      /** An AI credit pack ('ai_pack'): which one, and the price the page showed. */
      packId?: string;
      expectedPriceMinor?: number;
      interval?: BillingInterval;
      currency: string;
      providerName?: string;
      callbackUrl: string;
      expectedNetMinor?: number;
      /** Save the card and renew with it (plan or renewal): the full price is charged. */
      autoRenew?: boolean;
      /** A plan: the report of what it locks was read and accepted (else 409 LOCKS_NOT_ACKNOWLEDGED while billing locks are on). */
      acknowledgeLocks?: boolean;
    },
  ) => request<TopupStarted>(`${base(workspaceId)}/checkout`, { method: 'POST', body: JSON.stringify(input) }),
  /** Upgrade now, charging the quoted difference to the saved card (exactly the total the button showed). */
  chargeCardUpgrade: (workspaceId: string, input: { planId: string; expectedNetMinor: number; expectedTotalMinor: number }) =>
    request<CardChargeResult>(`${base(workspaceId)}/card/charge`, {
      method: 'POST',
      body: JSON.stringify({ purpose: 'upgrade', ...input }),
    }),
  /** Paddle's transaction for changing the card (or paying a failed renewal with another one). */
  updateCard: (workspaceId: string, callbackUrl: string) =>
    request<{ clientCheckout: ClientCheckout; transactionId: string }>(`${base(workspaceId)}/card/update`, {
      method: 'POST',
      body: JSON.stringify({ callbackUrl }),
    }),
  removeCard: (workspaceId: string) => request<{ removed: boolean }>(`${base(workspaceId)}/card`, { method: 'DELETE' }),
  /** The AI wallet and the packs on offer (phase 5). */
  ai: (workspaceId: string) => request<AiSection>(`${base(workspaceId)}/ai`),
  /**
   * Buys an AI credit pack from the balance. `key` is the browser's key for
   * this purchase (a retry buys once); another price than `expectedPriceMinor`
   * answers QUOTE_CHANGED with the section as it is now (details.section).
   */
  buyAiPack: (workspaceId: string, input: { packId: string; expectedPriceMinor: number; key: string }) =>
    request<AiPackResult>(`${base(workspaceId)}/ai-pack`, { method: 'POST', body: JSON.stringify(input) }),
};

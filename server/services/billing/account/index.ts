// ============================================================================
// SIMPLE BILLING — prepaid accounts (docs/billing/SIMPLE_BILLING.md).
//
// A workspace has one account with a balance in one fixed currency. Money
// comes in through a gateway (a top-up, or a payment for a purchase) and is
// settled by ONE SQL function (billing_account_settle_payment, migration 259)
// that credits the net amount and writes the receipt in the same transaction.
//
// Nothing here trusts the browser for an amount: the payment row is created
// from server-known numbers before the redirect, and the gateway's own answer
// (verifyPayment, or its signed webhook) is compared with that row.
// ============================================================================

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { MAX_PAGE, isPastLastRow, wholeNumberIn } from '../../../lib/pageParams.js';
import { getProvider } from '../index.js';
import { getPlatformEdition } from '../../platformRegion.js';
import { getBillingRegion } from '../edition.js';
import { assignedPlanApplies } from '../planSelection.js';
import { normalizeCurrencyCode } from '../providers/minorAmount.js';
import {
  ALREADY_VERIFIED_STATUS,
  buildBoundVerifyParams,
  providerRefMatchesIntent,
} from '../gatewayVerification.js';
import { extractProviderRefCandidates, getProviderReferenceContract, requiresReferenceBinding } from '../providerBinding.js';
import { IRANIAN_PAYMENT_PROVIDERS } from '../../../../shared/edition.js';
import type { BillingProviderConfig, WebhookEvent } from '../types.js';
import type { Edition } from '../../../../shared/edition.js';
import { parseEmailAddress } from '../../../../shared/emailProviders.js';
import {
  BILLING_PROFILE_KEYS,
  SELLER_KEYS,
  cleanProfile,
  vatPercentFor,
  type AccountPaymentStatus,
  type BillingProfile,
  type SellerProfile,
} from '../../../../shared/simpleBilling.js';

const IRANIAN = new Set<string>(IRANIAN_PAYMENT_PROVIDERS);

export class AccountBillingError extends Error {
  constructor(
    public code: string,
    public status = 400,
    public details: Record<string, unknown> | null = null,
  ) {
    super(code);
    this.name = 'AccountBillingError';
  }
}

/**
 * The status of a failure outside this server that the customer must read
 * (a gateway's refusal and its reason, a storage that failed). Never 502 or
 * 504: Cloudflare, in front of the API, answers an origin's 502 or 504 with
 * its own error page, so the browser read "something went wrong" instead of
 * the reason (Zibal's 103, "the gateway is inactive", 2026-10-30).
 */
export const UPSTREAM_FAILURE_STATUS = 424;

export interface BillingSettingsRow {
  edition: Edition;
  seller: SellerProfile;
  vat_percent: Record<string, unknown>;
  receipt_prefix: string;
  ai_packs: Record<string, unknown>;
}

export interface AccountRow {
  workspace_id: string;
  currency: string;
  balance_minor: number;
  auto_renew: boolean;
  scheduled_plan_id: string | null;
  scheduled_interval: string | null;
  next_period_prepaid_minor: number | null;
  /** The period start a prepayment was made for (migration 261). */
  next_period_start: string | null;
  /** The live saved card (migration 262 keeps them): its gateway, Paddle customer and subscription. */
  card_provider: string | null;
  /** Kept after the card is gone: the next card checkout reuses the Paddle customer. */
  card_customer_id: string | null;
  card_subscription_id: string | null;
  billing_profile: BillingProfile;
  created_at: string;
  updated_at: string;
}

export interface AccountPaymentRow {
  id: string;
  workspace_id: string;
  provider: string;
  currency: string;
  amount_minor: number;
  net_minor: number;
  tax_minor: number;
  tax_percent: number | null;
  purpose: string;
  purpose_detail: Record<string, unknown>;
  /** What spending the payment on its purpose did (migration 261); null for a top-up. */
  purpose_result: Record<string, unknown> | null;
  status: AccountPaymentStatus;
  provider_ref: string | null;
  provider_payment_id: string | null;
  failure_reason: string | null;
  ledger_id: string | null;
  return_url: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
  verified_amount_minor: number | null;
  verified_at: string | null;
  refunded_minor: number;
  closed_at: string | null;
  /**
   * Where the payment came from (migration 262): a checkout the customer
   * paid; one that also saved a card (card_setup); a renewal Paddle charged
   * on the card by itself (card_renewal); a charge we asked Paddle for, or
   * one we did not expect (card_charge).
   */
  source: AccountPaymentSource;
  /** The saved card a card payment belongs to. */
  card_id: string | null;
  /** card_charge: when Paddle was asked to charge (from then on it is looked up, never asked again). */
  charge_requested_at: string | null;
  /** Why a card payment was credited but needs a person (amount_mismatch, unexpected_charge:<origin>, …). */
  review: string | null;
}

export type AccountPaymentSource = 'checkout' | 'card_setup' | 'card_renewal' | 'card_charge';

const PAYMENT_SOURCES = new Set<string>(['checkout', 'card_setup', 'card_renewal', 'card_charge']);

export interface LedgerRow {
  id: string;
  workspace_id: string;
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
  buyer: Record<string, unknown> | null;
  seller: Record<string, unknown> | null;
  description: Record<string, unknown>;
  /** Who acted: read by the Super Admin only (toWorkspaceLedger). */
  actor_id?: string | null;
  created_at: string;
  /** The plan a plan, renewal or upgrade row paid for (history only). */
  plan_name?: string | null;
  plan_localized?: Record<string, unknown> | null;
}

/** How long a gateway attempt may still be paid: an Iranian redirect is minutes, a card checkout up to 45. */
export const ACCOUNT_PAYMENT_TTL_MS = 60 * 60 * 1000;

/**
 * Gateways that end their own checkout, never our clock: an Apirone invoice
 * may be paid at the end of its hour and confirmed after it; it ends when
 * Apirone says so (its lookup answers `expired` when nothing arrived, and
 * verifyAccountPayment fails the payment then; money that arrived is
 * credited). So the return route never lapses one (isAccountPaymentLapsed),
 * and the account keeps its currency while one may still be credited
 * (GATEWAY_ENDED_PAYMENT_WINDOW_MS; migration 292).
 */
export const GATEWAY_ENDED_PROVIDERS: ReadonlySet<string> = new Set(['apirone']);

/**
 * How long after its creation a GATEWAY_ENDED_PROVIDERS payment that has not
 * succeeded may still be credited, whatever its status: the invoice's hour,
 * then an hour for the network's confirmation. Its account's currency does
 * not change meanwhile (accountCurrencyOpen, billing_account_choose_currency).
 */
export const GATEWAY_ENDED_PAYMENT_WINDOW_MS = 2 * ACCOUNT_PAYMENT_TTL_MS;

const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

function asRecord(v: unknown): Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}

function toAccount(row: Record<string, unknown>): AccountRow {
  return {
    workspace_id: String(row.workspace_id),
    currency: String(row.currency),
    balance_minor: num(row.balance_minor),
    auto_renew: row.auto_renew === true,
    scheduled_plan_id: (row.scheduled_plan_id as string | null) ?? null,
    scheduled_interval: (row.scheduled_interval as string | null) ?? null,
    next_period_prepaid_minor: row.next_period_prepaid_minor === null || row.next_period_prepaid_minor === undefined
      ? null
      : num(row.next_period_prepaid_minor),
    next_period_start: (row.next_period_start as string | null) ?? null,
    card_provider: (row.card_provider as string | null) ?? null,
    card_customer_id: (row.card_customer_id as string | null) ?? null,
    card_subscription_id: (row.card_subscription_id as string | null) ?? null,
    billing_profile: cleanProfile(row.billing_profile, BILLING_PROFILE_KEYS),
    created_at: String(row.created_at ?? ''),
    updated_at: String(row.updated_at ?? ''),
  };
}

export function toPayment(row: Record<string, unknown>): AccountPaymentRow {
  return {
    ...(row as unknown as AccountPaymentRow),
    amount_minor: num(row.amount_minor),
    net_minor: num(row.net_minor),
    tax_minor: num(row.tax_minor),
    tax_percent: row.tax_percent === null || row.tax_percent === undefined ? null : num(row.tax_percent),
    purpose_detail: asRecord(row.purpose_detail),
    purpose_result: row.purpose_result && typeof row.purpose_result === 'object'
      ? (row.purpose_result as Record<string, unknown>)
      : null,
    verified_amount_minor: row.verified_amount_minor === null || row.verified_amount_minor === undefined ? null : num(row.verified_amount_minor),
    refunded_minor: num(row.refunded_minor),
    // A row read before migration 262 (or a test double) is a checkout.
    source: PAYMENT_SOURCES.has(String(row.source)) ? (row.source as AccountPaymentSource) : 'checkout',
    card_id: (row.card_id as string | null | undefined) ?? null,
    charge_requested_at: (row.charge_requested_at as string | null | undefined) ?? null,
    review: (row.review as string | null | undefined) ?? null,
  };
}

/** A ledger row without its idempotency key, which nobody is sent. */
function toLedger(row: Record<string, unknown>): LedgerRow {
  const { idempotency_key: _key, ...rest } = row;
  return {
    ...(rest as unknown as LedgerRow),
    amount_minor: num(row.amount_minor),
    balance_after: num(row.balance_after),
    net_minor: row.net_minor === null || row.net_minor === undefined ? null : num(row.net_minor),
    tax_minor: row.tax_minor === null || row.tax_minor === undefined ? null : num(row.tax_minor),
    tax_percent: row.tax_percent === null || row.tax_percent === undefined ? null : num(row.tax_percent),
    description: asRecord(row.description),
  };
}

/**
 * The row as the workspace reads it: without who acted, and without what a
 * Super Admin wrote with a manual credit or debit (reason, category), which
 * the form promises to other admins only.
 */
function toWorkspaceLedger(row: LedgerRow): LedgerRow {
  const { actor_id: _actor, ...rest } = row;
  if (row.kind === 'admin_credit' || row.kind === 'admin_debit') return { ...rest, description: {} };
  const { approved_by: _approver, ...description } = row.description;
  return { ...rest, description };
}

function dbError(e: { message?: string } | null | undefined, fallback: string): never {
  throw new Error(e?.message || fallback);
}

// ─── Settings ──────────────────────────────────────────────────────────────

/** The running edition's billing settings; an edition with no row yet has empty ones. */
export async function getBillingSettings(config: ServerConfig, edition?: Edition): Promise<BillingSettingsRow> {
  const ed = edition ?? (await getPlatformEdition(config));
  const { data, error } = await getServiceClient(config)
    .from('billing_settings')
    .select('edition, seller, vat_percent, receipt_prefix, ai_packs')
    .eq('edition', ed)
    .maybeSingle();
  if (error) dbError(error, 'billing settings read failed');
  const row = asRecord(data);
  return {
    edition: ed,
    seller: cleanProfile(row.seller, SELLER_KEYS),
    vat_percent: asRecord(row.vat_percent),
    receipt_prefix: typeof row.receipt_prefix === 'string' && row.receipt_prefix ? row.receipt_prefix : 'R',
    ai_packs: asRecord(row.ai_packs),
  };
}

// ─── Accounts ──────────────────────────────────────────────────────────────

export async function readAccount(config: ServerConfig, workspaceId: string): Promise<AccountRow | null> {
  const { data, error } = await getServiceClient(config)
    .from('billing_accounts')
    .select('*')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) dbError(error, 'billing account read failed');
  return data ? toAccount(data as Record<string, unknown>) : null;
}

/** The account, created on first use in the region's currency (an existing one keeps its own). */
export async function ensureAccount(config: ServerConfig, workspaceId: string): Promise<AccountRow> {
  const existing = await readAccount(config, workspaceId);
  if (existing) return existing;
  const { currency } = await getBillingRegion(config);
  const { data, error } = await getServiceClient(config).rpc('billing_account_ensure', {
    p_workspace_id: workspaceId,
    p_currency: currency,
  });
  if (error) dbError(error, 'billing account create failed');
  const row = Array.isArray(data) ? data[0] : data;
  return toAccount(asRecord(row));
}

/** The currency this workspace pays in: its account's, else the region's. */
export async function accountCurrency(config: ServerConfig, workspaceId: string): Promise<string> {
  const account = await readAccount(config, workspaceId);
  if (account) return account.currency;
  return (await getBillingRegion(config)).currency;
}

export async function updateBillingProfile(
  config: ServerConfig,
  workspaceId: string,
  profile: unknown,
): Promise<AccountRow> {
  const clean = cleanProfile(profile, BILLING_PROFILE_KEYS);
  // Receipts go to this address, one RCPT TO: a comma list or a display name
  // ("a@x.com, b@y.com", any text with an "@") used to be stored as it was,
  // and then made every billing mail of the workspace fail (or, over SMTP,
  // go to each address in it).
  if (clean.invoice_email !== undefined) {
    const address = parseEmailAddress(clean.invoice_email);
    if (!address) throw new AccountBillingError('INVALID_INVOICE_EMAIL', 400, { field: 'invoice_email' });
    clean.invoice_email = address;
  }
  await ensureAccount(config, workspaceId);
  const { data, error } = await getServiceClient(config)
    .from('billing_accounts')
    .update({ billing_profile: clean, updated_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId)
    .select('*')
    .single();
  if (error) dbError(error, 'billing profile update failed');
  return toAccount(data as Record<string, unknown>);
}

// ─── What the workspace sees ──────────────────────────────────────────────

export interface AccountPlanView {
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

/** The plan the workspace is on now (Free when its subscription no longer applies). */
export async function currentPlanView(config: ServerConfig, workspaceId: string): Promise<AccountPlanView> {
  const sb = getServiceClient(config);
  const { data: sub, error: subError } = await sb
    .from('workspace_subscriptions')
    .select('plan_id, status, billing_interval, current_period_start, current_period_end, trial_end, free_fallback_at, cancel_at_period_end')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (subError) dbError(subError, 'subscription read failed');
  const applies = assignedPlanApplies(sub as Parameters<typeof assignedPlanApplies>[0]);
  const query = sb.from('billing_plans').select('id, slug, name, localized, is_free');
  const { data: plan, error: planError } = applies
    ? await query.eq('id', (sub as { plan_id: string }).plan_id).maybeSingle()
    : await query.eq('slug', 'free').eq('is_active', true).maybeSingle();
  if (planError) dbError(planError, 'plan read failed');
  const p = asRecord(plan);
  const s = asRecord(sub);
  return {
    plan_id: (p.id as string) ?? null,
    slug: (p.slug as string) ?? null,
    name: (p.name as string) ?? null,
    localized: asRecord(p.localized),
    is_free: p.is_free === true,
    status: applies ? ((s.status as string) ?? null) : null,
    billing_interval: applies ? ((s.billing_interval as string) ?? null) : null,
    current_period_start: applies ? ((s.current_period_start as string) ?? null) : null,
    current_period_end: applies ? ((s.current_period_end as string) ?? null) : null,
    trial_end: applies ? ((s.trial_end as string) ?? null) : null,
  };
}

export interface AccountView {
  edition: Edition;
  currency: string;
  balance_minor: number;
  auto_renew: boolean;
  billing_profile: BillingProfile;
  vat_percent: number | null;
  plan: AccountPlanView;
  has_account: boolean;
}

export async function getAccountView(config: ServerConfig, workspaceId: string): Promise<AccountView> {
  const [account, region, plan] = await Promise.all([
    readAccount(config, workspaceId),
    getBillingRegion(config),
    currentPlanView(config, workspaceId),
  ]);
  const currency = account?.currency ?? region.currency;
  const settings = await getBillingSettings(config, region.edition);
  return {
    edition: region.edition,
    currency,
    balance_minor: account?.balance_minor ?? 0,
    auto_renew: account?.auto_renew ?? false,
    billing_profile: account?.billing_profile ?? {},
    vat_percent: vatPercentFor(settings.vat_percent, currency),
    plan,
    has_account: Boolean(account),
  };
}

/** Puts the name (and its translations) of the plan `planOf` says beside each row that has one. */
async function namePlans(config: ServerConfig, rows: LedgerRow[], planOf: (row: LedgerRow) => string | null): Promise<void> {
  const planIds = [...new Set(rows.map(planOf).filter((id): id is string => Boolean(id)))];
  if (!planIds.length) return;
  const { data: plans } = await getServiceClient(config).from('billing_plans').select('id, name, localized').in('id', planIds);
  const byId = new Map(((plans as Record<string, unknown>[] | null) ?? []).map((p) => [String(p.id), p]));
  for (const row of rows) {
    const plan = byId.get(planOf(row) ?? '');
    row.plan_name = plan ? String(plan.name ?? '') : null;
    row.plan_localized = plan ? asRecord(plan.localized) : null;
  }
}

/** The account's history with who acted and what they wrote: for the Super Admin only. */
export async function listFullLedger(
  config: ServerConfig,
  workspaceId: string,
  page: { page: number; pageSize: number },
): Promise<{ items: LedgerRow[]; total: number; page: number; pageSize: number }> {
  const pageSize = wholeNumberIn(page.pageSize, 20, 1, 100);
  const current = wholeNumberIn(page.page, 1, 1, MAX_PAGE);
  const from = (current - 1) * pageSize;
  const { data, error, count } = await getServiceClient(config)
    .from('billing_account_ledger')
    .select('*', { count: 'exact' })
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .range(from, from + pageSize - 1);
  if (isPastLastRow(error)) {
    const all = await getServiceClient(config)
      .from('billing_account_ledger')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId);
    if (all.error) dbError(all.error, 'ledger read failed');
    return { items: [], total: all.count ?? 0, page: current, pageSize };
  }
  if (error) dbError(error, 'ledger read failed');
  const items = ((data as Record<string, unknown>[] | null) ?? []).map(toLedger);
  // The plan each row paid for, by name, so the history says what it was.
  await namePlans(config, items, (item) => item.plan_id);
  return {
    items,
    total: count ?? 0,
    page: current,
    pageSize,
  };
}

/** The account's history as the workspace reads it (toWorkspaceLedger). */
export async function listLedger(
  config: ServerConfig,
  workspaceId: string,
  page: { page: number; pageSize: number },
): Promise<{ items: LedgerRow[]; total: number; page: number; pageSize: number }> {
  const result = await listFullLedger(config, workspaceId, page);
  return { ...result, items: result.items.map(toWorkspaceLedger) };
}

/** One ledger row of this workspace that carries a receipt, as the workspace reads it, or null. */
export async function getReceipt(config: ServerConfig, workspaceId: string, ledgerId: string): Promise<LedgerRow | null> {
  const row = await getFullReceipt(config, workspaceId, ledgerId);
  return row ? toWorkspaceLedger(row) : null;
}

/** The same row with who acted: for the Super Admin only. */
export async function getFullReceipt(config: ServerConfig, workspaceId: string, ledgerId: string): Promise<LedgerRow | null> {
  const { data, error } = await getServiceClient(config)
    .from('billing_account_ledger')
    .select('*')
    .eq('id', ledgerId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) dbError(error, 'receipt read failed');
  if (!data) return null;
  const row = toLedger(data as Record<string, unknown>);
  if (!row.receipt_number) return null;
  // A payment made for a plan is booked as money in; the plan is what it was opened for.
  const paidFor = row.description.plan_id;
  await namePlans(config, [row], () => row.plan_id ?? (typeof paidFor === 'string' ? paidFor : null));
  return row;
}

// ─── Gateway attempts ──────────────────────────────────────────────────────

export async function createAccountPayment(
  config: ServerConfig,
  input: {
    workspaceId: string;
    provider: string;
    currency: string;
    netMinor: number;
    taxMinor: number;
    taxPercent: number | null;
    purpose?: string;
    purposeDetail?: Record<string, unknown>;
    createdBy: string | null;
    /** A checkout that also saves a card is 'card_setup'; every other checkout the default. */
    source?: Extract<AccountPaymentSource, 'checkout' | 'card_setup'>;
  },
): Promise<AccountPaymentRow> {
  const { data, error } = await getServiceClient(config)
    .from('billing_account_payments')
    .insert({
      // Only a card checkout names its source: every other row is the
      // column's default ('checkout'), written exactly as before 262.
      ...(input.source && input.source !== 'checkout' ? { source: input.source } : {}),
      workspace_id: input.workspaceId,
      provider: input.provider,
      currency: input.currency,
      amount_minor: input.netMinor + input.taxMinor,
      net_minor: input.netMinor,
      tax_minor: input.taxMinor,
      tax_percent: input.taxPercent,
      purpose: input.purpose ?? 'topup',
      purpose_detail: input.purposeDetail ?? {},
      status: 'pending',
      created_by: input.createdBy,
    })
    .select('*')
    .single();
  if (error) dbError(error, 'payment create failed');
  return toPayment(data as Record<string, unknown>);
}

export async function readAccountPayment(config: ServerConfig, paymentId: string): Promise<AccountPaymentRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(paymentId)) return null;
  const { data, error } = await getServiceClient(config)
    .from('billing_account_payments')
    .select('*')
    .eq('id', paymentId)
    .maybeSingle();
  if (error) dbError(error, 'payment read failed');
  return data ? toPayment(data as Record<string, unknown>) : null;
}

export async function patchAccountPayment(
  config: ServerConfig,
  paymentId: string,
  patch: Partial<Pick<AccountPaymentRow, 'provider_ref' | 'return_url' | 'status' | 'failure_reason' | 'closed_at'>>,
  onlyIfStatus?: AccountPaymentStatus,
): Promise<void> {
  let query = getServiceClient(config)
    .from('billing_account_payments')
    .update({ ...patch, updated_at: new Date().toISOString() })
    .eq('id', paymentId);
  if (onlyIfStatus) query = query.eq('status', onlyIfStatus);
  const { error } = await query;
  if (error) dbError(error, 'payment update failed');
}

/** Ends a pending attempt that did not succeed. A succeeded payment is never touched. */
export async function failAccountPayment(
  config: ServerConfig,
  paymentId: string,
  status: Exclude<AccountPaymentStatus, 'pending' | 'succeeded'>,
  reason: string,
): Promise<void> {
  await patchAccountPayment(config, paymentId, { status, failure_reason: reason.slice(0, 500) }, 'pending');
}

/**
 * An unpaid checkout past its window, which the return route ends. Never one
 * of GATEWAY_ENDED_PROVIDERS (Apirone): its gateway ends it, so a payment made
 * at the end of the invoice's hour is not reported failed and then credited.
 */
export function isAccountPaymentLapsed(payment: Pick<AccountPaymentRow, 'created_at' | 'provider'>, now = Date.now()): boolean {
  if (GATEWAY_ENDED_PROVIDERS.has(payment.provider)) return false;
  const at = Date.parse(payment.created_at);
  return Number.isFinite(at) && now - at > ACCOUNT_PAYMENT_TTL_MS;
}

export interface SettleResult {
  replayed: boolean;
  ledger_id: string;
  payment_id: string;
  receipt_number?: string;
  balance_minor?: number;
  /** The payment's purpose, and what spending it on that purpose did (migration 261). */
  purpose?: string;
  purpose_result?: Record<string, unknown> | null;
}

function rpcError(error: { message?: string }): never {
  const message = error.message || '';
  if (message.includes('billing_payment_amount_mismatch')) throw new AccountBillingError('PAYMENT_AMOUNT_MISMATCH', 409);
  if (message.includes('currency_mismatch')) throw new AccountBillingError('PAYMENT_CURRENCY_MISMATCH', 409);
  if (message.includes('billing_payment_reference_reused')) throw new AccountBillingError('PAYMENT_REFERENCE_REUSED', 409);
  if (message.includes('billing_payment_not_verified')) throw new AccountBillingError('PAYMENT_NOT_VERIFIED', 409);
  throw new Error(message || 'payment settlement failed');
}

/**
 * Records what the gateway confirmed (amount and currency as the GATEWAY
 * reported them, and its own transaction id) before anything is credited.
 * The transaction id is unique per provider: one real payment can settle
 * only one attempt.
 */
export async function recordAccountPaymentVerification(
  config: ServerConfig,
  input: { paymentId: string; amountMinor: number; currency: string; providerPaymentId: string },
): Promise<void> {
  const { error } = await getServiceClient(config).rpc('billing_account_record_verification', {
    p_payment_id: input.paymentId,
    p_amount_minor: input.amountMinor,
    p_currency: input.currency,
    p_provider_payment_id: input.providerPaymentId,
  });
  if (error) rpcError(error);
}

/** Credits a payment whose confirmation was recorded. Idempotent. */
export async function settleAccountPayment(config: ServerConfig, paymentId: string): Promise<SettleResult> {
  const { data, error } = await getServiceClient(config).rpc('billing_account_settle_payment', { p_payment_id: paymentId });
  if (error) rpcError(error);
  const settled = asRecord(data) as unknown as SettleResult;
  if (!settled.replayed) {
    // The receipt mail, and for a purchase the entitlements and plan mail,
    // after the money is committed; never in the way of the answer.
    void import('./effects.js')
      .then((m) => m.afterAccountSettlement(config, settled))
      .catch((e) => console.warn('[billing-account] after settlement:', e instanceof Error ? e.message : e));
  }
  return settled;
}

/**
 * Gateways whose confirmed amount is what finally ARRIVED, which may differ
 * from the invoice (crypto: the customer sent less or more): Apirone (owner,
 * 2026-11-01). What arrived is credited to the balance; the payment's
 * purpose (a plan, a renewal, an upgrade) is bought only when the balance
 * covers it, so an underpayment stays in the balance and an overpayment buys
 * the plan and keeps the rest.
 */
export const RECEIVED_AMOUNT_PROVIDERS: ReadonlySet<string> = new Set(['apirone']);

/**
 * Gateways whose callback is not signed (Apirone): it only says "look at this
 * invoice". It credits nothing by itself: the invoice it names must be the
 * payment's stored reference (anyone can make an invoice whose linkback
 * carries one of our payment ids), and the payment is then looked up exactly
 * as the customer's return does (verifyAccountPayment: the stored reference,
 * the server's amount, the gateway's own answer). The webhook route accepts
 * these besides its signed providers (routes/billing.ts).
 */
export const LOOKUP_WEBHOOK_PROVIDERS: ReadonlySet<string> = new Set(['apirone']);

/**
 * The amount the checkout was quoted for: for a RECEIVED_AMOUNT_PROVIDERS
 * payment whose amount was already set to what arrived, the original one
 * (purpose_detail.quoted_amount_minor), so the gateway's received amount is
 * always mapped against the invoice it was made for.
 */
function quotedAmountOf(payment: AccountPaymentRow): number {
  if (!RECEIVED_AMOUNT_PROVIDERS.has(payment.provider)) return payment.amount_minor;
  const quoted = Number(payment.purpose_detail.quoted_amount_minor);
  return Number.isSafeInteger(quoted) && quoted > 0 ? quoted : payment.amount_minor;
}

/**
 * Sets a pending, not yet confirmed payment's amount (and net) to what the
 * gateway finally received (migration 292, billing_account_set_received_amount;
 * the quoted amount is kept in purpose_detail.quoted_amount_minor). Resolves
 * the payment's amount now.
 */
async function setAccountPaymentReceivedAmount(config: ServerConfig, paymentId: string, amountMinor: number): Promise<number> {
  const { data, error } = await getServiceClient(config).rpc('billing_account_set_received_amount', {
    p_payment_id: paymentId,
    p_amount_minor: amountMinor,
  });
  if (error) throw new Error(error.message || 'received amount update failed');
  const row = asRecord(Array.isArray(data) ? data[0] : data);
  return num(row.amount_minor);
}

/** Records the gateway's confirmation, then credits it. */
async function confirmAndSettle(
  config: ServerConfig,
  payment: AccountPaymentRow,
  confirmed: { amountMinor: number; currency: string; providerPaymentId: string },
): Promise<SettleResult> {
  await recordAccountPaymentVerification(config, { paymentId: payment.id, ...confirmed });
  return settleAccountPayment(config, payment.id);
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
  /** With the reason NOT_PAID_YET: the gateway's page, where the payment can still be made. */
  paymentUrl?: string;
}

/** Adds what the payment was spent on to a success, so the return page can say whether it happened. */
async function withPurpose(config: ServerConfig, paymentId: string, outcome: VerifyOutcome): Promise<VerifyOutcome> {
  if (outcome.status !== 'succeeded') return outcome;
  const payment = await readAccountPayment(config, paymentId).catch(() => null);
  if (!payment || payment.purpose === 'topup') return outcome;
  return { ...outcome, purpose: payment.purpose, purposeResult: payment.purpose_result };
}

async function succeededOutcome(config: ServerConfig, ledgerId: string | null): Promise<VerifyOutcome> {
  let receiptNumber: string | null = null;
  let balance: number | undefined;
  if (ledgerId) {
    const { data } = await getServiceClient(config)
      .from('billing_account_ledger')
      .select('receipt_number, balance_after')
      .eq('id', ledgerId)
      .maybeSingle();
    const row = asRecord(data);
    receiptNumber = (row.receipt_number as string) ?? null;
    balance = row.balance_after === undefined ? undefined : num(row.balance_after);
  }
  return { status: 'succeeded', ledgerId, receiptNumber, balanceMinor: balance };
}

function settledOutcome(settled: SettleResult): VerifyOutcome {
  return {
    status: 'succeeded',
    ledgerId: settled.ledger_id,
    receiptNumber: settled.receipt_number ?? null,
    balanceMinor: settled.balance_minor,
  };
}

/**
 * Gateways whose verify is keyed by the checkout reference stored on the
 * payment (bound fail-closed before the call): ZarinPal's authority, Zibal's
 * trackId, NextPay's trans_id, IDPay's payment id, PayPing's payment code
 * (with the callback's payment reference, which PayPing refuses for another
 * code). An "already verified" answer (ZarinPal 101, Zibal 201, NextPay -49,
 * IDPay 101 / 200, PayPing 409 code 110) can only be about this payment.
 * It is what a retry gets when the first verify took the money but its
 * answer was lost (restart, network cut, the 20 s timeout), so it settles a
 * PENDING payment that recorded no confirmation yet, under the same checks
 * as a first success (the amount the gateway or the server-bound request
 * confirms, unique gateway transaction id). SEP verifies by a second,
 * unbound reference (RefNum) and keeps the strict rule.
 */
const AUTHORITY_KEYED_VERIFY = new Set(['zarinpal', 'zarinpal_test', 'zibal', 'zibal_test', 'nextpay', 'idpay', 'idpay_test', 'payping']);

function acceptsAlreadyVerified(payment: AccountPaymentRow): boolean {
  return AUTHORITY_KEYED_VERIFY.has(payment.provider)
    && payment.status === 'pending'
    && !payment.verified_at
    && Boolean((payment.provider_ref || '').trim());
}

/**
 * The AUTHORITY_KEYED_VERIFY gateways that need nothing but the stored
 * reference, so the server may ask them without the customer (recheck.ts).
 * PayPing is not one: its verify needs the payment reference that only the
 * customer's return carries.
 */
export const RETURN_BY_REFERENCE_PROVIDERS: ReadonlySet<string> = new Set([...AUTHORITY_KEYED_VERIFY].filter((name) => name !== 'payping'));

/**
 * What the customer's return would carry for this payment, from its stored
 * reference (and, for IDPay, which verifies the pair, the order id sent at
 * checkout: the payment's id); null when the gateway cannot be asked so.
 */
export function returnParamsOf(payment: Pick<AccountPaymentRow, 'id' | 'provider' | 'provider_ref'>): Record<string, string> | null {
  const ref = (payment.provider_ref || '').trim();
  if (!ref || !RETURN_BY_REFERENCE_PROVIDERS.has(payment.provider)) return null;
  return { [getProviderReferenceContract(payment.provider).callbackKeys[0]]: ref, order_id: payment.id };
}

/** verifyAccountPayment's reason when the gateway has seen no payment yet (the page then says so, with the way back to it). */
export const NOT_PAID_YET = 'not_paid_yet';

/** verifyAccountPayment's reason when a gateway did not answer an `onlyConfirm` question. */
export const GATEWAY_UNREACHABLE = 'gateway_unreachable';

/** Card gateways send back their own reference; Iranian gateways must echo ours exactly. */
function isCardGateway(providerName: string): boolean {
  return !IRANIAN.has(providerName);
}

/**
 * The customer came back from the gateway: ask the gateway about exactly the
 * checkout bound to this payment (the STORED reference, the SERVER amount),
 * record its confirmation, then credit it.
 *
 *   - a payment whose confirmation was already recorded is credited from that
 *     record, without asking the gateway again (an Iranian gateway takes the
 *     money at verify; a settlement that failed afterwards is finished here);
 *   - a callback naming another checkout fails nothing and settles nothing; a
 *     card return without any reference is looked up by the stored one;
 *   - "not paid yet" stays pending; only a definitive cancel/fail ends it;
 *   - an "already verified" answer never settles an attempt that has no
 *     recorded confirmation of its own: the gateway transaction may be
 *     another attempt's (SEP verifies by an unbound reference). The
 *     gateways whose verify is keyed by this payment's own bound reference
 *     are the exception (acceptsAlreadyVerified, AUTHORITY_KEYED_VERIFY);
 *   - a gateway transaction already recorded for another payment is refused
 *     (unique per provider): one real payment settles one attempt;
 *   - a charge made on a saved card has no checkout to ask about: an upgrade
 *     charge is looked up on the card's subscription (resolveCardCharge), a
 *     renewal Paddle charged is settled by its own events only;
 *   - asked without the customer (`onlyConfirm`, recheck.ts), only a
 *     confirmation has an effect: any other answer, or none, leaves the
 *     payment exactly as it is.
 */
export async function verifyAccountPayment(
  config: ServerConfig,
  input: {
    payment: AccountPaymentRow;
    providerConfig: BillingProviderConfig;
    params: unknown;
    onlyConfirm?: boolean;
  },
): Promise<VerifyOutcome> {
  const { payment } = input;
  if (payment.status === 'succeeded') return withPurpose(config, payment.id, await succeededOutcome(config, payment.ledger_id));
  if (payment.source === 'card_charge') {
    // Loaded on use: card.ts imports this module.
    const { resolveCardCharge } = await import('./card.js');
    return resolveCardCharge(config, payment);
  }
  if (payment.source === 'card_renewal' && !payment.verified_at) {
    if (payment.status !== 'pending') return { status: 'failed', reason: payment.failure_reason || payment.status };
    return { status: 'pending', reason: 'card_renewal' };
  }
  if (payment.verified_at) return withPurpose(config, payment.id, settledOutcome(await settleAccountPayment(config, payment.id)));

  const provider = getProvider(payment.provider);
  if (!provider?.verifyPayment) return { status: 'pending', reason: 'webhook_only' };

  const bindable = { provider_name: payment.provider, provider_ref: payment.provider_ref };
  const card = isCardGateway(payment.provider);
  const candidates = extractProviderRefCandidates(payment.provider, input.params);
  if (!(card && candidates.length === 0)) {
    const binding = providerRefMatchesIntent(bindable, input.params);
    if (binding.ok === false) return { status: 'failed', reason: 'REFERENCE_MISMATCH' };
  }

  let result: Awaited<ReturnType<typeof provider.verifyPayment>>;
  try {
    result = await provider.verifyPayment(
      input.providerConfig,
      buildBoundVerifyParams(bindable, input.params, quotedAmountOf(payment)),
    );
  } catch (e) {
    if (!input.onlyConfirm) throw e;
    console.warn(`[billing-account] payment=${payment.id} provider=${payment.provider} not asked again now:`, e instanceof Error ? e.message : e);
    return { status: 'pending', reason: GATEWAY_UNREACHABLE };
  }

  if (!result.verified) {
    if (input.onlyConfirm) return { status: 'pending' };
    const status = result.status || 'pending';
    if (payment.status === 'pending' && (status === 'canceled' || status === 'failed' || status === 'expired')) {
      await failAccountPayment(config, payment.id, status === 'canceled' ? 'canceled' : 'failed', `gateway_${status}`);
      return { status: 'failed', reason: `gateway_${status}` };
    }
    if (payment.status !== 'pending') return { status: 'failed', reason: payment.failure_reason || payment.status };
    if (result.notPaidYet) return { status: 'pending', reason: NOT_PAID_YET, ...(result.paymentUrl ? { paymentUrl: result.paymentUrl } : {}) };
    return { status: 'pending' };
  }

  if (result.status === ALREADY_VERIFIED_STATUS && !acceptsAlreadyVerified(payment)) {
    console.error(`[billing-account] REVIEW payment=${payment.id} provider=${payment.provider} gateway says already verified, but this attempt recorded no confirmation`);
    return { status: 'pending', reason: 'gateway_already_verified' };
  }

  const confirmed = typeof result.amount === 'number' && Number.isFinite(result.amount) ? result.amount : null;
  // Iranian gateways answer in Rial without naming it; card gateways name it.
  const currency = normalizeCurrencyCode(result.currency) || payment.currency;
  const gatewayTxn = (result.paymentId || result.providerRef || payment.provider_ref || '').trim();
  if (confirmed === null && result.status === ALREADY_VERIFIED_STATUS) {
    // The gateway took the money earlier but does not say how much now: a
    // person checks it against the gateway's panel; the payment is not failed.
    console.error(`[billing-account] REVIEW payment=${payment.id} provider=${payment.provider} gateway says already verified but reports no amount`);
    return { status: 'pending', reason: 'gateway_already_verified' };
  }
  let expected = payment.amount_minor;
  if (confirmed !== null && confirmed > 0 && confirmed !== expected && result.receivedFinal === true
      && RECEIVED_AMOUNT_PROVIDERS.has(payment.provider) && currency === payment.currency && gatewayTxn) {
    // What arrived is what is credited (RECEIVED_AMOUNT_PROVIDERS).
    try {
      expected = await setAccountPaymentReceivedAmount(config, payment.id, confirmed);
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      // Another check recorded the confirmation meanwhile: the next one
      // settles it from that record.
      if (message.includes('billing_payment_already_verified')) return { status: 'pending', reason: 'confirmation_recorded' };
      // Anything else (a lock timeout, a lost connection, a refusal) is
      // thrown: the return answers 500 and is asked again, the callback is
      // not acknowledged and Apirone sends it again. Never left pending
      // quietly: nothing else looks an Apirone payment up again.
      console.error(`[billing-account] REVIEW payment=${payment.id} provider=${payment.provider} received ${confirmed} ${currency} of ${payment.amount_minor}; not recorded: ${message}`);
      throw e;
    }
    console.warn(`[billing-account] payment=${payment.id} provider=${payment.provider} received ${confirmed} ${currency} for ${payment.amount_minor}: credited as received`);
  }
  if (confirmed === null || confirmed !== expected || currency !== payment.currency || !gatewayTxn) {
    console.error(`[billing-account] REVIEW payment=${payment.id} provider=${payment.provider} gateway ${confirmed} ${currency} ref=${gatewayTxn || '-'} != ${payment.amount_minor} ${payment.currency}`);
    if (input.onlyConfirm) return { status: 'pending', reason: 'PAYMENT_AMOUNT_MISMATCH' };
    if (payment.status === 'pending') await failAccountPayment(config, payment.id, 'failed', 'gateway_amount_mismatch');
    return { status: 'failed', reason: 'PAYMENT_AMOUNT_MISMATCH' };
  }

  try {
    return withPurpose(
      config,
      payment.id,
      settledOutcome(await confirmAndSettle(config, payment, { amountMinor: confirmed, currency, providerPaymentId: gatewayTxn })),
    );
  } catch (e) {
    if (e instanceof AccountBillingError && e.code === 'PAYMENT_REFERENCE_REUSED') {
      console.error(`[billing-account] REVIEW payment=${payment.id} provider=${payment.provider} gateway transaction ${gatewayTxn} already settled another payment`);
      return { status: 'failed', reason: 'PAYMENT_REFERENCE_REUSED' };
    }
    throw e;
  }
}

/**
 * A signed provider webhook about one of our payments (its custom metadata
 * carries the payment id where invoices carry an intent id, or a refund names
 * its transaction): a payment of this provider and workspace in the full
 * amount is credited; a refund takes its credit back.
 */
export async function handleAccountPaymentWebhook(
  config: ServerConfig,
  input: {
    providerName: string;
    workspaceId: string;
    event: WebhookEvent;
    payment: AccountPaymentRow;
    /** The configuration the event was verified with (a LOOKUP_WEBHOOK_PROVIDERS payment is looked up with it). */
    providerConfig?: BillingProviderConfig;
  },
): Promise<'settled' | 'replayed' | 'refunded' | 'ignored' | 'mismatch'> {
  const { payment, event } = input;
  if (payment.workspace_id !== input.workspaceId || payment.provider !== input.providerName) {
    throw new AccountBillingError('WEBHOOK_PAYMENT_MISMATCH', 400);
  }

  if (event.type === 'refund_processed') {
    // Paddle reports each refund (its adjustment id, its amount); Stripe,
    // PayPal and Lemon Squeezy the running total refunded on the payment, so
    // the new part is that total minus what was already taken back. That
    // difference is taken in SQL under the payment's lock (299), never from
    // this row read before it: two partial refunds processed at once would
    // otherwise both count from nothing and take back too much.
    let refundId: string;
    let amount: number | null;
    let call: { name: string; args: Record<string, unknown> };
    if (event.refundId) {
      refundId = event.refundId;
      amount = typeof event.amount === 'number' ? event.amount : null;
      call = { name: 'billing_account_refund_payment', args: { p_payment_id: payment.id, p_refund_id: refundId, p_amount_minor: amount } };
    } else if (typeof event.refundedTotal === 'number') {
      amount = event.refundedTotal;
      // The id SQL records it under (total:<payment id>:<n>, 299) comes back with the result.
      refundId = `total:${payment.id}:${event.refundedTotal}`;
      call = { name: 'billing_account_refund_payment_to_total', args: { p_payment_id: payment.id, p_refunded_total: amount } };
    } else {
      refundId = (event.providerEventId || '').trim();
      amount = typeof event.amount === 'number' ? event.amount : null;
      call = { name: 'billing_account_refund_payment', args: { p_payment_id: payment.id, p_refund_id: refundId, p_amount_minor: amount } };
    }
    if (!refundId || amount === null || !Number.isFinite(amount) || amount <= 0) return 'ignored';
    const { data, error } = await getServiceClient(config).rpc(call.name, call.args);
    if (error) {
      if (error.message?.includes('billing_refund_unsettled_payment')) {
        console.warn(`[billing-account] refund ${refundId} payment=${payment.id} provider=${payment.provider}: the payment is ${payment.status}, not settled; not acknowledged, so the gateway sends it again`);
      }
      throw new Error(error.message || 'refund failed');
    }
    const res = asRecord(data);
    // A running total already covered (an earlier total, or this one again): nothing taken.
    if (res.ignored === true) return 'ignored';
    if (typeof res.amount_minor === 'number') amount = res.amount_minor;
    if (typeof res.refund_id === 'string' && res.refund_id) refundId = res.refund_id;
    if (payment.purpose === 'ai_pack' && (num(res.pack_returned_minor) > 0 || num(res.shortfall_minor) > 0)) {
      // An AI credit pack (phase 5): its unused credit was reclaimed and its
      // price share returned to the balance first; what was already used stays a shortfall.
      console.error(`[billing-account] REVIEW refund payment=${payment.id} provider=${payment.provider} ai pack returned ${num(res.pack_returned_minor)}, reclaimed ${num(res.pack_reclaimed_wallet)}; shortfall ${num(res.shortfall_minor)}`);
    } else if (num(res.shortfall_minor) > 0) {
      console.error(`[billing-account] REVIEW refund payment=${payment.id} provider=${payment.provider} could not take back ${res.shortfall_minor} (already spent)`);
    }
    if (event.chargeback) await afterChargeback(config, payment, refundId, amount);
    else if (res.replayed !== true) await afterCardRefund(config, payment, refundId);
    return res.replayed === true ? 'replayed' : 'refunded';
  }

  if (event.type !== 'payment_succeeded') return 'ignored';
  if (LOOKUP_WEBHOOK_PROVIDERS.has(payment.provider)) {
    const named = (event.providerRef || '').trim();
    if (!named || named !== (payment.provider_ref || '').trim()) {
      console.error(`[billing-account] REVIEW webhook payment=${payment.id} provider=${payment.provider} names ${named || '-'}, not its checkout ${payment.provider_ref || '-'}`);
      return 'mismatch';
    }
    if (!input.providerConfig) throw new Error(`${payment.provider}: the webhook's provider configuration is missing`);
    const wasSettled = payment.status === 'succeeded';
    // The event's own amount and status are never used: the stored reference is looked up.
    const outcome = await verifyAccountPayment(config, { payment, providerConfig: input.providerConfig, params: {} });
    if (outcome.status === 'succeeded') return wasSettled ? 'replayed' : 'settled';
    if (outcome.status === 'failed') return 'mismatch';
    // The callback's lookup found the invoice final, but the payment is not
    // settled yet (this lookup does not show it final yet, or another check
    // is recording it): thrown, so the route does not acknowledge it and
    // Apirone sends it again (every 5 TRON blocks). Acknowledging it would
    // leave the money uncredited: nothing else looks the invoice up again.
    throw new Error(`${payment.provider}: invoice ${named} is final but payment ${payment.id} is still pending (${outcome.reason || 'not final in the lookup'})`);
  }
  // A Paddle transaction is the checkout bound to this payment, or not this
  // payment at all: one a subscription made carries the checkout's intent_id
  // in its copied custom_data, and must never read as a replay of it (P5).
  const reported = (event.providerPaymentId || event.providerRef || '').trim();
  if (CARD_EVENT_PROVIDERS.has(payment.provider) && (!reported || reported !== payment.provider_ref)) {
    console.error(`[billing-account] REVIEW webhook payment=${payment.id} provider=${payment.provider} transaction ${reported || '-'} is not its checkout ${payment.provider_ref || '-'}`);
    return 'mismatch';
  }
  if (payment.status === 'succeeded') return 'replayed';
  if (payment.verified_at) {
    const settled = await settleAccountPayment(config, payment.id);
    return settled.replayed ? 'replayed' : 'settled';
  }
  const amount = typeof event.amount === 'number' && Number.isFinite(event.amount) ? event.amount : null;
  const currency = normalizeCurrencyCode(event.currency) || '';
  const gatewayTxn = (event.providerPaymentId || event.providerRef || '').trim();
  if (amount === null || amount !== payment.amount_minor || currency !== payment.currency || !gatewayTxn) {
    // Retrying cannot change what the provider reports: acknowledged, never
    // credited, and logged for review (the money is real but not this amount).
    console.error(`[billing-account] REVIEW webhook payment=${payment.id} provider=${payment.provider} amount ${amount} ${currency} != ${payment.amount_minor} ${payment.currency}`);
    return 'mismatch';
  }
  try {
    const settled = await confirmAndSettle(config, payment, { amountMinor: amount, currency, providerPaymentId: gatewayTxn });
    return settled.replayed ? 'replayed' : 'settled';
  } catch (e) {
    if (e instanceof AccountBillingError && e.code === 'PAYMENT_REFERENCE_REUSED') {
      console.error(`[billing-account] REVIEW webhook payment=${payment.id} transaction ${gatewayTxn} already settled another payment`);
      return 'mismatch';
    }
    throw e;
  }
}

/** Gateways whose transactions can come from a saved card's subscription (phase 3b). */
const CARD_EVENT_PROVIDERS = new Set(['paddle', 'paddle_sandbox']);

/**
 * A chargeback took a payment's money back (recorded above as a refund): the
 * card it came from (the payment's own, else the workspace's live card on the
 * same gateway) stops at once, so nothing more is charged to it, and a person
 * looks at it. The card is marked canceling first (which also turns
 * auto-renew off), so the job retries a cancel Paddle did not confirm. Never
 * throws: the refund is recorded.
 */
async function afterChargeback(config: ServerConfig, payment: AccountPaymentRow, refundId: string, amount: number): Promise<void> {
  console.error(`[billing-account] REVIEW chargeback ${refundId} payment=${payment.id} provider=${payment.provider} ${amount} ${payment.currency} taken back`);
  if (!CARD_EVENT_PROVIDERS.has(payment.provider)) return;
  try {
    // Loaded on use: card.ts imports this module.
    const card = await import('./card.js');
    const live = payment.card_id ? null : await card.readLiveCard(config, payment.workspace_id);
    const cardId = payment.card_id ?? (live && live.provider === payment.provider ? live.id : null);
    if (!cardId) return;
    const { error } = await getServiceClient(config).rpc('billing_card_set_status', {
      p_card_id: cardId,
      p_status: 'canceling',
      p_reason: 'chargeback',
    });
    if (error) throw new Error(error.message || 'card status update failed');
    if (!(await card.cancelCardNow(config, cardId, 'chargeback'))) {
      console.error(`[billing-account] REVIEW chargeback ${refundId}: card ${cardId} not cancelled at Paddle yet (the job retries it)`);
    }
  } catch (e) {
    console.error(`[billing-account] REVIEW chargeback ${refundId}: card not stopped:`, e instanceof Error ? e.message : e);
  }
}

/**
 * A person refunded a renewal the card paid, in Paddle: the card does not
 * charge that period again on its own. The refund gives back the prepaid
 * next period, which auto-renew would otherwise have Paddle charge again
 * within the hour, so auto-renew goes off; the reconciler then schedules the
 * cancel at Paddle's next billing date (the plan runs to its end), and the
 * customer may turn it back on. Other refunds (a stray charge, a top-up, a
 * renewal that renewed nothing: kept in the balance for review, such as one
 * Paddle charged for a period already paid) change nothing. Never throws:
 * the refund is recorded.
 */
async function afterCardRefund(config: ServerConfig, payment: AccountPaymentRow, refundId: string): Promise<void> {
  if (!CARD_EVENT_PROVIDERS.has(payment.provider) || payment.source === 'checkout' || payment.purpose !== 'renewal') return;
  if (payment.review || (payment.purpose_result && 'error' in payment.purpose_result)) return;
  try {
    // Loaded on use: card.ts imports this module.
    const card = await import('./card.js');
    const live = await card.readLiveCard(config, payment.workspace_id);
    if (!live || live.provider !== payment.provider) return;
    const { data, error } = await getServiceClient(config)
      .from('billing_accounts')
      .update({ auto_renew: false, updated_at: new Date().toISOString() })
      .eq('workspace_id', payment.workspace_id)
      .eq('auto_renew', true)
      .select('workspace_id');
    if (error) throw new Error(error.message || 'auto-renew update failed');
    if (!(data as unknown[] | null)?.length) return;
    console.error(`[billing-account] REVIEW refund ${refundId} payment=${payment.id} source=${payment.source}: auto-renew turned off; card ${live.id} stops at Paddle's next billing date`);
    await card.syncWorkspaceCard(config, payment.workspace_id);
  } catch (e) {
    console.error(`[billing-account] REVIEW refund ${refundId}: auto-renew not turned off:`, e instanceof Error ? e.message : e);
  }
}

/**
 * The account payment a provider transaction is about (refunds name the
 * transaction, not our id). `provider_payment_id` is written when a payment
 * is confirmed. A Paddle payment's stored reference is the transaction itself,
 * so one that is not confirmed yet is found by it: its refund is then refused
 * (billing_refund_unsettled_payment) and delivered again, never taken for
 * another installation's.
 */
export async function findAccountPaymentByProviderPayment(
  config: ServerConfig,
  providerName: string,
  providerPaymentId: string,
): Promise<AccountPaymentRow | null> {
  if (!providerPaymentId) return null;
  const columns = CARD_EVENT_PROVIDERS.has(providerName) ? ['provider_payment_id', 'provider_ref'] : ['provider_payment_id'];
  for (const column of columns) {
    const { data, error } = await getServiceClient(config)
      .from('billing_account_payments')
      .select('*')
      .eq('provider', providerName)
      .eq(column, providerPaymentId)
      .maybeSingle();
    if (error) dbError(error, 'payment read failed');
    if (data) return toPayment(data as Record<string, unknown>);
  }
  return null;
}

/** A payment the customer opened a checkout for (as opposed to a charge on a saved card). */
export function isCheckoutPayment(payment: Partial<Pick<AccountPaymentRow, 'source'>>): boolean {
  return !payment.source || payment.source === 'checkout' || payment.source === 'card_setup';
}

/** Iranian bank checkouts expire on their own within minutes; card checkouts may stay payable. */
export const SHORT_LIVED_CHECKOUT_PROVIDERS: readonly string[] = IRANIAN_PAYMENT_PROVIDERS;

/**
 * Ends an attempt nobody paid within its window. A card checkout is closed at
 * the provider first (best effort), so it cannot be paid later from an old
 * tab; a confirmed close lets the attempt be pruned after 30 days.
 *
 * Only a checkout expires: a charge on a saved card (an upgrade charge, a
 * renewal Paddle made) has no checkout to close, and Paddle may have taken
 * it; it is resolved by looking it up (card.ts), never ended here.
 */
export async function expireAccountPayment(
  config: ServerConfig,
  payment: AccountPaymentRow,
  providerConfig: BillingProviderConfig | null,
): Promise<void> {
  if (!isCheckoutPayment(payment)) return;
  await failAccountPayment(config, payment.id, 'expired', 'expired');
  const provider = getProvider(payment.provider);
  if (!payment.provider_ref || !provider?.closeCheckout || !providerConfig) return;
  const closed = await provider.closeCheckout(providerConfig, payment.provider_ref).catch(() => false);
  if (closed) await patchAccountPayment(config, payment.id, { closed_at: new Date().toISOString() });
}

/** Whether a provider's checkout must be bound to a reference before it may be reported as open. */
export function accountPaymentNeedsBinding(providerName: string): boolean {
  return requiresReferenceBinding(providerName);
}

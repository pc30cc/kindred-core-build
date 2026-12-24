/**
 * SIMPLE BILLING — checkouts whose gateway was not heard when the customer
 * came back (docs/billing/SIMPLE_BILLING.md, Background work; job.ts runs it
 * every 5 minutes under its own lease).
 *
 * An Iranian gateway is confirmed by asking it on the customer's return. When
 * it does not answer then and the page is closed, nobody asks again, though
 * the money was taken. This step asks for the customer, exactly as the return
 * does (verifyAccountPayment: the stored reference, the server's amount, the
 * same settlement with the same mails, plan and entitlements).
 *
 *   - Only a confirmation has an effect (`onlyConfirm`): "not paid", an error
 *     or silence leaves the payment as it is, for the customer's own return.
 *   - Only gateways whose verify needs nothing but the stored reference
 *     (returnParamsOf). Never SEP (an unbound second reference), PayPing
 *     (its verify needs the reference only the return carries), the card
 *     gateways (their webhooks come again) or Apirone (its callback does).
 *   - A payment whose confirmation is recorded but not booked yet is booked
 *     from that record, whatever its gateway: nobody is asked.
 *   - Two processes, or this step and the return at the same moment, book
 *     once: the settlement takes the payment's row lock.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { resolveNamedBillingConfig } from '../index.js';
import {
  GATEWAY_UNREACHABLE,
  RETURN_BY_REFERENCE_PROVIDERS,
  returnParamsOf,
  settleAccountPayment,
  toPayment,
  verifyAccountPayment,
  type AccountPaymentRow,
} from './index.js';

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
/** The job's rhythm (job.ts DUE_TICK_MS): the width of an hourly turn. */
export const RECHECK_TICK_MS = 5 * MINUTE_MS;
/** The gateway's own page is over by then: a payment still being made is never asked about. */
export const RECHECK_MIN_AGE_MS = 15 * MINUTE_MS;
export const RECHECK_MAX_AGE_MS = 24 * HOUR_MS;
/** Gateway questions and bookings of one pass, one after the other. */
export const RECHECK_LIMIT = 50;
const READ_LIMIT = 500;

export interface RecheckReport {
  asked: number;
  settled: number;
  errors: string[];
}

/** Every pass in a payment's first hour, then the one pass that falls right after each full hour of its age. */
export function isRecheckDue(createdAt: string, now: number): boolean {
  const age = now - Date.parse(createdAt);
  if (!(age >= RECHECK_MIN_AGE_MS && age < RECHECK_MAX_AGE_MS)) return false;
  return age < HOUR_MS || age % HOUR_MS < RECHECK_TICK_MS;
}

/** One payment of every workspace, then the second of each, …: one workspace's open checkouts never keep the others' waiting. */
function fairOrder(rows: AccountPaymentRow[]): AccountPaymentRow[] {
  const seen = new Map<string, number>();
  return rows
    .map((row) => {
      const turn = seen.get(row.workspace_id) ?? 0;
      seen.set(row.workspace_id, turn + 1);
      return { row, turn };
    })
    .sort((a, b) => a.turn - b.turn)
    .map(({ row }) => row);
}

async function openCheckouts(config: ServerConfig, now: number): Promise<AccountPaymentRow[]> {
  const pending = () => getServiceClient(config)
    .from('billing_account_payments')
    .select('*')
    .eq('status', 'pending')
    .eq('source', 'checkout')
    .gt('created_at', new Date(now - RECHECK_MAX_AGE_MS).toISOString())
    .lte('created_at', new Date(now - RECHECK_MIN_AGE_MS).toISOString());
  const [confirmed, open] = await Promise.all([
    pending().not('verified_at', 'is', null).order('created_at', { ascending: false }).limit(READ_LIMIT),
    pending().is('verified_at', null).not('provider_ref', 'is', null)
      .in('provider', [...RETURN_BY_REFERENCE_PROVIDERS]).order('created_at', { ascending: false }).limit(READ_LIMIT),
  ]);
  for (const { error } of [confirmed, open]) if (error) throw new Error(error.message || 'open payments read failed');
  const due = (rows: unknown): AccountPaymentRow[] => ((rows as Record<string, unknown>[] | null) ?? [])
    .map(toPayment)
    .filter((p) => isRecheckDue(p.created_at, now));
  return [...due(confirmed.data), ...fairOrder(due(open.data))].slice(0, RECHECK_LIMIT);
}

export async function recheckOpenCheckouts(config: ServerConfig, now: number = Date.now()): Promise<RecheckReport> {
  const report: RecheckReport = { asked: 0, settled: 0, errors: [] };
  /** Gateways that did not answer in this pass: not asked again before the next one. */
  const silent = new Set<string>();
  for (const payment of await openCheckouts(config, now)) {
    try {
      if (payment.verified_at) {
        if (!(await settleAccountPayment(config, payment.id)).replayed) report.settled += 1;
        continue;
      }
      if (silent.has(payment.provider)) continue;
      const params = returnParamsOf(payment);
      if (!params) continue;
      const gateway = await resolveNamedBillingConfig(config.supabaseUrl, config.supabaseServiceRoleKey, payment.workspace_id, payment.provider);
      if (!gateway || gateway.provider.name !== payment.provider) continue;
      report.asked += 1;
      const outcome = await verifyAccountPayment(config, { payment, providerConfig: gateway.config, params, onlyConfirm: true });
      if (outcome.reason === GATEWAY_UNREACHABLE) silent.add(payment.provider);
      if (outcome.status === 'succeeded') report.settled += 1;
    } catch (e) {
      report.errors.push(`payment ${payment.id}: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  return report;
}

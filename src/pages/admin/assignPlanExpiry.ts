import type { SubscriptionRow } from '@/hooks/usePlans';

/**
 * The "expires at" field of Super Admin's assign-plan dialog (UsersPage).
 *
 * The field is a date input (YYYY-MM-DD), but a subscription ends at a
 * moment. Pre-filling it with the running period's end and sending the
 * field back as that day's 00:00 UTC would shorten the period by up to a
 * day, and an end later today would become a moment already past, which the
 * assign route refuses (INVALID_EXPIRES_AT). So the pre-fill keeps the exact
 * end, and an untouched field sends it back unchanged.
 */
export interface ExpiryPrefill {
  /** What the date input shows. */
  date: string;
  /** The period's exact end, sent when the field is left as shown. */
  iso: string;
}

/** The pre-fill for a period ending at `periodEnd`: none when it is not in the future. */
export function assignExpiryPrefill(periodEnd: string | null | undefined, now: number = Date.now()): ExpiryPrefill | null {
  if (!periodEnd) return null;
  const end = new Date(periodEnd);
  if (Number.isNaN(end.getTime()) || end.getTime() <= now) return null;
  return { date: end.toISOString().slice(0, 10), iso: end.toISOString() };
}

/**
 * The `expiresAt` the dialog sends: the exact end when the field still shows
 * the pre-fill, else the chosen day (00:00 UTC), else nothing (the route
 * then assigns one interval from now).
 */
export function assignExpiresAt(field: string, prefill: ExpiryPrefill | null): string | undefined {
  if (!field) return undefined;
  if (prefill && field === prefill.date) return prefill.iso;
  const chosen = new Date(field);
  return Number.isNaN(chosen.getTime()) ? undefined : chosen.toISOString();
}

// ─── The form on Super Admin → Plans ───────────────────────────────────────

/** The changes that paid for the period they opened (billing_account_write_subscription). */
const PAID_CHANGES = new Set(['purchase', 'renewal', 'change', 'upgrade']);
const RUNNING_STATUSES = new Set(['active', 'trialing', 'past_due']);

/** The period an assignment would replace. */
export interface RunningPeriod {
  /** null: it runs with no end. */
  end: Date | null;
  /** The customer paid for it, so replacing it takes something they bought. */
  paid: boolean;
}

/** The workspace's running period, or null when none runs (or it has ended). */
export function runningPeriod(sub: SubscriptionRow | null | undefined, isFree: boolean, now: number = Date.now()): RunningPeriod | null {
  if (!sub?.plan_id || !RUNNING_STATUSES.has(sub.status ?? '')) return null;
  const raw = (sub.status === 'trialing' ? sub.trial_end : null) ?? sub.current_period_end;
  const end = raw ? new Date(raw) : null;
  if (end && !(end.getTime() > now)) return null;
  const change = sub.metadata?.source === 'simple_billing' ? sub.metadata.change : null;
  return { end, paid: !isFree && sub.status !== 'trialing' && typeof change === 'string' && PAID_CHANGES.has(change) };
}

/** Whether the new period ends before the running one. The free plan is what a workspace falls back to: nothing is cut. */
export function endsEarlier(running: RunningPeriod | null, isFree: boolean, newEnd: Date): boolean {
  if (!running || (isFree && !running.end)) return false;
  return !running.end || newEnd.getTime() < running.end.getTime();
}

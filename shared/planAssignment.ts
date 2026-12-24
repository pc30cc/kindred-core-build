/**
 * The end of a Super Admin assignment with no end date of its own. The route
 * (server/routes/plans.ts) writes it and the form on Super Admin → Plans shows
 * it before the press, so both read this one rule.
 */
export type AssignmentInterval = 'monthly' | 'yearly';

/**
 * One month (or one year) on, at the same time of day; the day overflows the
 * way JavaScript's Date.UTC does (31 Jan + 1 month = 3 Mar), as billing v2's
 * admin grant did.
 */
export function adminAssignmentEnd(start: Date, interval: AssignmentInterval): Date {
  return new Date(
    Date.UTC(
      start.getUTCFullYear() + (interval === 'yearly' ? 1 : 0),
      start.getUTCMonth() + (interval === 'yearly' ? 0 : 1),
      start.getUTCDate(),
      start.getUTCHours(),
      start.getUTCMinutes(),
      start.getUTCSeconds(),
    ),
  );
}

/** What of a stored subscription tells one period from another. */
export interface SubscriptionPeriod {
  plan_id?: string | null;
  status?: string | null;
  current_period_start?: string | Date | null;
  current_period_end?: string | Date | null;
  trial_end?: string | Date | null;
}

/** The answer of assign and revoke when another subscription is stored than the one asked about. */
export const SUBSCRIPTION_CHANGED = 'SUBSCRIPTION_CHANGED';

/**
 * A short mark of the workspace's stored subscription ('none' without one).
 * The panel sends the mark of what it asked the admin about (`seen`), the
 * server compares it with the mark of what is stored now: a plan bought,
 * renewed or changed in between is not replaced unasked.
 */
export function subscriptionMark(sub: SubscriptionPeriod | null | undefined): string {
  if (!sub) return 'none';
  const at = (v: string | Date | null | undefined) => (v ? new Date(v).getTime() : '');
  return [sub.plan_id ?? '', sub.status ?? '', at(sub.current_period_start), at(sub.current_period_end), at(sub.trial_end)].join('|');
}

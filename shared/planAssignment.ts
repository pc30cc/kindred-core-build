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

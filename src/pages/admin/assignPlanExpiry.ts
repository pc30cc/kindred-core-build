import type { SubscriptionRow } from '@/hooks/usePlans';
import type { TranslationKey } from '@/i18n';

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

// ─── What an assignment replaces (Super Admin → Plans, and → Users) ────────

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

type Translate = (key: TranslationKey, vars?: Record<string, string>) => string;

/** A plan's name in the admin's language (its own translations), else its base name. */
export function planName(plan: { name?: string | null; localized?: Record<string, { name?: string | null } | null | undefined> | null } | null | undefined, locale: string): string {
  return plan?.localized?.[locale]?.name?.trim() || plan?.name || '—';
}

/** The running period in a sentence, `plan` being its plan's name. */
export function runningPeriodText(t: Translate, locale: string, running: RunningPeriod | null, plan: string): string {
  if (!running) return t('admin.plans.assign.noneRunning');
  return running.end
    ? t('admin.plans.assign.running', { plan, end: running.end.toLocaleDateString(locale) })
    : t('admin.plans.assign.runningOpen', { plan });
}

/**
 * What to ask before an assignment that would cut a running period, replace
 * one the customer paid for, or replace one that could not be read (`known`
 * false) or is not the one shown any more (`changed`); null when there is
 * nothing to ask.
 */
export function assignmentQuestion(
  t: Translate,
  locale: string,
  a: { known: boolean; changed?: boolean; running: RunningPeriod | null; runningIsFree: boolean; runningPlan: string; newPlan: string; newEnd: Date },
): { question: string; warnings: string[] } | null {
  const warnings = [
    ...(a.changed ? [t('admin.plans.assign.changed')] : []),
    ...(a.known ? [] : [t('admin.plans.assign.unknown')]),
    ...(endsEarlier(a.running, a.runningIsFree, a.newEnd) ? [t('admin.plans.assign.confirmEarlier')] : []),
    ...paidPeriodWarnings(t, a.running),
  ];
  if (!warnings.length) return null;
  const question = [
    ...(a.running ? [runningPeriodText(t, locale, a.running, a.runningPlan)] : []),
    t('admin.plans.assign.confirmNew', { plan: a.newPlan, end: a.newEnd.toLocaleDateString(locale) }),
  ].join(' ');
  return { question, warnings };
}

/** What ending a running period now takes from the customer: said before an assignment and before a revoke. */
export function paidPeriodWarnings(t: Translate, running: RunningPeriod | null): string[] {
  return running?.paid ? [t('admin.plans.assign.confirmPaid')] : [];
}

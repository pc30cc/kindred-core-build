/**
 * What the widget may say about how fast the team replies (docs/visitor-widget/P1.md §5),
 * from the figures of `widget_reply_estimate()` (migration 448, which holds
 * the calculation's rules). Opt-in (`widget_settings.reply_time_estimate_enabled`),
 * and only while the owner wrote no reply time of their own (`reply_time_text`
 * null; '' hides the line).
 *
 * It says how long recent first replies took, never how long this visitor
 * will wait: the place in the queue and its wait are GET /api/widget/queue's,
 * another number that is never made from this one.
 *
 *   - at least REPLY_ESTIMATE.minSample conversations, else nothing is said;
 *   - comparable hours first (the same time of day), and all hours only when
 *     those are too few;
 *   - the median, rounded UP to 5, 10, 15, 30 or 60 minutes;
 *   - over an hour, or half or more unanswered: nothing is said. The widget
 *     then keeps the line it always had.
 *
 * Pure: no I/O.
 */
import { DAY_KEYS, isValidTimeZone, parseHHMM, type BusinessHours } from './callbackSlots.js';

export const REPLY_ESTIMATE = {
  windowDays: 28,
  minSample: 20,
  /** What may be shown, in minutes. */
  steps: [5, 10, 15, 30, 60] as readonly number[],
  /** Departments sent to a page at most. */
  departments: 20,
} as const;

/** A row of widget_reply_estimate(). */
export interface ReplyEstimateRow {
  department_id: string | null;
  comparable: boolean;
  sample: number;
  answered: number;
  median_seconds: number | null;
}

/** `config.replyEstimate`: minutes for the whole workspace and, where they differ, per department id. */
export interface PublicReplyEstimate {
  minutes?: number;
  departments?: Record<string, number>;
}

/** The step a median reads as; null when it may not be shown. */
export function replyEstimateMinutes(medianSeconds: number | null | undefined): number | null {
  if (typeof medianSeconds !== 'number' || !Number.isFinite(medianSeconds) || medianSeconds < 0) return null;
  return REPLY_ESTIMATE.steps.find((m) => medianSeconds <= m * 60) ?? null;
}

/**
 * The minutes of one group of rows (one department, or the whole workspace):
 * comparable hours decide alone once they are enough, a slow answer included,
 * so a busy hour is never described by the quiet ones.
 */
function minutesOf(rows: readonly ReplyEstimateRow[]): { enough: boolean; minutes: number | null } {
  const enough = (row: ReplyEstimateRow | undefined): row is ReplyEstimateRow => !!row && row.sample >= REPLY_ESTIMATE.minSample;
  const near = rows.find((r) => r.comparable);
  const all = rows.find((r) => !r.comparable);
  const row = enough(near) ? near : enough(all) ? all : null;
  return { enough: !!row, minutes: row ? replyEstimateMinutes(row.median_seconds) : null };
}

/**
 * What the page gets; null: nothing to say. A department with enough
 * conversations and no showable median says so with 0 (the widget then keeps
 * its own line instead of the workspace's better number).
 */
export function publicReplyEstimate(rows: readonly ReplyEstimateRow[]): PublicReplyEstimate | null {
  const whole = minutesOf(rows.filter((r) => r.department_id === null));
  const departments: Record<string, number> = {};
  const ids = [...new Set(rows.flatMap((r) => (r.department_id ? [r.department_id] : [])))].sort();
  for (const id of ids.slice(0, REPLY_ESTIMATE.departments)) {
    const own = minutesOf(rows.filter((r) => r.department_id === id));
    if (own.enough && (own.minutes ?? 0) !== (whole.minutes ?? 0)) departments[id] = own.minutes ?? 0;
  }
  const some = Object.keys(departments).length > 0;
  if (whole.minutes === null && !Object.values(departments).some((m) => m > 0)) return null;
  return { ...(whole.minutes === null ? {} : { minutes: whole.minutes }), ...(some ? { departments } : {}) };
}

/** The minutes for the department the visitor is in (none: the workspace's); null: keep the usual line. */
export function replyEstimateFor(estimate: PublicReplyEstimate | null | undefined, departmentId?: string | null): number | null {
  if (!estimate) return null;
  const own = departmentId && estimate.departments && Object.prototype.hasOwnProperty.call(estimate.departments, departmentId)
    ? estimate.departments[departmentId]
    : estimate.minutes;
  return own && own > 0 ? own : null;
}

/** The time zone the hours are compared in: the business hours', else the platform's own default. */
export function replyEstimateTimeZone(hours: BusinessHours | null | undefined, fallback: string): string {
  if (hours && isValidTimeZone(hours.timezone)) return hours.timezone;
  return isValidTimeZone(fallback) ? fallback : 'UTC';
}

/**
 * The weekly opening hours as the function's hour slots (0 = Sunday
 * 00:00-01:00 … 167): an hour at least half open. null while the workspace
 * keeps no hours (always open). Dated exceptions are not in it: a holiday's
 * conversations then count as slow, never as fast.
 */
export function openHourSlots(hours: BusinessHours | null | undefined): number[] | null {
  if (!hours || hours.enabled !== true) return null;
  const slots: number[] = [];
  DAY_KEYS.forEach((day, dow) => {
    const list = hours.weekly?.[day];
    const open = new Array<number>(24).fill(0);
    for (const interval of Array.isArray(list) ? list : []) {
      const from = parseHHMM(interval?.from);
      const to = parseHHMM(interval?.to);
      if (!from || !to) continue;
      const start = from.h * 60 + from.m;
      const end = to.h * 60 + to.m;
      for (let h = 0; h < 24; h += 1) open[h] += Math.max(0, Math.min(end, (h + 1) * 60) - Math.max(start, h * 60));
    }
    open.forEach((minutes, h) => { if (minutes >= 30) slots.push(dow * 24 + h); });
  });
  return slots;
}

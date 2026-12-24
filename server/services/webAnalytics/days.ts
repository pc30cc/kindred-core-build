/**
 * WEB AND BOT ANALYTICS: whose days the reports count.
 *
 * A report's day runs from midnight to midnight in the edition's time zone
 * (docs/operations/EDITIONS.md: Tehran's in the Iranian edition, UTC in the
 * International one): the bounds of the range asked for, the day a visit is
 * counted on, and the range used when none is given. The panel and the native
 * apps count their "last 7 days" in the same zone.
 */
import type { ServerConfig } from '../../config.js';
import { getPlatformEditionOrNull } from '../platformRegion.js';
import { editionDefaultTimeZone } from '../../../shared/edition.js';
import { dateKey, partsInTz, tzWallToUtc } from '../../../shared/callbackSlots.js';

export interface DateRange {
  /** Inclusive, YYYY-MM-DD. */
  startDate: string;
  /** Inclusive, YYYY-MM-DD. */
  endDate: string;
}

/** The zone the reports' days are counted in; UTC while the edition is unknown. */
export async function analyticsTimeZone(config: ServerConfig): Promise<string> {
  return editionDefaultTimeZone((await getPlatformEditionOrNull(config)) ?? 'international');
}

/** The day `days` after a YYYY-MM-DD one (before it, when negative). */
function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** Midnight at the start of a day (`later` 1: of the day after it), in milliseconds. */
function startOfDay(day: string, timeZone: string, later = 0): number {
  const [y, m, d] = day.split('-').map(Number);
  return tzWallToUtc(y, m, d + later, 0, 0, timeZone).getTime();
}

function dayAt(at: Date, timeZone: string): string {
  const p = partsInTz(at, timeZone);
  return dateKey(p.y, p.mo, p.d);
}

/** The instant today began. */
export function startOfToday(timeZone: string, now: Date = new Date()): string {
  return new Date(startOfDay(dayAt(now, timeZone), timeZone)).toISOString();
}

/** The first and the last instant of a range of days. */
export function rangeBounds(range: DateRange, timeZone: string): { startIso: string; endIso: string } {
  return {
    startIso: new Date(startOfDay(range.startDate, timeZone)).toISOString(),
    endIso: new Date(startOfDay(range.endDate, timeZone, 1) - 1).toISOString(),
  };
}

/** The last 28 days, ending yesterday: the range of a request that names none. */
export function defaultRange(timeZone: string, now: Date = new Date()): DateRange {
  const endDate = addDays(dayAt(now, timeZone), -1);
  return { startDate: addDays(endDate, -27), endDate };
}

/**
 * Reads the day an instant falls on. Rows come in time order, so the bounds
 * of the last day read answer nearly every row without a zone conversion.
 */
export function dayReader(timeZone: string): (iso: string) => string {
  let day = '';
  let from = Infinity;
  let to = -Infinity;
  return (iso) => {
    const at = new Date(iso).getTime();
    if (at < from || at >= to) {
      day = dayAt(new Date(at), timeZone);
      from = startOfDay(day, timeZone);
      to = startOfDay(day, timeZone, 1);
    }
    return day;
  };
}

/** A longer range is drawn with the days it has. */
const MAX_FILLED_DAYS = 400;

/**
 * A trend's days in order, the days nothing happened on at `zero` instead of
 * left out, so a chart spaces them as the calendar does and a quiet day shows.
 * A range without any row stays empty: the panel and the apps say "no data"
 * for it. With `truncated` the days before the first row read are left out,
 * since their rows are unread, not absent (a report cut at its bound is of the
 * latest part of the range); so are the days still to come.
 */
export function trendDays<T extends object>(
  byDay: Map<string, T>,
  range: DateRange,
  opts: { timeZone: string; truncated: boolean; zero: () => T; now?: Date },
): Array<{ date: string } & T> {
  const days = new Set(byDay.keys());
  if (days.size > 0) {
    const today = dayAt(opts.now ?? new Date(), opts.timeZone);
    const start = opts.truncated ? [...days].sort()[0] : range.startDate;
    const end = range.endDate < today ? range.endDate : today;
    const last = addDays(start, MAX_FILLED_DAYS - 1);
    if (end <= last) for (let day = start; day <= end; day = addDays(day, 1)) days.add(day);
  }
  return [...days].sort().map((date) => ({ date, ...(byDay.get(date) ?? opts.zero()) }));
}

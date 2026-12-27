/**
 * A moment as somebody writes it: day and time in one time zone, in the
 * Gregorian or the Jalali calendar. The coupons' dates are the shop's, so
 * they are written in the workspace's zone, not in that of whoever types.
 */
import { getAppTimeZone } from '@/lib/date';
import { isValidTimeZone } from '@/lib/timeZones';
import type { BusinessHoursConfig } from '@/types/models';

export type MomentCalendar = 'jalali' | 'gregorian';
/** Numbers as in the calendar: month 1 is Farvardin or January. */
export interface MomentParts { year: number; month: number; day: number; hour: number; minute: number }

const TAGS: Record<MomentCalendar, string> = { jalali: 'en-u-ca-persian-nu-latn', gregorian: 'en-u-ca-gregory-nu-latn' };
const formatters = new Map<string, Intl.DateTimeFormat>();
function formatter(calendar: MomentCalendar, timeZone: string): Intl.DateTimeFormat {
  const key = `${calendar}|${timeZone}`;
  let made = formatters.get(key);
  if (!made) {
    made = new Intl.DateTimeFormat(TAGS[calendar], { timeZone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', hourCycle: 'h23' });
    formatters.set(key, made);
  }
  return made;
}

export function partsOf(at: number, calendar: MomentCalendar, timeZone: string): MomentParts {
  const parts = formatter(calendar, timeZone).formatToParts(new Date(at));
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour') % 24, minute: get('minute') };
}

const DAY = 86_400_000;

/** The day at midnight UTC, or null for one the calendar does not have (31 Mehr, 30 February). */
function dayOf(calendar: MomentCalendar, year: number, month: number, day: number): number | null {
  const guess = new Date(0);
  if (calendar === 'gregorian') guess.setUTCFullYear(year, month - 1, day);
  // Nowruz is around 21 March; the months before the seventh have 31 days, the others 30.
  else guess.setUTCFullYear(year + 621, 2, 21 + (month - 1) * 30 + Math.min(month - 1, 6) + day - 1);
  for (const off of [0, -1, 1, -2, 2]) {
    const at = guess.getTime() + off * DAY;
    const got = partsOf(at, calendar, 'UTC');
    if (got.year === year && got.month === month && got.day === day) return at;
  }
  return null;
}

/** The moment, or null when there is no such day. An hour the clock skips is read as the one after it. */
export function momentOf({ year, month, day, hour, minute }: MomentParts, calendar: MomentCalendar, timeZone: string): number | null {
  const midnight = dayOf(calendar, year, month, day);
  if (midnight === null) return null;
  const wanted = midnight + (hour * 60 + minute) * 60_000;
  const offsetAt = (at: number) => {
    const p = partsOf(at, 'gregorian', timeZone);
    const local = new Date(0);
    local.setUTCFullYear(p.year, p.month - 1, p.day);
    return local.getTime() + (p.hour * 60 + p.minute) * 60_000 - Math.floor(at / 60_000) * 60_000;
  };
  const first = wanted - offsetAt(wanted);
  const second = wanted - offsetAt(first);
  return second + offsetAt(second) === wanted ? second : Math.max(first, second);
}

const pad = (n: number, length = 2) => String(n).padStart(length, '0');
/** The value of an <input type="datetime-local"> for this moment in this zone. */
export function inputOf(iso: string | null, timeZone: string): string {
  const at = iso ? Date.parse(iso) : NaN;
  if (Number.isNaN(at)) return '';
  const p = partsOf(at, 'gregorian', timeZone);
  return `${pad(p.year, 4)}-${pad(p.month)}-${pad(p.day)}T${pad(p.hour)}:${pad(p.minute)}`;
}
export function momentOfInput(value: string, timeZone: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(value);
  return m && momentOf({ year: +m[1], month: +m[2], day: +m[3], hour: +m[4], minute: +m[5] }, 'gregorian', timeZone);
}

/** The workspace's own zone, as its business hours have it; else the reader's (the rule of AvailabilitySection). */
export function workspaceTimeZone(hours: BusinessHoursConfig | null | undefined): string {
  const zone = isValidTimeZone(hours?.timezone) ? hours!.timezone : null;
  if (hours?.enabled) return zone ?? 'UTC';
  return zone && zone !== 'UTC' ? zone : getAppTimeZone() ?? 'UTC';
}

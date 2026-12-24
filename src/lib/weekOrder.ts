/**
 * The order a week is listed in: from Saturday in Persian, from Monday in
 * every other language. One order for every list of days in the panel
 * (Availability, the widget's and the call center's hours, smart rules).
 *
 * Only how the days are listed: what is stored is by the day's name, or by its
 * number (0 = Sunday), and never depends on this.
 */
import { DAY_KEYS, type DayKey } from '../../shared/callbackSlots';

export function weekOrder(locale: string): DayKey[] {
  const first = DAY_KEYS.indexOf(locale === 'fa' ? 'sat' : 'mon');
  return [...DAY_KEYS.slice(first), ...DAY_KEYS.slice(0, first)];
}

/** A day's number as Date.getDay() counts, 0 = Sunday. */
export const weekdayNumber = (day: DayKey): number => DAY_KEYS.indexOf(day);

/**
 * The day the call center's "today" counters count: the workspace's own. Its
 * zone is the one of its call hours (`call_center_settings.business_hours`),
 * else the edition's default (Tehran in Iran, UTC elsewhere), as the settings
 * page shows it.
 */
import { callbackHoursTimeZone, dateKey, partsInTz, type BusinessHours } from '../../../shared/callbackSlots.js';
import { editionDefaultTimeZone, type Edition } from '../../../shared/edition.js';

const MINUTE_MS = 60_000;
/** Longer than any day, one with a daylight-saving change included. */
const LOOKBACK_MINUTES = 26 * 60;

/** The first minute of the day `now` is in, in `timeZone`; right on a day whose midnight does not exist too. */
export function startOfDayIn(timeZone: string, now: Date): Date {
  const dayOf = (minute: number) => {
    const p = partsInTz(new Date(minute * MINUTE_MS), timeZone);
    return dateKey(p.y, p.mo, p.d);
  };
  let within = Math.floor(now.getTime() / MINUTE_MS);
  let before = within - LOOKBACK_MINUTES;
  const today = dayOf(within);
  while (within - before > 1) {
    const middle = Math.floor((within + before) / 2);
    if (dayOf(middle) === today) within = middle;
    else before = middle;
  }
  return new Date(within * MINUTE_MS);
}

export function callCenterDayStart(businessHours: unknown, edition: Edition | null, now: Date = new Date()): Date {
  const fallback = edition ? editionDefaultTimeZone(edition) : null;
  return startOfDayIn(callbackHoursTimeZone(businessHours as BusinessHours | null, fallback), now);
}

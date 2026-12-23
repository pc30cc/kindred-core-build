/**
 * The date range the analytics sections share (Web Analytics, Bot Analytics,
 * Brand Radar): the last 7, 28 or 90 days, today included, as the server
 * counts days (server/services/webAnalytics/days.ts): Tehran's in the Iranian
 * edition, UTC in the International one. A page left open goes over to the
 * new day by itself.
 */
import { useEffect, useMemo, useState } from 'react';
import { currentEdition } from '@/lib/edition';
import { editionDefaultTimeZone } from '../../shared/edition';

export type RangePreset = '7d' | '28d' | '90d';

const DAYS: Record<RangePreset, number> = { '7d': 7, '28d': 28, '90d': 90 };
const DAY_CHECK_MS = 60_000;

/** Today, YYYY-MM-DD, in the zone the reports' days are counted in. */
function analyticsToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: editionDefaultTimeZone(currentEdition()), year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}

function rangeEnding(endDate: string, preset: RangePreset): { startDate: string; endDate: string } {
  const start = new Date(`${endDate}T00:00:00.000Z`);
  start.setUTCDate(start.getUTCDate() - (DAYS[preset] - 1));
  return { startDate: start.toISOString().slice(0, 10), endDate };
}

export function useAnalyticsRange(preset: RangePreset): { startDate: string; endDate: string } {
  const [today, setToday] = useState(analyticsToday);

  useEffect(() => {
    const check = () => setToday(analyticsToday());
    check();
    const timer = setInterval(check, DAY_CHECK_MS);
    // A hidden tab's timers may sleep: coming back to it looks at once.
    window.addEventListener('focus', check);
    document.addEventListener('visibilitychange', check);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', check);
      document.removeEventListener('visibilitychange', check);
    };
  }, []);

  return useMemo(() => rangeEnding(today, preset), [today, preset]);
}

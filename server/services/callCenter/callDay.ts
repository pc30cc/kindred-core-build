/**
 * The day the call center's "today" counters count: the workspace's own. Its
 * zone is the one of its call hours (`call_center_settings.business_hours`),
 * else the edition's default (Tehran in Iran, UTC elsewhere), as the settings
 * page shows it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { CALL_CENTER_ENTRY_SOURCES } from '../../../shared/callCenter/entrySources.js';
import { readRows } from '../../lib/pagedRows.js';
import { TERMINAL_CALL_STATES } from '../calls/callStateGuards.js';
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

export interface ServedToday {
  answered_today: number | null;
  /** Whole percent. */
  answer_rate: number | null;
  avg_handle_seconds: number | null;
}

/**
 * How the day's calls were served, for the overview:
 *  - answered: the visitor and an operator were both in the call
 *    (`connected_at`), whatever became of it since;
 *  - the answer rate is their share of the day's calls, those still waiting
 *    to be answered or joined left out;
 *  - the handle time is the average length of the answered calls that ended.
 * Null when there is nothing to count, or it could not be read.
 */
export async function servedToday(sb: SupabaseClient, workspaceId: string, since: Date): Promise<ServedToday> {
  const from = since.toISOString();
  const [answered, unserved] = await Promise.all([
    readRows<{ id: string; state: string; duration_seconds: number | null }>((first, last) => sb.from('call_sessions')
      .select('id, state, duration_seconds')
      .eq('workspace_id', workspaceId).in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
      .gte('created_at', from).not('connected_at', 'is', null)
      .order('created_at', { ascending: true }).order('id', { ascending: true })
      .range(first, last)),
    sb.from('call_sessions').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).in('entry_source', CALL_CENTER_ENTRY_SOURCES as string[])
      .gte('created_at', from).is('connected_at', null)
      .in('state', TERMINAL_CALL_STATES as unknown as string[]),
  ]);
  if (answered.error || unserved.error) {
    console.warn('[call-center/overview] served calls not read:', (answered.error || unserved.error)?.message);
    return { answered_today: null, answer_rate: null, avg_handle_seconds: null };
  }
  const count = answered.data.length;
  const total = count + (unserved.count || 0);
  const ended = answered.data.filter((c) => c.state === 'ended');
  return {
    answered_today: count,
    answer_rate: total > 0 ? Math.round((count / total) * 100) : null,
    avg_handle_seconds: ended.length > 0
      ? Math.round(ended.reduce((sum, c) => sum + (c.duration_seconds || 0), 0) / ended.length)
      : null,
  };
}

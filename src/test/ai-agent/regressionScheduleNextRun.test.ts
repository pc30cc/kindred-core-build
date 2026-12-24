/**
 * When a regression schedule runs next. `next_run_at` is what makes a schedule
 * due, so it is always after the moment it is computed at, on the calendar day
 * of the schedule's own time zone, whichever side of UTC the zone is on.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  __resetTimezoneCachesForTests,
  claimDueSchedule,
  computeNextRunAt,
} from '../../../server/services/ai-agent/regressionRunner.js';
import { makeFakeSupabase } from './helpers/engineFixtures.js';

const emptyDb = () => makeFakeSupabase({}) as unknown as SupabaseClient;

async function nextRun(
  schedule: { frequency: 'daily' | 'weekly'; time_of_day: string; timezone: string; weekday?: number },
  from: string,
): Promise<string | null> {
  const { weekday, ...rest } = schedule;
  const r = await computeNextRunAt(
    emptyDb(),
    { ...rest, metadata: weekday === undefined ? {} : { weekday } },
    new Date(from),
  );
  return r.next_run_at?.toISOString() ?? null;
}

beforeEach(() => __resetTimezoneCachesForTests());

describe('a daily schedule', () => {
  it.each([
    // West of UTC: after today's time it is tomorrow's.
    ['America/New_York', '2026-12-16T18:00:00Z', '2026-12-17T14:00:00.000Z'],
    ['America/Los_Angeles', '2026-12-16T18:00:00Z', '2026-12-17T17:00:00.000Z'],
    ['America/Sao_Paulo', '2026-12-16T18:00:00Z', '2026-12-17T12:00:00.000Z'],
    ['Atlantic/Azores', '2026-12-16T18:00:00Z', '2026-12-17T10:00:00.000Z'],
    // The last day of a month and of the year.
    ['America/New_York', '2026-12-31T18:00:00Z', '2027-01-01T14:00:00.000Z'],
    // East of UTC and on it.
    ['Asia/Tehran', '2026-12-16T18:00:00Z', '2026-12-17T05:30:00.000Z'],
    ['Europe/Istanbul', '2026-12-16T18:00:00Z', '2026-12-17T06:00:00.000Z'],
    ['UTC', '2026-12-16T18:00:00Z', '2026-12-17T09:00:00.000Z'],
    // Before today's time it is still today's.
    ['America/New_York', '2026-12-16T12:00:00Z', '2026-12-16T14:00:00.000Z'],
    ['Asia/Tehran', '2026-12-16T01:00:00Z', '2026-12-16T05:30:00.000Z'],
  ])('at 09:00 in %s, seen at %s', async (timezone, from, expected) => {
    expect(await nextRun({ frequency: 'daily', time_of_day: '09:00', timezone }, from)).toBe(expected);
  });

  // Two days of clocks each, the hour that is skipped or repeated included.
  it.each([
    ['America/New_York', '2026-03-07T00:20:00Z'],
    ['America/New_York', '2026-10-31T00:20:00Z'],
    ['America/Santiago', '2026-09-05T00:50:00Z'],
    ['Africa/Cairo', '2026-04-23T00:20:00Z'],
    ['Pacific/Kiritimati', '2026-12-30T00:20:00Z'],
  ])('is never in the past, at any hour, in %s from %s', async (timezone, start) => {
    for (let hour = 0; hour < 48; hour += 2) {
      const from = new Date(Date.parse(start) + hour * 3_600_000);
      for (const time_of_day of ['00:30', '09:00']) {
        for (const weekday of [undefined, 0]) {
          const next = await nextRun(
            { frequency: weekday === undefined ? 'daily' : 'weekly', time_of_day, timezone, weekday },
            from.toISOString(),
          );
          expect(Date.parse(next!), `${time_of_day} from ${from.toISOString()}`).toBeGreaterThan(from.getTime());
        }
      }
    }
  });
});

describe('a weekly schedule', () => {
  it('runs on the chosen weekday of its own zone', async () => {
    // 2026-12-16 is a Wednesday (3).
    const at = (timezone: string, weekday: number, from: string) =>
      nextRun({ frequency: 'weekly', time_of_day: '06:00', timezone, weekday }, from);
    expect(await at('America/New_York', 3, '2026-12-16T18:00:00Z')).toBe('2026-12-23T11:00:00.000Z');
    expect(await at('America/New_York', 5, '2026-12-16T18:00:00Z')).toBe('2026-12-18T11:00:00.000Z');
    expect(await at('Asia/Tehran', 3, '2026-12-16T18:00:00Z')).toBe('2026-12-23T02:30:00.000Z');
  });

  it('keeps its time of day over a clock change', async () => {
    // New York leaves daylight time on 2026-11-01: 09:00 is 13:00Z before, 14:00Z after.
    expect(await nextRun(
      { frequency: 'weekly', time_of_day: '09:00', timezone: 'America/New_York' },
      '2026-10-28T13:00:05Z',
    )).toBe('2026-11-04T14:00:00.000Z');
  });
});

describe('claiming a due schedule', () => {
  it('leaves it not due any more', async () => {
    const now = new Date();
    // Due this very minute, by the clock of a zone west of UTC.
    const time = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
    }).format(now);
    const db = makeFakeSupabase({
      ai_agent_regression_schedules: [{
        id: 'sch-1', workspace_id: 'ws-1', enabled: true, frequency: 'daily', time_of_day: time,
        timezone: 'America/New_York', metadata: {}, next_run_at: new Date(now.getTime() - 60_000).toISOString(),
      }],
    });
    const claimed = await claimDueSchedule(db as unknown as SupabaseClient, 'sch-1');
    expect(claimed).not.toBeNull();
    expect(Date.parse(claimed!.next_run_at!)).toBeGreaterThan(now.getTime());
  });
});

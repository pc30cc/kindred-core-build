/** A coupon's dates: written in the workspace's time zone and calendar, kept as moments. */
import { describe, expect, it } from 'vitest';
import { inputOf, momentOf, momentOfInput, partsOf, workspaceTimeZone } from '@/features/widgetShop/moment';
import type { BusinessHoursConfig } from '@/types/models';

const iso = (at: number | null) => at && new Date(at).toISOString();

describe('a moment in a time zone', () => {
  it('Nowruz 1405 in Tehran', () => {
    expect(iso(momentOf({ year: 1405, month: 1, day: 1, hour: 0, minute: 0 }, 'jalali', 'Asia/Tehran'))).toBe('2026-03-20T20:30:00.000Z');
  });

  it('every day of seven years comes back as it was written', () => {
    for (let at = Date.UTC(2024, 0, 1, 9, 17); at < Date.UTC(2031, 0, 1); at += 86_400_000) {
      for (const calendar of ['jalali', 'gregorian'] as const) expect(momentOf(partsOf(at, calendar, 'Asia/Tehran'), calendar, 'Asia/Tehran')).toBe(at);
    }
  });

  it('knows no 31 Mehr, no 30 Esfand of a common year and no 30 February', () => {
    const day = (year: number, month: number, d: number, calendar: 'jalali' | 'gregorian') => momentOf({ year, month, day: d, hour: 0, minute: 0 }, calendar, 'UTC');
    expect(day(1405, 7, 31, 'jalali')).toBeNull();
    expect(day(1405, 12, 30, 'jalali')).toBeNull();
    expect(day(1403, 12, 30, 'jalali')).not.toBeNull();
    expect(day(2026, 2, 30, 'gregorian')).toBeNull();
  });

  it('follows summer time, and takes an hour the clock skips for the one after it', () => {
    expect(iso(momentOfInput('2026-07-01T12:00', 'Europe/Istanbul'))).toBe('2026-07-01T09:00:00.000Z');
    expect(iso(momentOfInput('2026-07-01T12:00', 'Europe/Berlin'))).toBe('2026-07-01T10:00:00.000Z');
    expect(iso(momentOfInput('2026-12-01T12:00', 'Europe/Berlin'))).toBe('2026-12-01T11:00:00.000Z');
    expect(iso(momentOfInput('2026-03-29T02:30', 'Europe/Berlin'))).toBe('2026-03-29T01:30:00.000Z');
    expect(inputOf('2026-07-01T10:00:00.000Z', 'Europe/Berlin')).toBe('2026-07-01T12:00');
    expect(inputOf(null, 'UTC')).toBe('');
  });

  it('the zone is the workspace’s own; one nobody set is not taken for UTC', () => {
    const hours = (patch: Partial<BusinessHoursConfig>) => patch as BusinessHoursConfig;
    expect(workspaceTimeZone(hours({ enabled: false, timezone: 'Asia/Tehran' }))).toBe('Asia/Tehran');
    expect(workspaceTimeZone(hours({ enabled: true, timezone: 'UTC' }))).toBe('UTC');
    expect(workspaceTimeZone(null)).toBeTruthy();
  });
});

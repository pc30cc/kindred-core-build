/**
 * The analytics sections' date range (src/hooks/useAnalyticsRange.ts): it
 * ends today in the zone the server counts days in, and follows the calendar
 * on a page that stays open.
 */
import { act, renderHook } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Edition } from '../../../shared/edition';

let edition: Edition = 'iran';
vi.mock('@/lib/edition', async (orig) => ({ ...(await orig<typeof import('@/lib/edition')>()), currentEdition: () => edition }));

const { useAnalyticsRange } = await import('@/hooks/useAnalyticsRange');

beforeEach(() => {
  edition = 'iran';
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('useAnalyticsRange', () => {
  it('counts back from today: Tehran\'s in the Iranian edition, UTC\'s in the International one', () => {
    vi.setSystemTime(new Date('2026-12-23T21:30:00.000Z')); // 01:00 on the 24th in Tehran
    expect(renderHook(() => useAnalyticsRange('7d')).result.current).toEqual({ startDate: '2026-12-18', endDate: '2026-12-24' });
    edition = 'international';
    expect(renderHook(() => useAnalyticsRange('7d')).result.current).toEqual({ startDate: '2026-12-17', endDate: '2026-12-23' });
    expect(renderHook(() => useAnalyticsRange('28d')).result.current.startDate).toBe('2026-11-26');
    expect(renderHook(() => useAnalyticsRange('90d')).result.current.startDate).toBe('2026-09-25');
  });

  it('a page left open goes over to the new day', () => {
    vi.setSystemTime(new Date('2026-12-23T20:29:30.000Z')); // half a minute before midnight in Tehran
    const { result } = renderHook(() => useAnalyticsRange('7d'));
    const before = result.current;
    expect(before.endDate).toBe('2026-12-23');
    act(() => { vi.advanceTimersByTime(20_000); });
    expect(result.current).toBe(before);
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(result.current).toEqual({ startDate: '2026-12-18', endDate: '2026-12-24' });
  });

  it.each(['focus', 'visibilitychange'])('and does at once on the return to it (%s)', (event) => {
    vi.setSystemTime(new Date('2026-12-22T09:00:00.000Z'));
    const { result } = renderHook(() => useAnalyticsRange('7d'));
    vi.setSystemTime(new Date('2026-12-24T09:00:00.000Z'));
    act(() => { (event === 'focus' ? window : document).dispatchEvent(new Event(event)); });
    expect(result.current.endDate).toBe('2026-12-24');
  });

  it.each(['WebAnalyticsSection', 'BotAnalyticsSection', 'BrandRadarSection'])('%s takes its range from it', (name) => {
    const source = readFileSync(`src/pages/app/seo/${name}.tsx`, 'utf8');
    expect(source).toContain('const range = useAnalyticsRange(preset);');
    expect(source).not.toContain('rangeForPreset');
  });
});

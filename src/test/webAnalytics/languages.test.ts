/**
 * The Languages report (webAnalytics/reportService.ts getGeography): a
 * language is one row, whatever region the visitor's browser adds to it.
 */
import { describe, expect, it, vi } from 'vitest';

const sessions = vi.hoisted(() => [
  { id: 's1', language: 'en-US' },
  { id: 's2', language: 'EN-gb' },
  { id: 's3', language: 'en' },
  { id: 's4', language: 'fa-IR' },
  { id: 's5', language: 'fa' },
  { id: 's6', language: null },
]);

vi.mock('../../../server/supabase', () => {
  const table = (name: string) => {
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'gte', 'lte', 'lt', 'order', 'in', 'neq', 'not']) b[m] = () => b;
    b.range = (from: number, to: number) => Promise.resolve({
      data: name === 'visitor_sessions' ? sessions.slice(from, to + 1) : [], error: null,
    });
    return b;
  };
  return { getServiceClient: () => ({ from: table }) };
});

import { getGeography } from '../../../server/services/webAnalytics/reportService';

describe('getGeography: language', () => {
  it('counts en-US, en-GB and en as one language', async () => {
    const range = { startDate: '2026-12-01', endDate: '2026-12-20' };
    const { rows } = await getGeography({} as never, 'ws', range, 'language');
    expect(rows.map((r) => [r.key, r.sessions])).toEqual([['en', 3], ['fa', 2], ['(unknown)', 1]]);
  });
});

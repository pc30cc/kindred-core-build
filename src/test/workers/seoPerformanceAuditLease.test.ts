/**
 * worker/seo-performance: a performance audit whose job another worker took
 * over stops there, and leaves the pages left and the audit's end to it.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from '../seo/testUtils/fakeSupabase.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
const measure = vi.fn();
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/seo/performance/index.js', () => ({ auditUrlPerformance: (...args: unknown[]) => measure(...args) }));

const { processPerformanceAudit } = await import('../../../worker/seo-performance/processAudit.js');

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  measure.mockReset();
  tables = {};
  fakeSb = makeFakeSupabase(tables);
  await fakeSb.from('background_jobs').insert({ id: 'job', status: 'running', locked_by: 'first' });
  await fakeSb.from('seo_performance_audits').insert({ id: 'audit', job_id: 'job', status: 'queued' });
  await fakeSb.from('seo_performance_results').insert([1, 2].map((n) => ({ audit_id: 'audit', url: `https://example.com/${n}`, status: 'pending' })));
});

describe('a performance audit taken over by another worker', () => {
  it.each([[1, ['completed', 'pending']], [2, ['completed', 'completed']]])('while page %i was measured', async (page, results) => {
    measure.mockImplementation(async () => {
      if (measure.mock.calls.length === page) tables.background_jobs[0].locked_by = 'second';
      return { result: { performanceScore: 90 } };
    });
    const [audit] = tables.seo_performance_audits;
    await processPerformanceAudit({} as never, 'job', audit as never, 'first', 60);
    expect(measure).toHaveBeenCalledTimes(page);
    expect(tables.seo_performance_results.map((r) => r.status)).toEqual(results);
    expect([audit.status, tables.background_jobs[0].status]).toEqual(['running', 'processing']);
  });
});

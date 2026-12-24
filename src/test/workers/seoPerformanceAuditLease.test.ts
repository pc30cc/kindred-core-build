/**
 * worker/seo-performance: a performance audit whose job another worker took
 * over stops there, and leaves the pages left and the audit's end to it; one
 * in which no page could be measured has failed, for the last page's reason.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from '../seo/testUtils/fakeSupabase.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
const measure = vi.fn();
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/seo/performance/index.js', () => ({ auditUrlPerformance: (...args: unknown[]) => measure(...args) }));

const { processPerformanceAudit, classifyPerformanceAuditError } = await import('../../../worker/seo-performance/processAudit.js');

const { PerformanceError } = await import('../../../server/services/seo/performance/types.js');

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

describe('a performance audit whose pages could not be measured', () => {
  const run = () => processPerformanceAudit({} as never, 'job', tables.seo_performance_audits[0] as never, 'first', 60);

  it('has failed when none could, for the last page\'s reason, and is not tried again', async () => {
    measure.mockImplementation(async () => { throw new PerformanceError(measure.mock.calls.length === 1 ? 'performance_timeout' : 'performance_rate_limited'); });
    const failure = await run().catch((err: unknown) => err);
    expect(classifyPerformanceAuditError(failure)).toMatchObject({ category: 'performance_rate_limited', retryable: false });
    expect(measure).toHaveBeenCalledTimes(2);
    expect(tables.seo_performance_audits[0].status).not.toBe('completed');
    // The worker that is stopped here leaves it to the next one, which finds no page to measure.
    expect(classifyPerformanceAuditError(await run().catch((err: unknown) => err))).toMatchObject({ category: 'performance_provider_error', retryable: false });
  });

  it('is complete when one could', async () => {
    measure.mockImplementation(async () => {
      if (measure.mock.calls.length === 2) throw new PerformanceError('performance_rate_limited');
      return { result: { performanceScore: 90 } };
    });
    await run();
    expect(tables.seo_performance_audits[0]).toMatchObject({ status: 'completed', pages_audited: 1 });
  });
});

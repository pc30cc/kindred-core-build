/**
 * The progress of an SEO run is written on the run's own row, which the pages
 * read, by the worker that holds its job; and by nobody once the run ended,
 * was cancelled, or was taken over by another worker.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from '../seo/testUtils/fakeSupabase.js';

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
/** What the run's row showed at the moment its work was going on. */
let seen: [unknown, unknown][];
const look = (table: string) => seen.push([tables[table][0].progress, tables[table][0].progress_stage]);

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
const { heartbeatJob } = await import('../../../server/services/jobs/queue.js');
const vendor = (table: string) => async () => { look(table); return { result: { items: [], performanceScore: 90, totalCount: 0 }, provider: 'x' }; };
vi.mock('../../../server/services/seo/performance/index.js', () => ({ auditUrlPerformance: () => vendor('seo_performance_audits')() }));
const { processPerformanceAudit } = await import('../../../worker/seo-performance/processAudit.js');

const job = { jobId: 'job', workerId: 'mine', lockTtlSeconds: 60, progress: 45, progressStage: 'crawling:9/20', status: 'processing' as const };
const run = { table: 'seo_crawls', id: 'crawl', figures: { pages_crawled: 9, pages_discovered: 31 } };
const beat = () => heartbeatJob({} as never, { ...job, run });
const row = () => { const c = tables.seo_crawls[0]; return [c.progress, c.progress_stage, c.pages_crawled, c.pages_discovered]; };

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  seen = [];
  tables = {};
  fakeSb = makeFakeSupabase(tables);
  await fakeSb.from('background_jobs').insert({ id: 'job', status: 'running', locked_by: 'mine' });
  await fakeSb.from('seo_crawls').insert({ id: 'crawl', job_id: 'job', status: 'running', progress: 5, progress_stage: 'preparing', pages_crawled: 0, pages_discovered: 0 });
});

describe('the progress a page reads', () => {
  it('is the one the worker reports, with its figures', async () => {
    expect(await beat()).toEqual({ ok: true, cancelRequested: false });
    expect(row()).toEqual([45, 'crawling:9/20', 9, 31]);
  });

  it.each([
    ['another worker holds the job', () => { tables.background_jobs[0].locked_by = 'other'; }],
    ['the run was asked to stop', () => { tables.background_jobs[0].cancel_requested = true; }],
    ['the run ended', () => { tables.seo_crawls[0].status = 'cancelled'; }],
  ])('stays as it is when %s', async (_when, change) => {
    change();
    await beat();
    expect(row()).toEqual([5, 'preparing', 0, 0]);
  });

  it('that could not be written stops nothing', async () => {
    fakeSb = makeFakeSupabase(tables, (table) => table === 'seo_crawls');
    expect(await beat()).toEqual({ ok: true, cancelRequested: false });
  });

  it('moves while a performance audit measures its pages', async () => {
    await fakeSb.from('seo_performance_audits').insert({ id: 'audit', job_id: 'job', status: 'queued', progress: 0 });
    await fakeSb.from('seo_performance_results').insert([1, 2, 3].map((n) => ({ audit_id: 'audit', url: `https://example.com/${n}`, status: 'pending' })));
    await processPerformanceAudit({} as never, 'job', tables.seo_performance_audits[0] as never, 'mine', 60);
    const progress = seen.map(([p]) => Number(p));
    expect(progress).toHaveLength(3);
    expect([...progress].sort((a, b) => a - b)).toEqual(progress);
    expect(new Set(progress).size).toBe(3);
  });
});

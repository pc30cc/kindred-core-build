/**
 * worker/seo-crawler: how a run and its job stay one thing, for every kind of
 * job the worker takes. The queue and the worker's poll are real, over an
 * in-memory database; only the work itself is faked.
 *
 *   · a job is held while its run lasts, however long a step takes;
 *   · every claim has its own holder, so a run that lost its job to a later
 *     claim, of the same process too, neither ends the job nor writes results.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from '../seo/testUtils/fakeSupabase.js';

process.env.WORKER_ID = 'worker-1';
process.env.SEO_WORKER_LOCK_TTL_SECONDS = '60';
const LEASE_MS = 60_000;

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
/** What a run does before it ends its job. */
let work: () => Promise<void>;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/seo/crawler/crawlSite.js', () => ({
  crawlSite: async () => {
    await work();
    return {
      pagesDiscovered: 0, pagesCrawled: 0, pagesFailed: 0, pagesSkipped: 0, cancelled: false, truncatedBy: null, robotsSummary: {},
      sitemapSummary: { sampleUrls: [], crawledButMissingFromSitemap: 0, sitemapUrlsNotCrawled: 0 },
    };
  },
}));
/** A vendor run: the work, then the end of its job. */
const { completeJob } = await import('../../../server/services/jobs/queue.js');
const vendorRun = async (config: never, jobId: string, _row: unknown, workerId: string) => {
  await work();
  await completeJob(config, { jobId, workerId });
};
vi.mock('../../../worker/seo-backlinks/processScan.js', async (orig) => ({ ...(await orig<object>()), processBacklinkScan: vendorRun }));
vi.mock('../../../worker/seo-keywords/processRun.js', async (orig) => ({ ...(await orig<object>()), processKeywordResearchRun: vendorRun }));
vi.mock('../../../worker/seo-performance/processAudit.js', async (orig) => ({ ...(await orig<object>()), processPerformanceAudit: vendorRun }));
vi.mock('../../../worker/seo-explorer/processBacklinkScan.js', async (orig) => ({ ...(await orig<object>()), processExplorerBacklinkScan: vendorRun }));
vi.mock('../../../worker/seo-explorer/processKeywordScan.js', async (orig) => ({ ...(await orig<object>()), processExplorerKeywordScan: vendorRun }));
vi.mock('../../../worker/seo-explorer/processCompetitorScan.js', async (orig) => ({ ...(await orig<object>()), processExplorerCompetitorScan: vendorRun }));

const { tick } = await import('../../../worker/seo-crawler/index.js');
const config = {} as Parameters<typeof tick>[0];

const KINDS: [jobType: string, table: string][] = [
  ['seo_crawl', 'seo_crawls'],
  ['seo_backlink_scan', 'seo_backlink_scans'],
  ['seo_keyword_research', 'seo_keyword_research_runs'],
  ['seo_performance_audit', 'seo_performance_audits'],
  ['seo_explorer_backlink_scan', 'seo_explorer_backlink_scans'],
  ['seo_explorer_keyword_scan', 'seo_explorer_keyword_scans'],
  ['seo_explorer_competitor_scan', 'seo_explorer_competitor_scans'],
];

/** One queued job of a kind, and the row that shows it. */
async function queued(jobType: string, table: string) {
  await fakeSb.from('background_jobs').insert({ job_type: jobType, workspace_id: 'ws' });
  const job = tables.background_jobs[0];
  await fakeSb.from(table).insert({
    job_id: job.id, workspace_id: 'ws', website_id: 'site', status: 'queued',
    canonical_url: 'https://example.com/', limits: {}, error_message: null, error_category: null,
  });
  return { job, row: tables[table][0] };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  tables = { background_jobs: [] };
  fakeSb = makeFakeSupabase(tables);
  work = async () => {};
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('a job is held by the run that has it', () => {
  it.each(KINDS)('%s: a run longer than the lease is not started again', async (jobType, table) => {
    const { job } = await queued(jobType, table);
    work = () => new Promise((done) => { setTimeout(done, 5 * LEASE_MS); });
    const run = tick(config);
    for (let minute = 1; minute < 5; minute++) {
      await vi.advanceTimersByTimeAsync(LEASE_MS);
      expect(await tick(config)).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(LEASE_MS);
    expect(await run).toBe(true);
    expect(job).toMatchObject({ status: 'completed', attempts: 1 });
    // Nothing goes on holding it afterwards.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a run that lost its job to a later claim of the same process stops', async () => {
    const { job, row } = await queued('seo_crawl', 'seo_crawls');
    const release: (() => void)[] = [];
    work = () => new Promise((done) => { release.push(done); });
    const first = tick(config);
    await vi.advanceTimersByTimeAsync(0);
    const firstHolder = job.locked_by;
    // The process stood still for longer than the lease.
    vi.setSystemTime(Date.now() + 2 * LEASE_MS);
    const second = tick(config);
    await vi.advanceTimersByTimeAsync(0);
    expect(job).toMatchObject({ status: 'running', attempts: 2 });
    expect(job.locked_by).not.toBe(firstHolder);

    release[0]();
    await first;
    expect(job).toMatchObject({ status: 'running', attempts: 2 });
    expect(row).toMatchObject({ status: 'running', error_message: null });

    release[1]();
    await second;
    expect(job.status).toBe('completed');
    expect(row.status).toBe('completed');
  });
});

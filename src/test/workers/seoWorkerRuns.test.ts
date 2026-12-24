/**
 * worker/seo-crawler: how a run and its job stay one thing, for every kind of
 * job the worker takes. The queue and the worker's poll are real, over an
 * in-memory database; only the work itself is faked.
 *
 *   · a job is held while its run lasts, however long a step takes;
 *   · every claim has its own holder, so a run that lost its job to a later
 *     claim, of the same process too, neither ends the job nor writes results;
 *   · an attempt that failed and will be made again is shown as waiting, not
 *     as failed: a page stops following a run that failed. An attempt whose
 *     row could not be read is one of them;
 *   · a job whose workers died on every attempt ends its run too: an open run
 *     takes one of the workspace's places.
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
/** The table that cannot be read just now. */
let unreadable: string | null;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/services/seo/crawler/crawlSite.js', () => ({
  crawlSite: async () => {
    await work();
    return {
      pagesDiscovered: 1, pagesCrawled: 1, pagesFailed: 0, pagesSkipped: 0, cancelled: false, truncatedBy: null, robotsSummary: {}, startUrl: 'https://example.com/', firstFailure: null, missingFromSitemap: [],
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
const { requestCrawlCancel } = await import('../../../server/services/seo/crawlService.js');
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
  unreadable = null;
  fakeSb = makeFakeSupabase(tables, (table, call) => call === 'read' && table === unreadable);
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

describe('an attempt that failed', () => {
  it.each(KINDS)('%s: waits for the next one, and the last one is the failure', async (jobType, table) => {
    const { job, row } = await queued(jobType, table);
    await fakeSb.from('seo_performance_results').insert({ audit_id: row.id, url: 'https://example.com/', status: 'pending' });
    const [measured] = tables.seo_performance_results;
    work = async () => {
      Object.assign(row, { progress: 40, progress_stage: 'crawling' });
      throw new Error('fetch_error: timeout');
    };
    await tick(config);
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(row).toMatchObject({ status: 'queued', progress: 0, progress_stage: null, error_message: null, error_category: null, finished_at: null });
    expect(measured.status).toBe('pending');

    await tick(config);
    expect(job).toMatchObject({ status: 'failed', attempts: 2 });
    expect(row).toMatchObject({ status: 'failed', error_message: 'fetch_error: timeout' });
    expect(row.finished_at).not.toBeNull();
    expect(measured.status).toBe(jobType === 'seo_performance_audit' ? 'unavailable' : 'pending');
  });

  it.each(KINDS)('%s: a row that could not be read is not a row that is missing', async (jobType, table) => {
    const { job, row } = await queued(jobType, table);
    unreadable = table;
    await tick(config);
    expect(job).toMatchObject({ status: 'queued', attempts: 1 });
    expect(row).toMatchObject({ status: 'queued', error_message: null });
    unreadable = null;
    await tick(config);
    expect(job).toMatchObject({ status: 'completed', attempts: 2 });

    Object.assign(tables, { background_jobs: [], [table]: [] });
    const again = await queued(jobType, table);
    unreadable = table;
    await tick(config);
    await tick(config);
    expect([again.job.status, again.row.status]).toEqual(['failed', 'failed']);

    Object.assign(tables, { background_jobs: [], [table]: [] });
    unreadable = null;
    const gone = await queued(jobType, table);
    tables[table] = [];
    await tick(config);
    expect(gone.job).toMatchObject({ status: 'failed', attempts: 1, error_message: `${table}_row_missing` });
  });

  it('that is not worth repeating is a failure at once', async () => {
    const { job, row } = await queued('seo_crawl', 'seo_crawls');
    work = async () => { throw new Error('blocked_host'); };
    await tick(config);
    expect([job.status, row.status, row.error_category]).toEqual(['failed', 'failed', 'blocked_target']);
  });

  it('leaves nothing on a crawl that then succeeds', async () => {
    const { row } = await queued('seo_crawl', 'seo_crawls');
    Object.assign(row, { error_message: 'an older failure', error_category: 'timeout', finished_at: '2026-01-01T00:00:00Z' });
    let failures = 1;
    work = async () => { if (failures-- > 0) throw new Error('timeout'); };
    await tick(config);
    await tick(config);
    expect(row).toMatchObject({ status: 'completed', error_message: null, error_category: null });
  });
});

describe('a job whose workers died on every attempt', () => {
  /** The last worker is gone: its attempt is counted, its lease ran out. */
  const abandoned = (job: Record<string, unknown>) => Object.assign(job, {
    status: 'processing', attempts: 2, locked_by: 'a worker that is gone', lock_expires_at: new Date(Date.now() - 1000).toISOString(),
  });

  it.each(KINDS)('%s: ends its run as failed', async (jobType, table) => {
    const { job, row } = await queued(jobType, table);
    abandoned(job);
    Object.assign(row, { status: 'running', progress_stage: 'crawling' });
    await fakeSb.from('seo_performance_results').insert({ audit_id: row.id, url: 'https://example.com/', status: 'pending' });
    const other = { ...row, id: 'another-run', job_id: 'another-job' };
    tables[table].push(other);

    expect(await tick(config)).toBe(false);
    expect(job).toMatchObject({ status: 'failed', attempts: 2, error_message: 'max_attempts_exceeded' });
    expect(row).toMatchObject({ status: 'failed', error_category: 'internal_error' });
    expect(row.finished_at).not.toBeNull();
    expect(other.status).toBe('running');
    expect(tables.seo_performance_results[0].status).toBe(jobType === 'seo_performance_audit' ? 'unavailable' : 'pending');
  });

  it('is not given up when its worker came back in the meantime', async () => {
    const { job, row } = await queued('seo_crawl', 'seo_crawls');
    abandoned(job);
    row.status = 'running';
    // The lease is renewed between the queue's read of the job and its write.
    const from = fakeSb.from;
    let reads = 0;
    fakeSb.from = ((name: string) => {
      if (name === 'background_jobs' && reads++ === 1) job.lock_expires_at = new Date(Date.now() + LEASE_MS).toISOString();
      return from(name);
    }) as typeof fakeSb.from;
    await tick(config);
    expect([job.status, row.status]).toEqual(['processing', 'running']);
  });

  it('Cancel closes a crawl left open beside a job that has ended', async () => {
    for (const status of ['failed', 'completed', 'cancelled']) {
      Object.assign(tables, { background_jobs: [], seo_crawls: [] });
      const { job, row } = await queued('seo_crawl', 'seo_crawls');
      job.status = status;
      row.status = 'running';
      expect(await requestCrawlCancel(config, 'ws', row.id)).toEqual({ ok: true });
      expect(row.status).toBe('cancelled');
    }
  });
});

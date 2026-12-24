/**
 * A knowledge source's status during and after a sync, and what the AI may
 * answer from meanwhile:
 *   - its chunks answer while it syncs and after a sync that failed; never
 *     while it is paused or after it was deleted;
 *   - a source paused, deleted or whose job was cancelled or taken over
 *     during the crawl stops it, stays as it was put, and nothing the crawl
 *     wrote after that answers;
 *   - a job that ends without success lets its source go in the same step:
 *     'active' when it had synced before, else 'failed', with last_error;
 *     after a cancel it is what it was;
 *   - a crawl stopped by the AI credit says so, and does not count as done.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
let TABLES: Record<string, Row[]> = {};
/** Around each update, to change a row just before or after it. */
let duringWrite: (patch: Row, write: () => Row[]) => Row[] = (_patch, write) => write();

/** Whether this read (its table and columns) or write fails, as when the database does not answer. */
let unanswered: (table: string, columns: string | null) => boolean = () => false;

/** The parts of the service client these paths use, over TABLES. */
function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Row) => boolean> = [];
      let patch: Row | null = null;
      let columns = '';
      let first = 0;
      let cap = Infinity;
      const rows = () => {
        const hit = (TABLES[table] || []).filter((r) => filters.every((f) => f(r))).slice(first, first + cap);
        if (patch) for (const r of hit) Object.assign(r, patch, { updated_at: new Date().toISOString() });
        return hit.map((r) => ({ ...r }));
      };
      const run = () => (patch ? duringWrite(patch, rows) : rows());
      const where = (f: (r: Row) => boolean) => { filters.push(f); return q; };
      const q = {
        select: (c = '') => { columns = c; return q; },
        order: () => q,
        or: (expression: string) => (expression.startsWith('status.eq.queued')
          ? where((r) => r.status === 'queued' || (r.status === 'running' && String(r.lock_expires_at) < new Date().toISOString()))
          : q),
        limit: (n: number) => { cap = n; return q; },
        range: (from: number, to: number) => { first = from; cap = to - from + 1; return q; },
        is: (c: string, v: unknown) => where((r) => (r[c] ?? null) === v),
        eq: (c: string, v: unknown) => where((r) => r[c] === v),
        neq: (c: string, v: unknown) => where((r) => r[c] !== v),
        in: (c: string, v: unknown[]) => where((r) => v.includes(r[c])),
        lt: (c: string, v: unknown) => where((r) => String(r[c]) < String(v)),
        gt: (c: string, v: unknown) => where((r) => String(r[c]) > String(v)),
        not: () => q,
        like: (c: string, v: string) => where((r) => String(r[c]).startsWith(v.replace(/%$/, ''))),
        update: (p: Row) => { patch = p; return q; },
        upsert: async () => ({ data: null, error: null }),
        insert: async (r: Row) => { (TABLES[table] ||= []).push(r); return { data: null, error: null }; },
        maybeSingle: async () => (unanswered(table, patch ? null : columns)
          ? { data: null, error: { message: 'connection terminated' } }
          : { data: run()[0] ?? null, error: null }),
        then: (resolve: (v: { data: Row[]; error: null; count: number }) => unknown) => {
          const found = run();
          return resolve({ data: found, error: null, count: found.length });
        },
      };
      return q;
    },
  };
}
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
const PLAN = { ai_kb_max_pages: 50, ai_kb_max_depth: 3, ai_kb_file_count: 5, ai_kb_file_size_mb: 5 };
let plan = PLAN;
vi.mock('../../../server/services/ai-agent/limits.js', () => ({
  resolveAiAgentDataLimits: async () => ({ limits: plan, unlimited: [] }),
}));
vi.mock('../../../server/services/ai-agent/crawler/robots.js', () => ({
  getRobotsRules: async () => ({ allow: [], disallow: [] }),
  isPathAllowedByRobots: () => true,
}));

const WS = 'ws-1';
const SITE = 'site-1';
const FILE = 'file-1';
const URLS = ['https://shop.example/', 'https://shop.example/a', 'https://shop.example/b', 'https://shop.example/c'];
const page = (links: string[]) =>
  `<html><head><title>t</title></head><body><p>${'Shipping and returns. '.repeat(40)}</p>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`;

/** Called as each page is asked for, before it is served. */
let onFetch: (n: number, url: string) => void = () => {};
let siteDown = false;
const fetched: string[] = [];
vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => {
    fetched.push(url);
    onFetch(fetched.length, url);
    if (siteDown) return { ok: false, status: 503, error: 'http_503', finalUrl: url };
    return { ok: true, status: 200, html: page(URLS), finalUrl: url };
  },
}));
/** Pages indexed before the credit ends; Infinity: never. */
let creditFor = Infinity;
vi.mock('../../../server/services/ai-agent/knowledgeIndex/indexer.js', () => ({
  getEmbedderForWorkspace: async () => null,
  indexSource: async (_c: unknown, input: { sourceId: string }) => {
    if (creditFor-- <= 0) throw new Error('ai_allowance_exhausted');
    const known = TABLES.ai_knowledge_chunks.find((c) => c.source_id === input.sourceId);
    if (known) known.status = 'active';
    else TABLES.ai_knowledge_chunks.push({ id: `new-${input.sourceId}`, workspace_id: WS, source_type: 'web_page', source_id: input.sourceId, status: 'active' });
    return { ok: true, chunksCreated: 1, chunksUpdated: 0, embeddingsGenerated: 0 };
  },
}));

// The stored file and what is read from it.
let stored: { success: boolean; data?: Buffer; error?: string } = { success: true, data: Buffer.from('text') };
let onParse: () => void = () => {};
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadFile: async () => ({ success: true }),
  deleteFile: async () => ({ success: true }),
  resolveStorageConfig: async () => null,
  downloadFile: async () => stored,
}));
vi.mock('../../../server/services/ai-agent/files/parsers.js', () => ({
  ParseError: class ParseError extends Error {},
  isSupportedMime: () => true,
  parserFor: () => 'text',
  parseAiFile: async () => {
    onParse();
    return { text: 'Shipping and returns.', parser: 'text', warnings: [], textLength: 21 };
  },
}));

const { processOne } = await import('../../../server/services/ai-agent/sourceWorker.js');
const { cancelSourceSyncJob, claimNextSourceSyncJob, failSourceSyncJob, releaseStrandedSources } =
  await import('../../../server/services/ai-agent/sourceJobs.js');
const { resumeAiFile, resolveFileLimits } = await import('../../../server/services/ai-agent/files/fileIngestion.js');
const { buildTrainOverview } = await import('../../../server/services/ai-agent/train.js');
const { isFileSourceAllowed, isWebsiteSourceAllowed } = await import('../../../server/services/ai-agent/sourcePolicy.js');
const { urlHash } = await import('../../../server/services/ai-agent/crawler/urlRules.js');

const CONFIG = {} as never;
const LAST_SYNC = '2026-01-01T00:00:00.000Z';
const source = () => TABLES.ai_data_sources[0];
const job = () => TABLES.ai_source_sync_jobs[0];
const chunks = (status: string) => TABLES.ai_knowledge_chunks.filter((c) => c.status === status).length;
const usable = () => isWebsiteSourceAllowed(source() as never, WS);
const logs = () => TABLES.ai_source_sync_logs.map((l) => l.status);

/** What the panel's routes write when the owner deletes or pauses the site, or cancels its job. */
const owner = {
  delete() {
    source().status = 'deleted';
    for (const c of TABLES.ai_knowledge_chunks) c.status = 'deleted';
    job().status = 'cancelled';
  },
  pause() {
    source().status = 'paused';
    for (const c of TABLES.ai_knowledge_chunks) if (c.status === 'active') c.status = 'stale';
  },
};

beforeEach(() => {
  plan = PLAN;
  unanswered = () => false;
  duringWrite = (_patch, write) => write();
  onFetch = () => {};
  siteDown = false;
  creditFor = Infinity;
  fetched.length = 0;
  TABLES = {
    ai_data_sources: [{
      id: SITE, workspace_id: WS, source_type: 'website', base_url: URLS[0], status: 'active',
      max_pages: 50, crawl_depth: 2, last_synced_at: LAST_SYNC, last_error: null, metadata: {},
      updated_at: new Date().toISOString(),
    }],
    ai_source_sync_jobs: [{
      id: 'job-1', workspace_id: WS, source_id: SITE, job_type: 'website_sync', status: 'queued', attempts: 0, max_attempts: 3,
      created_at: new Date().toISOString(),
    }],
    ai_knowledge_chunks: [{
      id: 'old', workspace_id: WS, source_type: 'web_page', source_id: `${SITE}:${urlHash(URLS[0])}`, status: 'active',
    }],
    ai_source_pages: [],
    ai_source_sync_logs: [],
    workspace_domains: [{ workspace_id: WS, domain: 'shop.example', is_primary: true }],
  };
});

describe('what the AI may answer from', () => {
  it.each(['active', 'syncing', 'failed'])('a website or a file that is %s', (status) => {
    expect(isWebsiteSourceAllowed({ workspace_id: WS, source_type: 'website', status }, WS)).toBe(true);
    expect(isFileSourceAllowed({ workspace_id: WS, source_type: 'file', status }, WS)).toBe(true);
  });

  it.each(['paused', 'deleted', '', 'unknown'])('never one that is "%s"', (status) => {
    expect(isWebsiteSourceAllowed({ workspace_id: WS, source_type: 'website', status }, WS)).toBe(false);
    expect(isFileSourceAllowed({ workspace_id: WS, source_type: 'file', status }, WS)).toBe(false);
  });
});

describe('a sync that ends well', () => {
  it('reads the site, clears the last error and is dated', async () => {
    source().last_error = 'http_503: https://shop.example/';
    let during: Row = {};
    onFetch = (n) => { if (n === 2) during = { ...source() }; };
    await processOne(CONFIG);
    expect(during.status).toBe('syncing');
    expect(fetched).toHaveLength(4);
    expect(source()).toMatchObject({ status: 'active', last_error: null });
    expect(source().last_synced_at).not.toBe(LAST_SYNC);
    expect(job().status).toBe('completed');
  });
});

describe('how much of a site a plan reads', () => {
  it.each([
    ['fewer pages than the source asks for', { ai_kb_max_pages: 2 }, {}, 2],
    ['unlimited pages and depth (-1): what the source asks for', { ai_kb_max_pages: -1, ai_kb_max_depth: -1 }, {}, 4],
    ['unlimited, and a source without a page count or depth of its own', { ai_kb_max_pages: -1, ai_kb_max_depth: -1 }, { max_pages: -1, crawl_depth: -1 }, 4],
  ])('%s', async (_name, limits, asked, pages) => {
    plan = { ...PLAN, ...limits };
    Object.assign(source(), asked);
    await processOne(CONFIG);
    expect(fetched).toHaveLength(pages);
  });

  it('an unlimited file size (-1) is what the platform takes, a smaller one holds', async () => {
    plan = { ...PLAN, ai_kb_file_size_mb: -1 };
    const open = await resolveFileLimits(CONFIG, WS);
    expect(open.maxFileSizeMB).toBe(50);
    expect(open.effectiveMaxFileSizeMB).toBe(open.transportMaxFileSizeMB);
    plan = PLAN;
    expect(await resolveFileLimits(CONFIG, WS)).toMatchObject({ maxFileSizeMB: 5, effectiveMaxFileSizeMB: 5 });
  });
});

describe('a source put away while it is crawled', () => {
  it('deleted: the crawl stops, it stays deleted and no chunk of it answers', async () => {
    onFetch = (n) => { if (n === 2) owner.delete(); };
    await processOne(CONFIG);
    expect(fetched).toHaveLength(2);
    expect(source().status).toBe('deleted');
    expect(chunks('active')).toBe(0);
    expect(chunks('stale')).toBe(0);
    expect(job().status).toBe('cancelled');
  });

  it('paused: the crawl stops, it stays paused and its chunks wait for it', async () => {
    onFetch = (n) => { if (n === 2) owner.pause(); };
    await processOne(CONFIG);
    expect(fetched).toHaveLength(2);
    expect(source().status).toBe('paused');
    expect(chunks('active')).toBe(0);
    expect(chunks('stale')).toBe(2);
    expect(job().status).toBe('cancelled');
  });

  it('on the last page: the end does not bring it back', async () => {
    onFetch = (n) => { if (n === 4) owner.pause(); };
    await processOne(CONFIG);
    expect(source().status).toBe('paused');
    expect(chunks('active')).toBe(0);
  });

  it.each([['begins', 'status', 'syncing'], ['ends', 'last_error', null]])('paused and resumed as it %s: nothing is retired and the job is tried again', async (_when, column, value) => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    let once = true;
    duringWrite = (patch, write) => {
      if (!once || patch[column] !== value) return write();
      once = false;
      source().status = 'paused';
      const written = write();
      source().status = 'active';
      return written;
    };
    await processOne(CONFIG);
    expect(once).toBe(false);
    expect(source().status).toBe('active');
    expect(chunks('deleted')).toBe(0);
    expect(job()).toMatchObject({ status: 'queued', last_error: 'source_status_changed' });
    await processOne(CONFIG);
    expect(job().status).toBe('completed');
    expect(source()).toMatchObject({ status: 'active', last_error: null });
  });

  it.each(['paused', 'deleted'])('before its queued job starts (%s): nothing is fetched and the job is cancelled', async (status) => {
    source().status = status;
    await processOne(CONFIG);
    expect(fetched).toEqual([]);
    expect(source().status).toBe(status);
    expect(job().status).toBe('cancelled');
  });

  it('its job cancelled: the crawl stops and the source is what it was', async () => {
    onFetch = (n) => { if (n === 2) void cancelSourceSyncJob(CONFIG, { jobId: 'job-1' }); };
    await processOne(CONFIG);
    expect(fetched).toHaveLength(2);
    expect(source()).toMatchObject({ status: 'active', last_error: null, last_synced_at: LAST_SYNC });
    expect(job().status).toBe('cancelled');
  });

  it("taken over by another worker: this one stops and leaves the source to it", async () => {
    onFetch = (n) => { if (n === 2) job().locked_by = 'another-worker'; };
    await processOne(CONFIG);
    expect(fetched).toHaveLength(2);
    expect(source().status).toBe('syncing');
    expect(job()).toMatchObject({ status: 'running', locked_by: 'another-worker' });
  });
});

describe('a job that ends without success lets its source go', () => {
  it('the site down: an earlier sync keeps answering, with the error', async () => {
    siteDown = true;
    await processOne(CONFIG);
    expect(source()).toMatchObject({ status: 'active', last_synced_at: LAST_SYNC });
    expect(String(source().last_error)).toContain('http_503');
    expect(usable()).toBe(true);
    expect(chunks('active')).toBe(1);
    expect(job()).toMatchObject({ status: 'failed' });
    expect(logs()).toEqual(['started', 'failed']);
  });

  it('the site down on its first sync: failed, with the error', async () => {
    source().last_synced_at = null;
    siteDown = true;
    await processOne(CONFIG);
    expect(source()).toMatchObject({ status: 'failed', last_synced_at: null });
    expect(String(source().last_error)).toContain('http_503');
  });

  it('a run that throws is retried with the source still syncing, then let go', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    TABLES.workspace_domains = [];
    source().status = 'syncing';
    await processOne(CONFIG);
    expect(job().status).toBe('queued');
    expect(source().status).toBe('syncing');
    await processOne(CONFIG);
    await processOne(CONFIG);
    expect(job()).toMatchObject({ status: 'failed', last_error: 'no_workspace_domain' });
    expect(source()).toMatchObject({ status: 'active', last_error: 'no_workspace_domain' });
  });

  it('a job whose worker stopped on every attempt', async () => {
    source().status = 'syncing';
    source().last_synced_at = null;
    Object.assign(job(), { status: 'running', attempts: 3, locked_by: 'gone', lock_expires_at: '2026-01-01T00:00:00.000Z' });
    expect(await claimNextSourceSyncJob(CONFIG, { workerId: 'w', lockTtlSeconds: 60 })).toBeNull();
    expect(job().status).toBe('failed');
    expect(source()).toMatchObject({ status: 'failed', last_error: 'max_attempts_exceeded' });
  });

  it('another job of the source still waiting or running keeps it syncing', async () => {
    source().status = 'syncing';
    TABLES.ai_source_sync_jobs.push({ ...job(), id: 'job-2', status: 'running' });
    await cancelSourceSyncJob(CONFIG, { jobId: 'job-1' });
    expect(source().status).toBe('syncing');
    await failSourceSyncJob(CONFIG, { jobId: 'job-2', error: 'x' });
    expect(source()).toMatchObject({ status: 'active', last_error: 'x' });
  });

  it('a source of another workspace is never touched by the job', async () => {
    source().workspace_id = 'ws-2';
    source().status = 'syncing';
    await failSourceSyncJob(CONFIG, { jobId: 'job-1', error: 'workspace_mismatch' });
    expect(source()).toMatchObject({ status: 'syncing', last_error: null });
  });

  it('a file: its page stops waiting, and it is what it was after a cancel', async () => {
    const file = (over: Row): Row => ({
      id: FILE, workspace_id: WS, source_type: 'file', status: 'syncing', last_error: null, last_synced_at: LAST_SYNC,
      metadata: { storage_path: 'k', job_status: 'queued' }, ...over,
    });
    Object.assign(job(), { source_id: FILE, job_type: 'file_ingest' });
    TABLES.ai_data_sources = [file({})];
    await cancelSourceSyncJob(CONFIG, { jobId: 'job-1' });
    expect(source()).toMatchObject({ status: 'active', last_error: null, metadata: { storage_path: 'k', job_status: 'cancelled' } });

    job().status = 'queued';
    TABLES.ai_data_sources = [file({ last_synced_at: null })];
    await cancelSourceSyncJob(CONFIG, { jobId: 'job-1' });
    expect(source()).toMatchObject({ status: 'failed', last_error: 'sync_cancelled' });

    job().status = 'queued';
    TABLES.ai_data_sources = [file({})];
    await failSourceSyncJob(CONFIG, { jobId: 'job-1', error: 'storage_path_missing' });
    expect(source()).toMatchObject({ status: 'active', last_error: 'storage_path_missing', metadata: { job_status: 'failed' } });
  });

  it('a source left syncing with no job behind it is let go after a while', async () => {
    const stranded = (id: string, over: Row = {}): Row => ({ ...source(), id, status: 'syncing', updated_at: '2026-01-01T00:00:00.000Z', ...over });
    TABLES.ai_data_sources = [
      stranded('dead'), stranded('waiting'), stranded('none', { last_synced_at: null }), stranded('new', { updated_at: new Date().toISOString() }),
    ];
    TABLES.ai_source_sync_jobs = [
      { id: '1', workspace_id: WS, source_id: 'dead', status: 'failed', last_error: 'http_500' },
      { id: '2', workspace_id: WS, source_id: 'waiting', status: 'queued' },
    ];
    await releaseStrandedSources(CONFIG);
    expect(TABLES.ai_data_sources.map((s) => [s.id, s.status, s.last_error])).toEqual([
      ['dead', 'active', 'http_500'], ['waiting', 'syncing', null], ['none', 'failed', 'sync_interrupted'], ['new', 'syncing', null],
    ]);
  });
});

describe('a file that is read again', () => {
  const ingest = async (over: Row = {}) => {
    TABLES.ai_data_sources = [{
      id: FILE, workspace_id: WS, source_type: 'file', name: 'f.txt', status: 'syncing', last_error: null, last_synced_at: LAST_SYNC,
      metadata: { storage_path: 'k', job_status: 'queued' }, ...over,
    }];
    TABLES.ai_knowledge_chunks = [{ id: 'old', workspace_id: WS, source_type: 'file', source_id: FILE, status: 'active' }];
    Object.assign(job(), { source_id: FILE, job_type: 'file_ingest', status: 'queued', attempts: 0 });
    await processOne(CONFIG);
  };
  beforeEach(() => {
    stored = { success: true, data: Buffer.from('text') };
    onParse = () => {};
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  it('ends as active and dated', async () => {
    await ingest({ last_error: 'download_failed' });
    expect(source()).toMatchObject({ status: 'active', last_error: null });
    expect(source().last_synced_at).not.toBe(LAST_SYNC);
    expect(job().status).toBe('completed');
  });

  it('cannot be read now: what it said before goes on answering, with the error', async () => {
    stored = { success: false, error: 'http_500' };
    await ingest();
    expect(source()).toMatchObject({ status: 'active', last_error: 'download_failed', last_synced_at: LAST_SYNC });
    expect(chunks('active')).toBe(1);
    expect(isFileSourceAllowed(source() as never, WS)).toBe(true);
  });

  it('cannot be read on its first time: failed, and nothing of it answers', async () => {
    stored = { success: false, error: 'http_500' };
    await ingest({ last_synced_at: null });
    expect(source()).toMatchObject({ status: 'failed', last_error: 'download_failed' });
    expect(chunks('active')).toBe(0);
  });

  it('the credit refuses it: the same', async () => {
    creditFor = 0;
    await ingest();
    expect(source()).toMatchObject({ status: 'active', last_error: 'index_failed' });
    expect(chunks('active')).toBe(1);
    expect(job()).toMatchObject({ status: 'failed', last_error: 'index_failed' });
  });

  let parsed = false;
  // A database that does not answer once, at each step of the read.
  it.each<[string, (table: string, columns: string | null) => boolean]>([
    ['its status', (t, c) => t === 'ai_data_sources' && c === 'id, source_type, workspace_id, status'],
    ['its job', (t, c) => t === 'ai_source_sync_jobs' && c === 'id, status, job_type, locked_by'],
    ['its row', (t, c) => t === 'ai_data_sources' && c === '*'],
    ['its end', (t, c) => t === 'ai_data_sources' && c === null && parsed],
  ])('%s not answered: the job waits for another try, which reads the file', async (_what, at) => {
    let left = 1;
    parsed = false;
    onParse = () => { parsed = true; };
    unanswered = (t, c) => at(t, c) && left-- > 0;
    await ingest();
    expect(left).toBeLessThan(1);
    expect(job()).toMatchObject({ status: 'queued', last_error: 'sync_interrupted' });
    expect(chunks('active')).toBe(1);
    await processOne(CONFIG);
    expect(job().status).toBe('completed');
    expect(source()).toMatchObject({ status: 'active', last_error: null });
  });

  it('a failure whose status read is not answered is tried again too, then ends with the reason', async () => {
    stored = { success: false, error: 'http_500' };
    unanswered = (t, c) => t === 'ai_data_sources' && !!c?.includes('metadata, last_synced_at');
    await ingest();
    expect(job()).toMatchObject({ status: 'queued', last_error: 'sync_interrupted' });
    await processOne(CONFIG);
    await processOne(CONFIG);
    expect(job().status).toBe('failed');
    expect(source()).toMatchObject({ status: 'active', last_error: 'sync_interrupted' });
  });

  it('read, with its last look not answered: done', async () => {
    unanswered = (_t, c) => c === 'status';
    await ingest();
    expect(job().status).toBe('completed');
    expect(source().status).toBe('active');
  });

  it('paused while it is read: it stays paused', async () => {
    onParse = () => owner.pause();
    await ingest();
    expect(source().status).toBe('paused');
    expect(chunks('active')).toBe(0);
    expect(job().status).toBe('cancelled');
  });

  it('its job cancelled while it is read: it is what it was', async () => {
    onParse = () => { void cancelSourceSyncJob(CONFIG, { jobId: 'job-1' }); };
    await ingest();
    expect(source()).toMatchObject({ status: 'active', last_error: null, last_synced_at: LAST_SYNC });
    expect(chunks('active')).toBe(1);
  });

  it('resumed: what the pause set aside answers again at once', async () => {
    TABLES.ai_data_sources = [{
      id: FILE, workspace_id: WS, source_type: 'file', name: 'f.txt', status: 'paused', last_error: null, last_synced_at: LAST_SYNC,
      metadata: { storage_path: 'k' },
    }];
    TABLES.ai_knowledge_chunks = [{ id: 'old', workspace_id: WS, source_type: 'file', source_id: FILE, status: 'stale' }];
    Object.assign(job(), { source_id: FILE, job_type: 'file_ingest', status: 'queued' });
    await resumeAiFile(CONFIG, FILE, null);
    expect(source().status).toBe('syncing');
    expect(chunks('active')).toBe(1);
  });
});

describe('a crawl stopped by the AI credit', () => {
  it('says so, is not done, and what was learned keeps answering', async () => {
    creditFor = 2;
    await processOne(CONFIG);
    expect(fetched).toHaveLength(3);
    expect(source()).toMatchObject({ status: 'active', last_error: 'ai_billing_denied', last_synced_at: LAST_SYNC });
    expect(chunks('active')).toBe(2);
    expect(job()).toMatchObject({ status: 'failed', last_error: 'ai_billing_denied' });
    expect(logs()).toEqual(['started', 'failed']);
  });
});

describe('the overview warns of a source whose last sync failed', () => {
  const failures = async () => (await buildTrainOverview(CONFIG, WS)).warnings
    .filter((w) => w.code === 'source_failed').map((w) => w.message);

  it.each([
    ['failed', 'http_503: https://shop.example/', 1],
    ['active', 'http_503: https://shop.example/', 1],
    ['active', null, 0],
    // A new sync is under way, or the owner set it aside: nothing to do.
    ['syncing', 'http_503: https://shop.example/', 0],
    ['paused', 'http_503: https://shop.example/', 0],
  ])('%s, last_error %s: %i', async (status, last_error, count) => {
    Object.assign(source(), { status, last_error, name: 'Shop' });
    const messages = await failures();
    expect(messages).toHaveLength(count);
    if (count) expect(messages[0]).toBe('Source "Shop" sync failed: http_503: https://shop.example/.');
  });
});

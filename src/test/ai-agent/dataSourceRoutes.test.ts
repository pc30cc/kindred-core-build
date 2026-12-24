// @vitest-environment node
/**
 * AI Agent data sources (server/routes/ai-agent/knowledge.ts), through the
 * real router over in-memory tables.
 *
 *   - Every route that starts a website crawl (sync, retry, rebuild) counts it
 *     towards the plan's monthly sync jobs, and none starts a second one
 *     while a job of the source is waiting or running.
 *   - Retry is for a source whose latest job failed.
 *   - Only website jobs count: files have limits of their own.
 *   - The website routes act on websites: a file has its own pause, resume,
 *     reindex and delete, which keep its chunks, jobs and stored original in
 *     step with its status.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = '11111111-1111-4111-8111-111111111111';
const OTHER_WS = '22222222-2222-4222-8222-222222222222';
const SITE = 'aaaaaaaa-0000-4000-8000-000000000001';
const FILE = 'aaaaaaaa-0000-4000-8000-000000000002';

let db: KnowledgeTables;
let isAdmin = false;
let jobsPerMonth = 5;
let crawl = { ai_kb_max_pages: 100, ai_kb_max_depth: 3 };

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/routes/ai-agent/shared.js')>()),
  authorizeMember: async () => ({ userId: 'owner', isAdmin, role: 'owner' }),
}));
vi.mock('../../../server/services/ai-agent/limits.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/limits.js')>()),
  resolveAiAgentDataLimits: async () => ({
    planSlug: 'startup',
    planName: 'Startup',
    limits: {
      ...crawl, ai_kb_jobs_per_month: jobsPerMonth, ai_kb_file_count: 5, ai_kb_file_size_mb: 5,
    },
  }),
}));

import '../../../server/lib/asyncErrors'; // as server/index.ts: a rejected handler answers 500
import { knowledgeRouter } from '../../../server/routes/ai-agent/knowledge';
import { queueWebsiteCrawl } from '../../../server/services/ai-agent/sourceJobs';

const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = {}; next(); });
app.use(knowledgeRouter);

let made = 0;
function job(values: Row = {}): Row {
  made += 1;
  return {
    id: `job-${made}`, workspace_id: WS, source_id: SITE, job_type: 'website_sync', status: 'completed',
    created_at: new Date(Date.now() - 60_000 + made).toISOString(), ...values,
  };
}
const jobs = () => db.table('ai_source_sync_jobs');
const source = (id: string) => db.table('ai_data_sources').find((r) => r.id === id)!;

const CRAWL_ROUTES = {
  sync: () => request(app).post(`/data-sources/${SITE}/sync`).send({}),
  'retry-failed-job': () => request(app).post(`/data-sources/${SITE}/retry-failed-job`).send({}),
  'rebuild-source': () => request(app).post('/knowledge-index/rebuild-source')
    .send({ workspaceId: WS, sourceType: 'website', sourceId: SITE }),
};
const crawlRoutes = Object.entries(CRAWL_ROUTES);

beforeEach(() => {
  isAdmin = false;
  jobsPerMonth = 5;
  crawl = { ai_kb_max_pages: 100, ai_kb_max_depth: 3 };
  db = new KnowledgeTables({
    ai_data_sources: [
      { id: SITE, workspace_id: WS, source_type: 'website', name: 'Site', base_url: 'https://shop.example/', status: 'active' },
      { id: FILE, workspace_id: WS, source_type: 'file', name: 'prices.pdf', status: 'active', metadata: { storage_path: 'k' } },
    ],
  });
});

describe('the monthly sync jobs of a plan', () => {
  it.each(crawlRoutes)('%s is refused once the month\'s jobs are used', async (_name, call) => {
    jobs().push(job(), job(), job(), job(), job({ status: 'failed' }));
    const res = await call();
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'plan_limit_reached', detail: 'ai_kb_jobs_per_month', limit: 5, used: 5 });
    expect(jobs()).toHaveLength(5);
  });

  it.each(crawlRoutes)('%s starts a crawl while the month has jobs left', async (_name, call) => {
    jobs().push(job(), job({ status: 'failed' }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, status: 'queued' });
    expect(jobs()).toHaveLength(3);
    expect(jobs()[2]).toMatchObject({ workspace_id: WS, source_id: SITE, status: 'queued', created_by: 'owner' });
  });

  it.each(crawlRoutes)('%s answers the job that is already running, at the limit too', async (_name, call) => {
    jobs().push(job(), job(), job(), job(), job({ id: 'running', status: 'running' }));
    const res = await call();
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, jobId: 'running', status: 'running' });
    expect(jobs()).toHaveLength(5);
  });

  it.each(crawlRoutes)('%s is a platform admin\'s without a limit', async (_name, call) => {
    isAdmin = true;
    jobs().push(job(), job(), job(), job(), job({ status: 'failed' }));
    expect((await call()).status).toBe(200);
    expect(jobs()).toHaveLength(6);
  });

  it('crawls asked for at the same time are answered in turn: one of a site, and as many as the month has left', async () => {
    const ask = (sourceId: string) => queueWebsiteCrawl({} as never, { workspaceId: WS, sourceId, jobType: 'website_sync', createdBy: 'owner' });
    const oneSite = await Promise.all([ask(SITE), ask(SITE), ask(SITE)]);
    expect(oneSite.map((a) => a.ok && a.reused)).toEqual([false, true, true]);
    expect(jobs()).toHaveLength(1);

    jobs().push(job(), job());
    const sites = await Promise.all(['site-a', 'site-b', 'site-c', 'site-d'].map(ask));
    expect(sites.map((a) => a.ok)).toEqual([true, true, false, false]);
    expect(jobs()).toHaveLength(5);
  });

  it('a request that failed does not hold up the next one', async () => {
    db.failOn.add('ai_source_sync_jobs:select');
    expect((await CRAWL_ROUTES.sync()).status).toBe(500);
    db.failOn.clear();
    expect((await CRAWL_ROUTES.sync()).status).toBe(200);
  });

  it('a plan without a ceiling (-1) starts any number', async () => {
    jobsPerMonth = -1;
    jobs().push(job());
    expect((await CRAWL_ROUTES.sync()).status).toBe(200);
  });

  it('files, other workspaces and earlier months do not use it up', async () => {
    jobs().push(
      job({ job_type: 'website_rebuild' }),
      ...Array.from({ length: 5 }, () => job({ source_id: FILE, job_type: 'file_ingest' })),
      ...Array.from({ length: 5 }, () => job({ workspace_id: OTHER_WS })),
      ...Array.from({ length: 5 }, () => job({ created_at: '2020-01-31T00:00:00.000Z' })),
    );
    const limits = await request(app).get('/data-sources/limits').query({ workspaceId: WS });
    expect(limits.body.jobs_used_this_month).toBe(1);
    expect((await CRAWL_ROUTES.sync()).status).toBe(200);
  });

  it('a count that cannot be read starts nothing', async () => {
    jobs().push(job({ status: 'failed' }));
    db.failOn.add('ai_source_sync_jobs:select');
    const res = await CRAWL_ROUTES.sync();
    expect(res.status).toBe(500);
    expect(jobs()).toHaveLength(1);
  });
});

describe('the pages and depth of a source', () => {
  it.each([
    ['are held at the plan\'s', { ai_kb_max_pages: 100, ai_kb_max_depth: 3 }, { max_pages: 100, crawl_depth: 3 }],
    ['are as asked for on an unlimited plan (-1)', { ai_kb_max_pages: -1, ai_kb_max_depth: -1 }, { max_pages: 300, crawl_depth: 5 }],
  ])('%s', async (_name, limits, saved) => {
    crawl = limits;
    db.rows.workspace_domains = [{ workspace_id: WS, domain: 'new.example', is_primary: true }];
    const made = await request(app).post('/data-sources/website').send({ workspaceId: WS, max_pages: 300, crawl_depth: 5 });
    expect(made.status).toBe(201);
    expect(made.body.item).toMatchObject(saved);
    const edited = await request(app).patch(`/data-sources/${SITE}`).send({ max_pages: 300, crawl_depth: 5 });
    expect(edited.status).toBe(200);
    expect(source(SITE)).toMatchObject(saved);
  });
});

describe('a new website', () => {
  const add = (base_url?: string) => request(app).post('/data-sources/website').send({ workspaceId: WS, base_url });
  beforeEach(() => {
    db.rows.workspace_domains = [{ workspace_id: WS, domain: 'shop.example', is_primary: true }];
    db.rows.ai_data_sources = [];
  });

  it('is read at once: its first sync is queued and logged', async () => {
    const res = await add('https://shop.example/help');
    expect(res.status).toBe(201);
    expect(res.body.sync).toEqual({ ok: true });
    expect(jobs()).toHaveLength(1);
    expect(jobs()[0]).toMatchObject({ workspace_id: WS, source_id: res.body.item.id, job_type: 'website_sync', status: 'queued', created_by: 'owner' });
    expect(db.table('ai_source_sync_logs')).toHaveLength(1);
  });

  it('is there without its first sync when the month has none left', async () => {
    jobsPerMonth = 0;
    const res = await add('https://shop.example/');
    expect(res.status).toBe(201);
    expect(res.body.sync).toEqual({ ok: false, error: 'plan_limit_reached' });
    expect(jobs()).toHaveLength(0);
  });

  it('may be typed without https://', async () => {
    const res = await add(' shop.example/help ');
    expect(res.status).toBe(201);
    expect(res.body.item.base_url).toBe('https://shop.example/help');
    expect((await add('not a site')).body).toMatchObject({ error: 'invalid_params', details: { base_url: expect.any(Array) } });
    expect((await add('other.example')).body).toEqual({ error: 'domain_not_allowed', registeredDomain: 'shop.example' });
  });

  it.each(['https://shop.example/help', 'http://shop.example/help/', 'SHOP.example/help'])('is not added twice (%s)', async (again) => {
    expect((await add('https://shop.example/help')).status).toBe(201);
    const res = await add(again);
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'source_exists' });
    expect(db.table('ai_data_sources')).toHaveLength(1);
  });

  it('is another one under www., on another path, or once the old one is deleted', async () => {
    expect((await add('https://shop.example/')).status).toBe(201);
    expect((await add('https://www.shop.example/')).status).toBe(201);
    expect((await add('https://shop.example/help')).status).toBe(201);
    db.table('ai_data_sources')[0].status = 'deleted';
    expect((await add('https://shop.example/')).status).toBe(201);
  });
});

it('the knowledge status carries a file\'s own state and error', async () => {
  Object.assign(source(FILE), { status: 'failed', last_error: 'pdf_parse_failed' });
  const res = await request(app).get('/knowledge/customer-summary').query({ workspaceId: WS });
  expect(res.body.items).toContainEqual(expect.objectContaining({
    source_id: FILE, eligible: false, reason: 'no_active_chunks', status: 'failed', last_error: 'pdf_parse_failed',
  }));
});

describe('retry-failed-job', () => {
  it.each([['completed'], ['cancelled'], [null]])('is refused when the latest job is %s', async (status) => {
    if (status) jobs().push(job({ status: 'failed' }), job({ status }));
    const res = await CRAWL_ROUTES['retry-failed-job']();
    expect(res.status).toBe(409);
    expect(res.body).toEqual({ error: 'no_failed_job' });
    expect(jobs()).toHaveLength(status ? 2 : 0);
  });
});

describe('the website routes act on websites', () => {
  const chunks = () => db.table('ai_knowledge_chunks').map((c) => c.status);
  const patch = (id: string, body: Row) => request(app).patch(`/data-sources/${id}`).send(body);

  beforeEach(() => {
    db.rows.ai_knowledge_chunks = [
      { id: 'c1', workspace_id: WS, source_type: 'web_page', source_id: `${SITE}:p1`, status: 'active' },
      { id: 'c2', workspace_id: WS, source_type: 'file', source_id: FILE, status: 'active' },
    ];
  });

  it('a website is paused and resumed with its pages', async () => {
    expect((await patch(SITE, { status: 'paused', name: 'Shop' })).body.item).toMatchObject({ status: 'paused', name: 'Shop' });
    expect(chunks()).toEqual(['stale', 'active']);
    expect((await patch(SITE, { status: 'active' })).status).toBe(200);
    expect(chunks()).toEqual(['active', 'active']);
  });

  it.each(['deleted', 'syncing', 'failed'])('the status %s is not set by hand', async (status) => {
    expect((await patch(SITE, { status })).status).toBe(400);
    expect(source(SITE).status).toBe('active');
  });

  it('a deleted website stays deleted', async () => {
    source(SITE).status = 'deleted';
    const res = await patch(SITE, { status: 'active' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'source_deleted' });
    expect(source(SITE).status).toBe('deleted');
  });

  it.each([
    ['patch', () => patch(FILE, { status: 'paused' })],
    ['delete', () => request(app).delete(`/data-sources/${FILE}`)],
    ['sync', () => request(app).post(`/data-sources/${FILE}/sync`).send({})],
    ['retry-failed-job', () => request(app).post(`/data-sources/${FILE}/retry-failed-job`).send({})],
    ['rebuild-source', () => request(app).post('/knowledge-index/rebuild-source')
      .send({ workspaceId: WS, sourceType: 'website', sourceId: FILE })],
  ])('%s leaves a file to the file routes', async (_name, call) => {
    jobs().push(job({ source_id: FILE, job_type: 'file_ingest', status: 'failed' }));
    const res = await call();
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'not_a_website_source' });
    expect(source(FILE).status).toBe('active');
    expect(chunks()).toEqual(['active', 'active']);
    expect(jobs()).toHaveLength(1);
  });
});

// @vitest-environment node
/**
 * The AI knowledge builder against a database built by the whole chain
 * (migration 379 included), through the real data layer (postgres-only), the
 * real routes and the real job processor:
 *
 *   - a draft that already has an article never writes over it: publishing
 *     changes the article's status only, accepting it again changes nothing;
 *   - "Publish all" leaves an article the team archived where it is;
 *   - a page an earlier scan made a draft of is not generated, and not paid
 *     for, a second time, whatever language either scan was started in.
 *
 * Only authentication, the AI KB plan gate, the crawler's socket and the AI
 * call are stubbed. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const who = vi.hoisted(() => ({ userId: '' }));
const site = vi.hoisted(() => ({ pages: {} as Record<string, string>, generated: [] as string[] }));

vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => who.userId,
  authorizeWorkspaceAccess: async () => ({ userId: who.userId, isAdmin: true, role: 'owner' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/adminBypass.js')>()),
  isGlobalAdmin: async () => true,
}));
vi.mock('../../../server/services/ai-kb/access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-kb/access.js')>()),
  checkAiKbAccess: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => (url in site.pages
    ? { ok: true, status: 200, html: site.pages[url], finalUrl: url }
    : { ok: false, status: 404, error: 'http_404', finalUrl: url }),
}));
vi.mock('../../../server/services/ai/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/index.js')>()),
  resolveAIConfig: async () => ({ provider: 'openai', model: 'test-model' }),
  executeAICompletion: async (_config: unknown, req: { prompt: string }) => {
    const url = /^Source URL: (\S+)/.exec(req.prompt)?.[1] ?? '';
    site.generated.push(url);
    return {
      text: JSON.stringify({
        title: `Draft of ${url}`, slug: `d-${site.generated.length}`, excerpt: 'x',
        content_html: '<p>AI text</p>', confidence: 0.9, locale: 'fa',
      }),
      model: 'test-model', provider: 'openai',
    };
  },
}));

type Row = Record<string, unknown>;

suite('AI knowledge builder: articles the team works on, pages already done', () => {
  let chain: FullChainDatabase;
  let config: never;
  let app: express.Express;
  let sb: never;
  let processJob: typeof import('../../../worker/intelligence/processor.js').processJob;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  let ws = '';

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `ai_kb_379_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    who.userId = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [who.userId]);

    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    sb = (await import('../../../server/supabase.js')).getServiceClient(config) as never;
    const { aiKbRouter } = await import('../../../server/routes/aiKb.js');
    const { knowledgeBaseRouter } = await import('../../../server/routes/knowledgeBase.js');
    ({ processJob } = await import('../../../worker/intelligence/processor.js'));
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use('/api/ai-kb', aiKbRouter);
    app.use('/api/knowledge-base', knowledgeBaseRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, who.userId]);
    site.pages = {};
    site.generated = [];
  });

  const newJob = async (locale = 'en', snapshot: Row = { maxPages: 10, maxDepth: 1, maxArticles: 10 }) => one(
    `INSERT INTO public.ai_kb_jobs (workspace_id, source_kind, source_domain, locale, plan_snapshot, status)
     VALUES ($1, 'workspace_domain', 'acme.test', $2, $3, 'running') RETURNING *`, [ws, locale, JSON.stringify(snapshot)]);
  const newDraft = async (jobId: unknown, over: Row = {}) => String((await one(
    `INSERT INTO public.ai_kb_generated_articles (workspace_id, job_id, title, slug, excerpt, content_md, locale, source_urls)
     VALUES ($1, $2, 'AI title', $3, 'AI excerpt', '<p>AI text</p>', 'en', $4) RETURNING id`,
    [ws, jobId, `draft-${randomUUID().slice(0, 8)}`, JSON.stringify(over.source_urls ?? [])])).id);
  const article = (id: unknown) => one(
    `SELECT title, content, excerpt, locale, status, to_json(updated_at)#>>'{}' AS updated_at
       FROM public.knowledge_base_articles WHERE id = $1`, [id]);
  const draftStatus = async (id: string) => (await one(`SELECT status FROM public.ai_kb_generated_articles WHERE id = $1`, [id])).status;

  /** "View and publish": the draft becomes an article, the team corrects it in the editor. */
  async function editedArticle(jobId: unknown, status: 'draft' | 'published' | 'archived') {
    const draft = await newDraft(jobId);
    const accepted = await request(app).post(`/api/ai-kb/generated/${draft}/accept`).send({});
    expect(accepted.status).toBe(200);
    const id = String(accepted.body.kb_article_id);
    const edited = await request(app).patch(`/api/knowledge-base/articles/${id}`).query({ workspaceId: ws }).send({
      article: { title: 'Edited by the team', content: '<p>Corrected prices</p>', excerpt: 'mine', locale: 'tr', status },
    });
    expect(edited.status).toBe(200);
    return { draft, id };
  }
  const TEAM_TEXT = { title: 'Edited by the team', content: '<p>Corrected prices</p>', excerpt: 'mine', locale: 'tr' };

  describe('a draft that already has an article', () => {
    it('"Publish all" keeps the text of an article edited and published in the editor', async () => {
      const job = await newJob();
      const { draft, id } = await editedArticle(job.id, 'published');
      const other = await newDraft(job.id);
      const before = await article(id);
      const events = async () => Number((await one(
        `SELECT count(*)::int AS n FROM public.knowledge_base_change_events WHERE article_id = $1`, [id])).n);
      const eventsBefore = await events();

      const res = await request(app).post(`/api/ai-kb/jobs/${job.id}/publish-all`).send({});
      expect(res.status).toBe(200);
      expect(res.body.published_count).toBe(2);
      expect(await article(id)).toEqual(before);
      expect(before).toMatchObject({ ...TEAM_TEXT, status: 'published' });
      // Nothing changed in it, so nothing is indexed again either.
      expect(await events()).toBe(eventsBefore);
      expect(await draftStatus(draft)).toBe('published');
      expect(await draftStatus(other)).toBe('published');
    });

    it('publishing puts an edited draft article on the Help Center as it stands', async () => {
      const job = await newJob();
      const { draft, id } = await editedArticle(job.id, 'draft');
      const before = await article(id);
      const res = await request(app).post(`/api/ai-kb/generated/${draft}/publish`).send({});
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ ok: true, kb_article_id: id, status: 'published', locale: 'tr' });
      const after = await article(id);
      expect(after).toMatchObject({ ...TEAM_TEXT, status: 'published' });
      expect(Date.parse(String(after.updated_at))).toBeGreaterThan(Date.parse(String(before.updated_at)));
    });

    it('accepting it once more never takes a published article back to a draft', async () => {
      const job = await newJob();
      const { draft, id } = await editedArticle(job.id, 'published');
      const res = await request(app).post(`/api/ai-kb/generated/${draft}/accept`).send({});
      expect(res.status).toBe(200);
      expect(res.body.kb_article_id).toBe(id);
      expect(await article(id)).toMatchObject({ ...TEAM_TEXT, status: 'published' });
    });

    it('"Publish all" leaves an article the team archived archived', async () => {
      const job = await newJob();
      const { draft, id } = await editedArticle(job.id, 'archived');
      const other = await newDraft(job.id);
      const res = await request(app).post(`/api/ai-kb/jobs/${job.id}/publish-all`).send({});
      expect(res.body.published.map((p: Row) => p.generated_id)).toEqual([other]);
      expect(res.body.failed_count).toBe(0);
      expect(await article(id)).toMatchObject({ ...TEAM_TEXT, status: 'archived' });
      expect(await draftStatus(draft)).toBe('accepted');
    });

    it('a draft without an article still creates one with the AI text', async () => {
      const job = await newJob();
      const draft = await newDraft(job.id);
      const res = await request(app).post(`/api/ai-kb/generated/${draft}/publish`).send({});
      expect(res.status).toBe(200);
      expect(await article(res.body.kb_article_id)).toMatchObject({
        title: 'AI title', content: '<p>AI text</p>', excerpt: 'AI excerpt', locale: 'en', status: 'published',
      });
    });

    it('379 runs twice and keeps the function to service_role', async () => {
      const { readFileSync } = await import('node:fs');
      const sql = readFileSync('database/migrations/379_ai_kb_publish_keeps_edited_article.sql', 'utf8');
      await chain.db.query(sql);
      const f = await one(
        `SELECT prosecdef, proconfig::text AS config,
                has_function_privilege('service_role', oid, 'EXECUTE') AS svc,
                has_function_privilege('authenticated', oid, 'EXECUTE') AS auth,
                has_function_privilege('anon', oid, 'EXECUTE') AS anon
           FROM pg_proc WHERE proname = '_ai_kb_apply_generated' AND pronamespace = 'public'::regnamespace`);
      expect(f).toEqual({ prosecdef: true, config: '{search_path=public}', svc: true, auth: false, anon: false });
    });
  });

  describe('a page an earlier scan made a draft of', () => {
    const HOME = 'https://acme.test/';
    const ABOUT = 'https://acme.test/about';
    const page = (body: string) => `<html><head><title>t</title></head><body>${body}</body></html>`;
    const scan = async (locale = 'en', snapshot?: Row) => {
      const job = await newJob(locale, snapshot);
      await processJob(sb, {} as never, job as never);
      return one(`SELECT * FROM public.ai_kb_jobs WHERE id = $1`, [job.id]);
    };
    const drafts = () => q(`SELECT id, job_id, status, source_urls FROM public.ai_kb_generated_articles WHERE workspace_id = $1 ORDER BY created_at, id`, [ws]);

    beforeEach(() => {
      site.pages = { [HOME]: page('<a href="/about">about</a> home'), [ABOUT]: page('about us') };
    });

    it('is not generated a second time, and the scan ends completed', async () => {
      const first = await scan('en');
      expect(first).toMatchObject({ status: 'completed', articles_generated: 2 });
      expect(site.generated).toEqual([HOME, ABOUT]);

      // The drafts are Persian although the scan was started in English: the
      // page decides, so neither language is part of the check.
      const second = await scan('tr');
      expect(site.generated).toHaveLength(2);
      expect(second).toMatchObject({ status: 'completed', articles_generated: 0, credits_used: 0, error_message: null });
      expect(await drafts()).toHaveLength(2);
      expect(await q(`SELECT url, status FROM public.ai_kb_job_pages WHERE job_id = $1 ORDER BY url`, [second.id]))
        .toEqual([{ url: HOME, status: 'skipped' }, { url: ABOUT, status: 'skipped' }]);
      const usage = await one(`SELECT event_type, metadata FROM public.ai_kb_usage WHERE job_id = $1 AND event_type LIKE 'job_%'`, [second.id]);
      expect(usage).toMatchObject({ event_type: 'job_completed', metadata: { completion_reason: 'no_new_pages', duplicates_skipped: 2 } });
    });

    it('two scans of one workspace run one after the other, so neither misses the other\'s drafts', async () => {
      const { DbJobQueueProvider } = await import('../../../server/services/ai-kb/queue.js');
      const queue = new DbJobQueueProvider(sb);
      const other = randomUUID();
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [other, `other-${other.slice(0, 8)}`, who.userId]);
      const queued = async (workspaceId: string, minutesAgo: number) => String((await one(
        `INSERT INTO public.ai_kb_jobs (workspace_id, source_kind, source_domain, plan_snapshot, created_at)
         VALUES ($1, 'workspace_domain', 'acme.test', '{"maxPages":10,"maxDepth":1,"maxArticles":10}', now() - $2::int * interval '1 minute') RETURNING id`,
        [workspaceId, minutesAgo])).id);
      const first = await queued(ws, 3);
      const second = await queued(ws, 2);
      const theirs = await queued(other, 1);

      const claimed = await queue.claimNext('worker');
      expect(claimed?.id).toBe(first);
      expect((await queue.claimNext('worker'))?.id).toBe(theirs);
      expect(await queue.claimNext('worker')).toBeNull();

      await processJob(sb, {} as never, claimed as never);
      const next = await queue.claimNext('worker');
      expect(next?.id).toBe(second);
      await processJob(sb, {} as never, next as never);
      expect(site.generated).toEqual([HOME, ABOUT]);
    });

    it('only a new page is generated, and that scan is complete, not partial', async () => {
      await scan();
      const TEAM = 'https://acme.test/team';
      site.pages[HOME] = page('<a href="/about">about</a><a href="/team">team</a> home');
      site.pages[TEAM] = page('the team');
      const second = await scan();
      expect(site.generated).toEqual([HOME, ABOUT, TEAM]);
      expect(second).toMatchObject({ status: 'completed', articles_generated: 1 });
    });

    it('a draft still waiting for review is listed with the latest scan', async () => {
      const first = await scan();
      const [a, b] = await drafts();
      expect((await request(app).post(`/api/ai-kb/generated/${a.id}/publish`).send({})).status).toBe(200);
      const second = await scan();
      const after = await drafts();
      expect(after.find((d) => d.id === a.id)).toMatchObject({ status: 'published', job_id: first.id });
      expect(after.find((d) => d.id === b.id)).toMatchObject({ status: 'pending', job_id: second.id });
    });

    it('a page whose article was deleted can be turned into one again; a rejected one is not', async () => {
      await scan();
      const [a, b] = await drafts();
      const published = await request(app).post(`/api/ai-kb/generated/${a.id}/publish`).send({});
      await q(`DELETE FROM public.knowledge_base_articles WHERE id = $1`, [published.body.kb_article_id]);
      expect((await request(app).post(`/api/ai-kb/generated/${b.id}/reject`).send({})).status).toBe(200);
      const [deleted] = a.source_urls as string[];
      site.generated = [];
      await scan();
      expect(site.generated).toEqual([deleted]);
    });

    it('another workspace with the same page has drafts of its own', async () => {
      await scan();
      const mine = ws;
      ws = randomUUID();
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [ws, `other-${ws.slice(0, 8)}`, who.userId]);
      expect(await scan()).toMatchObject({ articles_generated: 2 });
      expect(ws).not.toBe(mine);
      expect(site.generated).toHaveLength(4);
    });
  });
});

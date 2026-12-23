// @vitest-environment node
/**
 * The AI knowledge builder against a database built by the whole chain
 * (migration 379 included), through the real data layer (postgres-only) and
 * the real routes:
 *
 *   - a draft that already has an article never writes over it: publishing
 *     changes the article's status only, accepting it again changes nothing;
 *   - "Publish all" leaves an article the team archived where it is.
 *
 * Only authentication and the AI KB plan gate are stubbed. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const who = vi.hoisted(() => ({ userId: '' }));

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

type Row = Record<string, unknown>;

suite('AI knowledge builder: articles the team works on', () => {
  let chain: FullChainDatabase;
  let config: never;
  let app: express.Express;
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
    const { aiKbRouter } = await import('../../../server/routes/aiKb.js');
    const { knowledgeBaseRouter } = await import('../../../server/routes/knowledgeBase.js');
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
});

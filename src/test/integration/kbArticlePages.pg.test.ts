// @vitest-environment node
/**
 * Every article of a large knowledge base is within the dashboard's reach
 * (server/routes/knowledgeBase.ts), against a database built by the whole
 * chain and the real data layer:
 *
 *   - the list answers up to 500 articles a page and says whether more
 *     follow; the pages together are every article once, also when many share
 *     one `updated_at`;
 *   - one article is read by its id, with the plan's lock the list gives it,
 *     and only in its own workspace.
 *
 * Only authentication is stubbed. Driven by TEST_DATABASE_URL; skipped
 * without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const who = vi.hoisted(() => ({ userId: '' }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: who.userId, isAdmin: true, role: 'owner' }),
}));

type Row = Record<string, unknown>;

suite('KB articles: a knowledge base larger than one page', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let ws = '';
  let otherWs = '';
  const TOTAL = 503;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const list = (query: Row = {}) => request(app).get('/api/knowledge-base/articles').query({ workspaceId: ws, ...query });
  const read = (id: string, workspaceId = ws) => request(app).get(`/api/knowledge-base/articles/${id}`).query({ workspaceId });
  const ids = (res: { body: { articles: Row[] } }) => res.body.articles.map((a) => String(a.id));

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `kb_pages_${Date.now()}`);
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
    [ws, otherWs] = [randomUUID(), randomUUID()];
    for (const id of [ws, otherWs]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `acme-${id.slice(0, 8)}`, who.userId]);
    }
    // Saved in one go, as an import is: they all share one updated_at.
    await q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, content, status, updated_at)
             SELECT $1, 'article-' || n, 'fa', 'Article ' || n, '<p>text</p>', 'published', '2026-01-01T00:00:00Z'
             FROM generate_series(1, $2::int) n`, [ws, TOTAL]);

    const { loadConfig } = await import('../../../server/config.js');
    const config = loadConfig();
    const { knowledgeBaseRouter } = await import('../../../server/routes/knowledgeBase.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use('/api/knowledge-base', knowledgeBaseRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('the first page says more follow, the next one brings the rest', async () => {
    const first = await list();
    expect(first.status).toBe(200);
    expect(first.body.articles).toHaveLength(500);
    expect(first.body.has_more).toBe(true);
    const rest = await list({ offset: 500 });
    expect(rest.body.articles).toHaveLength(TOTAL - 500);
    expect(rest.body.has_more).toBe(false);
    expect(new Set([...ids(first), ...ids(rest)]).size).toBe(TOTAL);
    expect(rest.body.articles[0]).toMatchObject({ locked: false, feedback: { helpful: 0, neutral: 0, notHelpful: 0 } });
  });

  it('an offset past the end is an empty last page; an unreadable one is the first page', async () => {
    const past = await list({ offset: 5000 });
    expect([past.status, past.body]).toEqual([200, { articles: [], has_more: false }]);
    for (const offset of ['-5', 'x', '1.5']) {
      const res = await list({ offset });
      expect(res.status).toBe(200);
      expect(res.body.articles).toHaveLength(500);
    }
  });

  it('one article is read by its id, whatever its place in the list', async () => {
    const last = (await list({ offset: 500 })).body.articles.at(-1) as Row;
    const res = await read(String(last.id));
    expect(res.status).toBe(200);
    expect(res.body.article).toMatchObject({
      id: last.id, title: last.title, content: '<p>text</p>', locked: false, knowledge_base_categories: null,
    });
  });

  it('another workspace\'s article, an unknown one and a broken id are not found', async () => {
    const id = ids(await list())[0];
    expect([(await read(id, otherWs)).status, (await read(randomUUID())).status, (await read('nope')).status]).toEqual([404, 404, 400]);
  });

  it('an article over the plan\'s limit is read as locked', async () => {
    const plan = (await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
      VALUES ('Small', 'small-kb', '{"USD":{"monthly":900,"yearly":9000}}', '{"max_kb_articles":1}', '{}', true, false, false, 10) RETURNING id`))[0].id;
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
             VALUES ($1, $2, 'active', 'monthly', 'account', now() - interval '1 day', now() + interval '20 days')
             ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    await q(`INSERT INTO public.billing_settings (edition, locks_enabled) VALUES ('international', true), ('iran', true)
             ON CONFLICT (edition) DO UPDATE SET locks_enabled = true`);
    (await import('../../../server/services/billing/locks/state.js')).clearLockStateCache();
    (await import('../../../server/services/knowledge-base/locks.js')).forgetKbLock(ws);
    const articles = (await list()).body.articles as Row[];
    const locked = articles.find((a) => a.locked)!;
    expect((await read(String(locked.id))).body.article.locked).toBe(true);
  });
});

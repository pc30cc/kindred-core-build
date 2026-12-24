// @vitest-environment node
/**
 * The knowledge base's write API (server/routes/knowledgeBase.ts) and an
 * article's slug and version, against a database built by the whole chain
 * and the real data layer:
 *
 *   - an article sent without a slug gets one from its title, whatever the
 *     alphabet, with a number when another article has it;
 *   - a slug the writer chose is never changed: 409 slug_taken when another
 *     article (or category) of that language has it;
 *   - an edit says which version it was made on (`expected_updated_at`): 409
 *     article_changed when the article was saved since, and nothing is
 *     written. An older panel sends none and saves as before.
 *
 * Only authentication, the article quota and the publish permission are
 * stubbed. Driven by TEST_DATABASE_URL; skipped without it.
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
vi.mock('../../../server/services/billing/kbArticleQuota.js', () => ({
  resolveKbArticleQuota: async () => ({ allowed: true }),
  isKbQuotaDenied: () => false,
}));

type Row = Record<string, unknown>;

suite('KB articles: slug and version', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  const ws = randomUUID();
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const create = (article: Row) => request(app).post('/api/knowledge-base/articles').query({ workspaceId: ws })
    .send({ workspaceId: ws, article: { locale: 'fa', ...article } });
  const patch = (id: string, article: Row) => request(app).patch(`/api/knowledge-base/articles/${id}`).query({ workspaceId: ws })
    .send({ workspaceId: ws, article });
  const slugOf = async (article: Row) => {
    const res = await create(article);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return res.body.article.slug as string;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `kb_slug_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    who.userId = owner;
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

  it('an article without a slug gets its title\'s, in its own alphabet', async () => {
    expect(await slugOf({ title: 'بازگشت', slug: '' })).toBe('بازگشت');
    expect(await slugOf({ title: 'راهنمای خرید' })).toBe('راهنمای-خرید');
    // What a panel opened before this one sends for a Persian title.
    expect(await slugOf({ title: 'روش پرداخت', slug: '-' })).toBe('روش-پرداخت');
  });

  it('a second and later article of the same title get a number, then a tail of their own', async () => {
    const slugs: string[] = [];
    for (let i = 0; i < 6; i++) slugs.push(await slugOf({ title: 'ارسال سفارش', slug: '' }));
    expect(slugs.slice(0, 3)).toEqual(['ارسال-سفارش', 'ارسال-سفارش-2', 'ارسال-سفارش-3']);
    expect(new Set(slugs).size).toBe(6);
    for (const slug of slugs) expect(slug.startsWith('ارسال-سفارش')).toBe(true);
    // Another language is another address.
    expect(await slugOf({ title: 'ارسال سفارش', slug: '', locale: 'en' })).toBe('ارسال-سفارش');
  });

  it('a title with no letter still gets an address', async () => {
    expect(await slugOf({ title: '؟؟' })).toMatch(/^article-[0-9a-f]{8}$/);
  });

  it('a slug the writer chose and another article has: 409 slug_taken, nothing written', async () => {
    expect(await slugOf({ title: 'One', slug: 'pay' })).toBe('pay');
    const taken = await create({ title: 'Two', slug: 'pay' });
    expect([taken.status, taken.body]).toEqual([409, { error: 'slug_taken' }]);
    const other = (await create({ title: 'Three', slug: 'three' })).body.article;
    const moved = await patch(other.id, { slug: 'pay', title: 'Not saved' });
    expect([moved.status, moved.body]).toEqual([409, { error: 'slug_taken' }]);
    expect((await q(`SELECT title, slug FROM public.knowledge_base_articles WHERE id = $1`, [other.id]))[0]).toEqual({ title: 'Three', slug: 'three' });
  });

  it('a slug emptied in an edit is made from the title again; one that is not sent, or is kept, stays', async () => {
    const id = (await create({ title: 'پیگیری', slug: 'old' })).body.article.id;
    expect((await patch(id, { slug: '', title: 'پیگیری مرسوله' })).body.article.slug).toBe('پیگیری-مرسوله');
    // Without the title in the edit: the article's own.
    expect((await patch(id, { slug: ' ' })).body.article.slug).toBe('پیگیری-مرسوله');
    expect((await patch(id, { title: 'دیگر' })).body.article.slug).toBe('پیگیری-مرسوله');
    expect((await patch('00000000-0000-4000-8000-0000000000ff', { slug: '' })).status).toBe(404);
    // An address already given out is not moved by an edit.
    await q(`UPDATE public.knowledge_base_articles SET slug = '-' WHERE id = $1`, [id]);
    expect((await patch(id, { slug: '-', title: 'دیگر' })).body.article.slug).toBe('-');
  });

  it('a category\'s slug another category has: 409 slug_taken', async () => {
    const category = (slug: string) => request(app).post('/api/knowledge-base/categories').query({ workspaceId: ws })
      .send({ workspaceId: ws, category: { name: slug, slug, locale: 'fa' } });
    expect((await category('shop')).status).toBe(201);
    const second = await category('shop');
    expect([second.status, second.body]).toEqual([409, { error: 'slug_taken' }]);
    const id = (await category('help')).body.category.id;
    const moved = await request(app).patch(`/api/knowledge-base/categories/${id}`).query({ workspaceId: ws }).send({ workspaceId: ws, category: { slug: 'shop' } });
    expect([moved.status, moved.body]).toEqual([409, { error: 'slug_taken' }]);
  });

  it('an edit made on an older version: 409 article_changed, and the newer text stays', async () => {
    const opened = (await create({ title: 'Prices', slug: 'prices', content: 'first' })).body.article;
    const mine = await patch(opened.id, { content: 'second', expected_updated_at: opened.updated_at });
    expect([mine.status, mine.body.article?.content]).toEqual([200, 'second']);
    expect(mine.body.article).not.toHaveProperty('expected_updated_at');

    const late = await patch(opened.id, { content: 'third', expected_updated_at: opened.updated_at });
    expect([late.status, late.body]).toEqual([409, { error: 'article_changed' }]);
    expect((await q(`SELECT content FROM public.knowledge_base_articles WHERE id = $1`, [opened.id]))[0].content).toBe('second');

    // On the version it has now, and from a panel that names none.
    expect((await patch(opened.id, { content: 'fourth', expected_updated_at: mine.body.article.updated_at })).status).toBe(200);
    expect((await patch(opened.id, { content: 'fifth' })).status).toBe(200);
    expect((await patch(opened.id, { content: 'x', expected_updated_at: 'yesterday' })).body.error).toBe('invalid_article');
  });
});

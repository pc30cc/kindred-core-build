// @vitest-environment node
/**
 * The help center while the database cannot be read (server/routes/kb.ts): a
 * read that failed is a 503 with Retry-After, on the widget's JSON routes and
 * on the server-rendered pages. "Not found" and an empty list are answers of
 * a read that worked, so neither a visitor nor a search engine is told that
 * an article is gone when it is not.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const h = vi.hoisted(() => ({ fails: '' as '' | 'knowledge_base_articles' | 'knowledge_base_categories', rows: {} as Record<string, unknown[]> }));

vi.mock('../../../server/supabase.js', () => {
  const read = (table: string) => {
    const answer = () => (h.fails === table
      ? { data: null, error: { code: '57P03', message: 'the database system is starting up' } }
      : { data: h.rows[table] ?? [], error: null });
    const b: Record<string, unknown> = {};
    for (const m of ['select', 'eq', 'order', 'in', 'is', 'or', 'limit', 'range']) b[m] = () => b;
    b.maybeSingle = async () => ({ data: null, error: null });
    b.then = (resolve: (r: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
    return b;
  };
  return { getServiceClient: () => ({ from: read, rpc: () => read('knowledge_base_articles') }) };
});
vi.mock('../../../server/services/widget/public.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/public.js')>()),
  resolveWorkspaceIdFromOrigin: async () => WS,
}));
vi.mock('../../../server/services/platformHosts.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformHosts.js')>()),
  isPlatformWorkspace: async () => false,
}));
vi.mock('../../../server/services/platformRegion.js', () => ({
  clampLocaleToPlatformRegion: async (_c: unknown, l: string) => l,
  getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../server/services/knowledge-base/locks.js', () => ({
  resolveKbLock: async () => ({ active: false }),
  applyKbUnlockedFilter: (q: unknown) => q,
}));

const { publicKbRouter, widgetKbRouter } = await import('../../../server/routes/kb.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/widget/kb', widgetKbRouter);
app.use(publicKbRouter);

const ARTICLE = { id: 'a1', title: 'Returns', slug: 'returns', excerpt: '', content: '<p>y</p>', locale: 'en', updated_at: null, category_id: null };
const CATEGORY = { id: 'c1', name: 'Shop', slug: 'shop', locale: 'en' };

beforeEach(() => {
  h.fails = '';
  h.rows = { knowledge_base_articles: [ARTICLE], knowledge_base_categories: [CATEGORY] };
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

const JSON_READS = [
  ['articles', `/api/widget/kb/categories?workspace_id=${WS}`],
  ['categories', `/api/widget/kb/categories?workspace_id=${WS}`],
  ['articles', `/api/widget/kb/article?workspace_id=${WS}&slug=returns`],
  ['articles', `/api/widget/kb/article?workspace_id=${WS}&slug=returns&meta=1`],
  ['articles', '/api/widget/kb/category-articles?slug=shop'],
  ['categories', '/api/widget/kb/category-articles?slug=shop'],
  ['articles', `/api/widget/kb/search?workspace_id=${WS}&q=returns`],
] as const;
const PAGES = [
  ['articles', '/help/en'],
  ['categories', '/help/tr'],
  ['articles', '/help/en/a/returns'],
  ['articles', '/help/en/c/shop'],
  ['categories', '/help/fa/c/shop'],
  ['articles', '/help/en/search?q=returns'],
  ['categories', '/help/sitemap.xml'],
] as const;

describe('while the database cannot be read', () => {
  it.each(JSON_READS)('%s: %s is 503 unavailable', async (table, path) => {
    expect((await request(app).get(path)).status).toBe(200);
    h.fails = `knowledge_base_${table}`;
    const res = await request(app).get(path);
    expect([res.status, res.body.error]).toEqual([503, 'unavailable']);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
  });

  it.each(PAGES)('%s: %s is 503, in the page\'s language', async (table, path) => {
    expect((await request(app).get(path)).status).toBe(200);
    h.fails = `knowledge_base_${table}`;
    const res = await request(app).get(path);
    expect(res.status).toBe(503);
    expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    expect(res.text).not.toMatch(/not found|No articles|starting up/i);
    if (path.startsWith('/help/fa')) expect(res.text).toContain('مرکز راهنما فعلاً در دسترس نیست');
    if (path.startsWith('/help/tr')) expect(res.text).toContain('Yardım merkezine şu anda ulaşılamıyor');
  });

  it('a read that finds nothing is still a 404 or an empty list', async () => {
    h.rows = {};
    expect((await request(app).get(`/api/widget/kb/article?workspace_id=${WS}&slug=gone`)).status).toBe(404);
    expect((await request(app).get('/help/en/a/gone')).status).toBe(404);
    expect((await request(app).get('/help/en/c/gone')).status).toBe(404);
    expect((await request(app).get(`/api/widget/kb/categories?workspace_id=${WS}`)).body).toMatchObject({ categories: [], articles: [] });
    expect((await request(app).get(`/api/widget/kb/search?workspace_id=${WS}&q=x1`)).body.results).toEqual([]);
  });

  it('an address the database cannot hold is not found, never "try again"', async () => {
    h.fails = 'knowledge_base_articles';
    expect((await request(app).get(`/api/widget/kb/article?workspace_id=${WS}&slug=a%00b`)).status).toBe(404);
    expect((await request(app).get('/help/en/a/a%00b')).status).toBe(404);
    h.fails = 'knowledge_base_categories';
    expect((await request(app).get('/help/en/c/a%00b')).status).toBe(404);
    expect((await request(app).get('/api/widget/kb/category-articles?slug=a%00b')).body).toEqual({ articles: [] });
  });
});

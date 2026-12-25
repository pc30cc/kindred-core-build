// @vitest-environment node
/**
 * GET /api/widget/kb/categories?featured=… (docs/visitor-widget/P1.md §3), the
 * home cards' articles, over the real help-center router and an in-memory
 * data layer that filters as asked: the live titles in the order asked, only
 * of what a visitor may read, and nothing at all when not asked. An article
 * published and then taken back is listed, featured and opened, then absent
 * from both and 404, with no cache in between.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const OTHER = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0f';
type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ rows: [] as Record<string, unknown>[], reads: [] as string[], failFeatured: false }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      let columns = '';
      let rows = table === 'knowledge_base_articles' ? [...h.rows] : [];
      let from = 0;
      let to = Infinity;
      let bySlugs = false;
      const orders: Array<[string, boolean]> = [];
      const b: Record<string, unknown> = {};
      Object.assign(b, {
        select: (c: string) => { columns = c; return b; },
        eq: (c: string, v: unknown) => { rows = rows.filter((r) => r[c] === v); return b; },
        in: (c: string, v: unknown[]) => { bySlugs = c === 'slug'; rows = rows.filter((r) => v.includes(r[c])); return b; },
        order: (c: string, o: { ascending: boolean }) => { orders.push([c, o.ascending]); return b; },
        limit: (n: number) => { to = n - 1; return b; },
        range: (f: number, t: number) => { from = f; to = t; return b; },
        then: (done: (r: unknown) => unknown) => {
          h.reads.push(`${table}:${columns}`);
          if (bySlugs && h.failFeatured) return Promise.resolve({ data: null, error: { message: 'timeout' } }).then(done);
          const sorted = rows.sort((x, y) => {
            for (const [c, up] of orders) {
              const d = String(x[c] ?? '').localeCompare(String(y[c] ?? ''));
              if (d) return up ? d : -d;
            }
            return 0;
          });
          const data = sorted.slice(from, to + 1).map((r) => Object.fromEntries(columns.split(', ').map((c) => [c, r[c] ?? null])));
          return Promise.resolve({ data, error: null }).then(done);
        },
      });
      return b;
    },
  }),
}));
vi.mock('../../../server/services/knowledge-base/locks.js', () => ({
  resolveKbLock: async () => ({ active: false }),
  applyKbUnlockedFilter: (q: unknown) => q,
}));

const { widgetKbRouter } = await import('../../../server/routes/kb.js');
const app = express();
app.use((req, _res, next) => { (req as unknown as Record<string, unknown>).serverConfig = {}; next(); });
app.use('/api/widget/kb', widgetKbRouter);
const categories = (featured?: string | string[]) => request(app).get('/api/widget/kb/categories')
  .query({ workspace_id: WS, ...(featured === undefined ? {} : { featured }) });
const article = (slug: string) => request(app).get('/api/widget/kb/article').query({ workspace_id: WS, slug });

const row = (slug: string, over: Row = {}): Row => ({
  id: `id-${slug}`, workspace_id: WS, status: 'published', title: `Title ${slug}`, slug, excerpt: `About ${slug}`, content: '<p>x</p>',
  category_id: null, sort_order: 0, locale: 'en', updated_at: '2026-10-10T00:00:00Z', ...over,
});

beforeEach(() => {
  h.rows = [row('a'), row('b', { excerpt: null }), row('draft', { status: 'draft' }), row('c', { workspace_id: OTHER })];
  h.reads = [];
  h.failFeatured = false;
});

describe('GET /api/widget/kb/categories?featured', () => {
  it('without it: the answer has no such key and nothing more is read', async () => {
    const plain = await categories();
    expect(plain.status).toBe(200);
    expect(Object.keys(plain.body)).toEqual(['locale', 'categories', 'articles', 'article_total']);
    const reads = h.reads.length;
    h.reads = [];
    const asked = await categories('b,a');
    expect(h.reads).toHaveLength(reads + 1);
    const { featured, ...rest } = asked.body;
    expect(rest).toEqual(plain.body);
    expect(featured).toEqual([
      { slug: 'b', title: 'Title b', excerpt: '' },
      { slug: 'a', title: 'Title a', excerpt: 'About a' },
    ]);
  });

  it('a draft, another workspace’s article and an unknown slug are left out; the newest of one slug in two languages is the one that opens', async () => {
    h.rows.push(row('a', { id: 'id-a-fa', locale: 'fa', title: 'Newer a', updated_at: '2026-11-01T00:00:00Z' }));
    expect((await categories('draft,c,nope,a')).body.featured).toEqual([{ slug: 'a', title: 'Newer a', excerpt: 'About a' }]);
    expect((await article('a')).body.article.title).toBe('Newer a');
  });

  it('four slugs at most, once each; a wrong one is no error', async () => {
    h.rows = ['a', 'b', 'c', 'd', 'e'].map((s) => row(s));
    const slugs = (res: { body: { featured: Array<{ slug: string }> } }) => res.body.featured.map((f) => f.slug);
    expect(slugs(await categories(' a ,a,,b,c,d,e'))).toEqual(['a', 'b', 'c', 'd']);
    const odd = await categories(`${'x'.repeat(201)},\u0000,a`);
    expect(odd.status).toBe(200);
    expect(slugs(odd)).toEqual(['a']);
    expect((await categories('')).body.featured).toEqual([]);
    const twice = await categories(['a', 'b']);
    expect(twice.status).toBe(200);
    expect(twice.body).not.toHaveProperty('featured');
  });

  it('a featured read that fails costs the cards alone, not the help center', async () => {
    h.failFeatured = true;
    const res = await categories('a');
    expect(res.status).toBe(200);
    expect(res.body.articles).toHaveLength(2);
    expect(res.body).not.toHaveProperty('featured');
  });

  it('published, then taken back: listed, featured and opened, then in neither and 404', async () => {
    const target = h.rows.find((r) => r.slug === 'draft')!;
    expect((await article('draft')).status).toBe(404);
    target.status = 'published';
    const live = await categories('draft');
    expect(live.body.articles.map((a: Row) => a.slug)).toContain('draft');
    expect(live.body.featured).toEqual([{ slug: 'draft', title: 'Title draft', excerpt: 'About draft' }]);
    expect((await article('draft')).status).toBe(200);
    target.status = 'draft';
    const gone = await categories('draft');
    expect(gone.body.articles.map((a: Row) => a.slug)).not.toContain('draft');
    expect(gone.body.featured).toEqual([]);
    expect((await article('draft')).status).toBe(404);
  });
});

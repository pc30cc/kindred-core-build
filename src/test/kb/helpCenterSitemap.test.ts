// @vitest-environment node
/**
 * GET /help/sitemap.xml (server/routes/kb.ts) names every published article:
 * a read gives at most 1,000 rows, so the articles are read page by page, in
 * one order, up to the 50,000 addresses a sitemap may hold. A read that fails
 * is "try again later" (search engines keep the list they have), never a
 * shorter list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

type Row = Record<string, unknown>;
/** The data layer's max rows (server/db/pool.ts, DATABASE_MAX_ROWS). */
const MAX_ROWS = 1_000;
const WS = '00000000-0000-4000-8000-000000000001';
const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>, failFrom: Infinity, failTable: '', reads: 0,
  /** Requests that got to the help center's data, and what its reads wait for. */
  requests: 0, hold: Promise.resolve(),
}));

vi.mock('../../../server/supabase.js', () => {
  const query = (table: string): object => {
    const filters: Array<(r: Row) => boolean> = [];
    let order: string | null = null;
    let window: [number, number] = [0, Infinity];
    const run = () => {
      if (table === h.failTable) return { data: null, error: { message: 'canceling statement' } };
      if (table === 'knowledge_base_articles') {
        h.reads++;
        if (window[0] >= h.failFrom) return { data: null, error: { message: 'canceling statement' } };
      }
      let rows = (h.tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
      // Without an order the rows come as they are stored: here, mixed up.
      if (order) rows = [...rows].sort((a, b) => (String(a[order!]) < String(b[order!]) ? -1 : 1));
      return { data: rows.slice(window[0], Math.min(window[1], window[0] + MAX_ROWS)), error: null };
    };
    const builder: object = new Proxy({}, {
      get(_t, prop) {
        if (prop === 'then') return (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => h.hold.then(run).then(ok, no);
        if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: run().data?.[0] ?? null, error: null });
        if (prop === 'eq') return (col: string, value: unknown) => { filters.push((r) => r[col] === value); return builder; };
        if (prop === 'order') return (col: string) => { order ??= col; return builder; };
        if (prop === 'range') return (from: number, to: number) => { window = [from, to + 1]; return builder; };
        if (prop === 'limit') return (n: number) => { window = [0, n]; return builder; };
        return () => builder;
      },
    });
    return builder;
  };
  return { getServiceClient: () => ({ from: query, rpc: () => query('rpc') }) };
});
vi.mock('../../../server/services/widget/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/widget/public.js')>()),
  resolveWorkspaceIdFromOrigin: async () => { h.requests++; return WS; },
}));

const { publicKbRouter } = await import('../../../server/routes/kb.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { selfHostBillingUnlimited: true } }); next(); });
app.use(publicKbRouter);

const articles = (n: number) => {
  const rows = Array.from({ length: n }, (_, i) => ({
    id: String(i).padStart(6, '0'), workspace_id: WS, status: 'published', locale: 'en', slug: `a-${i}`, updated_at: '2026-12-01T00:00:00Z',
  }));
  return [...rows.filter((_, i) => i % 2), ...rows.filter((_, i) => i % 2 === 0)];
};
const sitemap = () => request(app).get('/help/sitemap.xml').set('Host', 'help.example.com');
const slugsIn = (xml: string) => [...xml.matchAll(/\/a\/(a-\d+)</g)].map((m) => m[1]);

beforeEach(() => {
  h.failFrom = Infinity;
  h.failTable = '';
  h.reads = 0;
  h.requests = 0;
  h.hold = Promise.resolve();
  h.tables = { knowledge_base_categories: [{ workspace_id: WS, locale: 'en', slug: 'start' }], knowledge_base_articles: articles(2_350) };
});

describe('the help center sitemap', () => {
  it('names every published article, each once', async () => {
    h.tables.knowledge_base_articles.push({ id: 'x', workspace_id: WS, status: 'draft', locale: 'en', slug: 'a-999999', updated_at: null });
    const res = await sitemap();
    expect(res.status).toBe(200);
    const slugs = slugsIn(res.text);
    expect(slugs).toHaveLength(2_350);
    expect(new Set(slugs).size).toBe(2_350);
    expect(slugs).not.toContain('a-999999');
    expect(res.text).toContain('/help/en/c/start</loc>');
  });

  it('writes a slug in another alphabet encoded', async () => {
    h.tables.knowledge_base_categories[0].slug = 'خرید';
    h.tables.knowledge_base_articles = [{ id: '1', workspace_id: WS, status: 'published', locale: 'fa', slug: 'راهنمای-خرید', updated_at: null }];
    const { text } = await sitemap();
    expect(text).toContain(`/help/en/c/${encodeURIComponent('خرید')}</loc>`);
    expect(text).toContain(`/help/fa/a/${encodeURIComponent('راهنمای-خرید')}</loc>`);
  });

  it('a small help center is one read', async () => {
    h.tables.knowledge_base_articles = articles(3);
    expect(slugsIn((await sitemap()).text)).toEqual(['a-0', 'a-1', 'a-2']);
    expect(h.reads).toBe(1);
  });

  it('holds 50,000 addresses at most', async () => {
    h.tables.knowledge_base_articles = articles(50_500);
    const res = await sitemap();
    expect(res.text.match(/<url>/g)).toHaveLength(50_000);
  }, 30_000);

  it.each([
    ['the second page of articles', () => { h.failFrom = 1_000; }],
    ['the categories', () => { h.failTable = 'knowledge_base_categories'; }],
  ])('a read that fails (%s) is "try again later", never a shorter list', async (_what, fail) => {
    fail();
    const res = await sitemap();
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBeDefined();
    expect(res.text).not.toContain('<url>');
  });

  it('requests at one time share one reading, and the next one reads again', async () => {
    let go = () => {};
    h.hold = new Promise<void>((resolve) => { go = resolve; });
    const together = Array.from({ length: 6 }, () => sitemap().then((res) => res));
    await vi.waitFor(() => expect(h.requests).toBe(6));
    go();
    for (const res of await Promise.all(together)) expect(slugsIn(res.text)).toHaveLength(2_350);
    expect(h.reads).toBe(3);
    h.tables.knowledge_base_articles = articles(3);
    expect(slugsIn((await sitemap()).text)).toHaveLength(3);
  });
});

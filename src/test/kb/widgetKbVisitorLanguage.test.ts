// @vitest-environment node
/**
 * A visitor whose widget speaks a language pack (docs/visitor-widget/P2A.md)
 * reads the workspace's articles in the language they were written in: a
 * German visitor of a Persian shop gets its Persian help list, its article
 * pages and an article, never an empty help center or an error.
 * The real widgetKbRouter over fakeServiceDb.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
const { widgetKbRouter } = await import('../../../server/routes/kb.js');

const WS = '11111111-1111-4111-8111-111111111111';
const CAT = '22222222-2222-4222-8222-222222222222';
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { selfHostBillingUnlimited: true } }); next(); });
app.use('/api/widget/kb', widgetKbRouter);
const get = (path: string, query: object) => request(app).get(`/api/widget/kb${path}`).query({ workspace_id: WS, ...query });

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.knowledge_base_categories = [{ id: CAT, workspace_id: WS, name: 'سفارش', slug: 'orders', sort_order: 1 }];
  state.db.tables.knowledge_base_articles = ['ارسال سفارش', 'بازگشت کالا'].map((title, i) => ({
    id: `a-${i}`, workspace_id: WS, category_id: CAT, title, slug: `a-${i}`, excerpt: '', content: 'متن', locale: 'fa', status: 'published', visibility: 'public', sort_order: i, updated_at: '2026-01-01',
  }));
});

describe.each(['de', 'pt-BR', 'zh-Hans', 'ar'])('a widget in %s over Persian articles', (locale) => {
  it('lists, pages and opens them', async () => {
    const list = await get('/categories', { locale });
    expect(list.status, list.text).toBe(200);
    expect(list.body.articles.map((a: { title: string }) => a.title)).toEqual(['ارسال سفارش', 'بازگشت کالا']);
    expect(list.body.categories).toEqual([expect.objectContaining({ name: 'سفارش', article_count: 2 })]);
    expect((await get('/articles', { locale, category_id: CAT })).body.articles).toHaveLength(2);
    const article = await get('/article', { locale, slug: 'a-1' });
    expect(article.body.article).toMatchObject({ title: 'بازگشت کالا', locale: 'fa' });
  });
});

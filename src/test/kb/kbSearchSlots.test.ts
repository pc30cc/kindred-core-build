// @vitest-environment node
/**
 * The help search reads a workspace's whole published text, on the few
 * database connections the API shares, so only a few searches run at one
 * time (server/services/knowledge-base/searchSlots.ts), and of one workspace
 * fewer still. One over that waits its turn; when none comes up in time it is
 * told "try again shortly", never "nothing found". The help center's search
 * page is under the widget search's rate limits.
 *
 * The routes are real; the data layer is a double whose searches end when
 * the test says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({
  /** The searches being read now: the workspace, and how to end each. */
  open: [] as Array<{ workspaceId: string; end: () => void }>,
  hold: true,
  host: '',
}));

vi.mock('../../../server/supabase.js', () => {
  const chain = (run: () => Promise<unknown>): object => new Proxy({}, {
    get(_t, prop) {
      if (prop === 'then') return (ok: (r: unknown) => unknown, no?: (e: unknown) => unknown) => run().then(ok, no);
      if (prop === 'maybeSingle' || prop === 'single') return async () => ({ data: null, error: null });
      return () => chain(run);
    },
  });
  return {
    getServiceClient: () => ({
      from: () => chain(async () => ({ data: [], error: null })),
      rpc: (_name: string, args: { p_workspace_id: string }) => chain(() => new Promise((resolve) => {
        const result = { data: [{ id: 'a', slug: 'found', title: 'Found', excerpt: '', locale: 'en' }], error: null };
        if (!h.hold) return resolve(result);
        const entry = { workspaceId: args.p_workspace_id, end: () => { h.open.splice(h.open.indexOf(entry), 1); resolve(result); } };
        h.open.push(entry);
      })),
    }),
  };
});
vi.mock('../../../server/services/widget/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/widget/public.js')>()),
  resolveWorkspaceIdFromOrigin: async () => h.host,
}));

const { widgetKbRouter, publicKbRouter } = await import('../../../server/routes/kb.js');
const { publicKbRateLimiter, publicKbGlobalCeiling } = await import('../../../server/middleware/security.js');
const { suggestKbArticles, __resetKbSuggestCachesForTests } = await import('../../../server/services/knowledge-base/widgetSuggest.js');
const { KB_SEARCHES_AT_ONCE, KB_SEARCHES_PER_WORKSPACE, KB_SEARCH_WAIT_MS } = await import('../../../server/services/knowledge-base/searchSlots.js');

const ws = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const config = { selfHostBillingUnlimited: true };
const app = express();
app.set('trust proxy', true);
app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
app.use('/api/widget/kb', widgetKbRouter);
app.use(publicKbRouter);

const search = (workspaceId: string, q = 'order') =>
  request(app).get('/api/widget/kb/search').query({ workspace_id: workspaceId, q }).then((r) => r);
const page = (address = '10.0.0.1', locale = 'en') =>
  request(app).get(`/help/${locale}/search`).set('X-Forwarded-For', address).query({ q: 'order' }).then((r) => r);
const openOf = (workspaceId: string) => h.open.filter((s) => s.workspaceId === workspaceId).length;
const until = (check: () => boolean) => vi.waitFor(() => expect(check()).toBe(true));
/** Lets every request that can move move. */
const settle = () => new Promise((r) => setTimeout(r, 50));
const drain = async (all: Array<Promise<unknown>>) => {
  h.hold = false;
  while (h.open.length) h.open[0].end();
  await Promise.all(all);
};

beforeEach(() => { h.open.length = 0; h.hold = true; h.host = ws(1); __resetKbSuggestCachesForTests(); });
afterEach(() => { vi.useRealTimers(); });

describe('how many help searches run at one time', () => {
  it('one workspace never holds more than its share, whatever number is asked', async () => {
    const all = Array.from({ length: 10 }, () => search(ws(1)));
    await until(() => h.open.length > 0);
    await settle();
    expect(h.open).toHaveLength(KB_SEARCHES_PER_WORKSPACE);

    // Another workspace is answered meanwhile.
    const other = search(ws(2));
    await until(() => openOf(ws(2)) === 1);
    h.open.find((s) => s.workspaceId === ws(2))!.end();
    expect((await other).body.results.map((r: { slug: string }) => r.slug)).toEqual(['found']);

    // The ones that waited run one after the other, and all are answered.
    h.open[0].end();
    await until(() => h.open.length === KB_SEARCHES_PER_WORKSPACE);
    await drain(all);
    for (const res of await Promise.all(all)) {
      expect(res.status).toBe(200);
      expect(res.body.results).toHaveLength(1);
    }
  });

  it('all workspaces together stay under one number, below the pool of connections', async () => {
    const all = [1, 2, 3, 4, 5].flatMap((n) => [search(ws(n)), search(ws(n))]);
    await until(() => h.open.length > 0);
    await settle();
    expect(h.open).toHaveLength(KB_SEARCHES_AT_ONCE);
    expect(KB_SEARCHES_AT_ONCE).toBeLessThan(10);
    await drain(all);
    expect((await Promise.all(all)).map((r) => r.status)).toEqual(all.map(() => 200));
  });

  it('the help center\'s page and the instant answers take their turn with the widget\'s search', async () => {
    const all: Array<Promise<unknown>> = [
      page(), page(), search(ws(1)),
      suggestKbArticles(config as never, ws(1), ['order'], 2, 'en'),
    ];
    await until(() => h.open.length > 0);
    await settle();
    expect(h.open).toHaveLength(KB_SEARCHES_PER_WORKSPACE);
    await drain(all);
  });

  it('a search whose turn does not come in time is told to try again, not that nothing was found', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const first = Array.from({ length: KB_SEARCHES_PER_WORKSPACE }, () => search(ws(1)));
    await until(() => h.open.length === KB_SEARCHES_PER_WORKSPACE);
    const late = search(ws(1));
    const latePages = (['en', 'fa', 'tr'] as const).map((l) => page('10.0.0.2', l));
    let answered = 0;
    for (const p of [late, ...latePages]) void p.then(() => { answered++; });
    await until(() => {
      vi.advanceTimersByTime(KB_SEARCH_WAIT_MS);
      return answered === 4;
    });
    const res = await late;
    expect(res.status).toBe(503);
    expect(res.headers['retry-after']).toBeDefined();
    expect(res.body.results).toBeUndefined();
    const texts = ['Search is busy right now', 'جست‌وجو الان شلوغ است', 'Arama şu anda yoğun'];
    for (const [i, p] of latePages.entries()) {
      const r = await p;
      expect(r.status).toBe(503);
      expect(r.text).toContain(texts[i]);
    }
    expect(h.open).toHaveLength(KB_SEARCHES_PER_WORKSPACE);
    // The slots come back: nothing is left behind by the one that gave up.
    await drain(first);
    expect((await search(ws(1))).status).toBe(200);
  });
});

describe('the help center\'s search page', () => {
  it('is under the widget search\'s limit per address; the other help pages are not', async () => {
    h.hold = false;
    const address = '10.1.0.1';
    const statuses: number[] = [];
    for (let i = 0; i < 121; i++) statuses.push((await page(address)).status);
    expect(statuses.slice(0, 120).every((s) => s === 200)).toBe(true);
    expect(statuses[120]).toBe(429);
    expect((await page('10.2.0.1')).status).toBe(200);
    expect((await request(app).get('/help/en').set('X-Forwarded-For', address)).status).toBe(200);
  });

  /** The page of a search refused for a limit: the sentence of a busy search, in the page's language, and no search engine keeps it. */
  const refusedPage = (r: Awaited<ReturnType<typeof page>>, locale: 'en' | 'fa' | 'tr') => {
    const said = { en: 'Search is busy right now', fa: 'جست‌وجو الان شلوغ است', tr: 'Arama şu anda yoğun' };
    expect(r.status).toBe(429);
    expect(r.headers['content-type']).toContain('text/html');
    expect(Number(r.headers['retry-after'])).toBeGreaterThan(0);
    expect(r.text).toContain(`<html lang="${locale}" dir="${locale === 'fa' ? 'rtl' : 'ltr'}">`);
    expect(r.text).toContain(said[locale]);
    // What was asked is still in the box, for another try.
    expect(r.text).toContain('value="order"');
    expect(r.text).toContain('<meta name="robots" content="noindex" />');
  };

  it('over the limit of an address: a page, not the API\'s JSON, which the widget keeps', async () => {
    h.hold = false;
    const address = '10.3.0.1';
    for (let i = 0; i < 120; i++) await page(address);
    for (const locale of ['en', 'fa', 'tr'] as const) refusedPage(await page(address, locale), locale);

    const api = express();
    api.set('trust proxy', true);
    api.use(publicKbRateLimiter, publicKbGlobalCeiling, (_req, res) => { res.json({}); });
    const refused = await request(api).get('/').set('X-Forwarded-For', address);
    expect(refused.status).toBe(429);
    expect(refused.body).toMatchObject({ code: 'PREAUTH_RATE_LIMITED', retry_after: expect.any(Number) });
  });

  it('a long search is cut between two characters, never through one', async () => {
    h.hold = false;
    const r = await request(app).get('/help/en/search').set('X-Forwarded-For', '10.5.0.1').query({ q: `${'a'.repeat(199)}😀` });
    expect(r.status).toBe(200);
    expect(r.text).toContain(`value="${'a'.repeat(199)}"`);
  });

  it('over the ceiling everybody shares: the same page', async () => {
    h.hold = false;
    // The rest of this minute's requests, counted without a server.
    for (let i = 0; i < 2400; i++) {
      publicKbGlobalCeiling({ method: 'GET' } as never, { setHeader() {}, locals: {}, status: () => ({ json() {} }) } as never, () => {});
    }
    refusedPage(await page('10.4.0.1', 'fa'), 'fa');
  });
});

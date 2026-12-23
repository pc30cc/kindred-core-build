// @vitest-environment node
/**
 * The pass that finishes a crawl's link graph, on a real database built by
 * the whole chain (399 included), at a size where the order of an unordered
 * read changes while its rows are updated:
 *
 *   · every internal link of the crawl gets its verdict exactly once: its
 *     target is resolved, a link to an error page is broken, every other one
 *     is not;
 *   · every crawled URL gets the number of links other pages have to it, zero
 *     included, and its clicks from the start page, on its own row of this
 *     crawl (`seo_crawl_url_membership`), whether or not its content changed
 *     since the crawl before;
 *   · what a crawl measured itself (these two, how a page was found, its
 *     response time) is read back from that row, never from the stored
 *     content of an older crawl.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
type Repository = typeof import('../../../server/services/seo/canonicalRepository.js');

const PAGES = 60;

suite('the link graph of a crawl (399)', () => {
  let chain: FullChainDatabase;
  let repo: Repository;
  let config: Parameters<Repository['finalizeCanonicalLinkGraph']>[0];
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ws = randomUUID();
  const site = randomUUID();

  const crawl = async () => {
    const id = randomUUID();
    const job = randomUUID();
    await q(`INSERT INTO public.background_jobs (id, workspace_id, job_type, subject_type, subject_id) VALUES ($1, $2, 'seo_crawl', 'seo_site', $3)`, [job, ws, site]);
    await q(`INSERT INTO public.seo_crawls (id, job_id, workspace_id, website_id, canonical_url, user_agent, limits)
             VALUES ($1, $2, $3, $4, 'https://links.test', 'test', '{}')`, [id, job, ws, site]);
    return id;
  };
  const url = (n: number) => `https://links.test/p${n}`;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `seo_links_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_domains (id, workspace_id, domain) VALUES ($1, $2, 'links.test')`, [site, ws]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig();
    repo = await import('../../../server/services/seo/canonicalRepository.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('gives every link of a large site its verdict once, and every page its link count', async () => {
    // A menu of every page on every page; the last one answers 404.
    const crawlId = await crawl();
    await q(
      `INSERT INTO public.seo_urls (workspace_id, site_id, normalized_url, url_hash)
       SELECT $1, $2, 'https://links.test/p' || g, md5('https://links.test/p' || g) FROM generate_series(0, $3::int - 1) g`, [ws, site, PAGES]);
    await q(
      `INSERT INTO public.seo_crawl_url_membership (crawl_id, url_id, workspace_id, site_id, state, status_code)
       SELECT $1, id, workspace_id, site_id, 'new', CASE WHEN normalized_url = $2 THEN 404 ELSE 200 END
         FROM public.seo_urls WHERE site_id = $3`, [crawlId, url(PAGES - 1), site]);
    await q(
      `INSERT INTO public.seo_link_edges (workspace_id, site_id, source_url_id, target_key, target_url, target_normalized_url, last_seen_crawl_id)
       SELECT s.workspace_id, s.site_id, s.id, 'i|' || t.normalized_url, t.normalized_url, t.normalized_url, $1
         FROM public.seo_urls s CROSS JOIN public.seo_urls t WHERE s.site_id = $2 AND t.site_id = $2`, [crawlId, site]);
    // With statistics the planner reads the table in its physical order.
    await q('ANALYZE public.seo_link_edges');

    const result = await repo.finalizeCanonicalLinkGraph(config, { crawlId, workspaceId: ws, siteId: site, startUrl: url(0) });
    expect(result).toEqual({ resolved: PAGES * PAGES, broken: PAGES });

    const [edges] = await q(
      `SELECT count(*)::int AS total,
              count(*) FILTER (WHERE target_url_id IS NULL)::int AS unresolved,
              count(*) FILTER (WHERE is_broken)::int AS broken,
              count(*) FILTER (WHERE is_broken AND target_normalized_url <> $1)::int AS wrongly_broken
         FROM public.seo_link_edges WHERE last_seen_crawl_id = $2`, [url(PAGES - 1), crawlId]);
    expect(edges).toEqual({ total: PAGES * PAGES, unresolved: 0, broken: PAGES, wrongly_broken: 0 });

    // A page's own link to itself is not a way to reach it.
    const measures = await q(
      `SELECT incoming_internal_links_count AS links, depth, count(*)::int AS pages
         FROM public.seo_crawl_url_membership WHERE crawl_id = $1 GROUP BY 1, 2 ORDER BY 2`, [crawlId]);
    expect(measures).toEqual([{ links: PAGES - 1, depth: 0, pages: 1 }, { links: PAGES - 1, depth: 1, pages: PAGES - 1 }]);
  }, 60_000);

  it('reads back what each crawl measured itself, for an unchanged page too', async () => {
    const page = (over: Row): Row => ({
      http_status: 200, title: 'A page', is_indexable: true, discovered_via: 'link', depth: 1, response_time_ms: 40, ...over,
    });
    const persist = (crawlId: string, path: string, over: Row, links: string[] = []) => repo.persistPage({
      config, crawlId, workspaceId: ws, siteId: site, normalizedUrl: `https://links.test${path}`, finalUrl: null,
      page: { url: `https://links.test${path}`, ...page(over) },
      links: links.map((to) => ({ targetUrl: `https://links.test${to}`, targetNormalizedUrl: `https://links.test${to}`, isExternal: false, anchorText: null, rel: null })),
    });
    const read = async (crawlId: string) => Object.fromEntries((await repo.getCrawlPages(config, crawlId)).map((p) => [
      new URL(p.normalizedUrl).pathname,
      { depth: p.page.depth, via: p.page.discovered_via, ms: p.page.response_time_ms, incoming: p.page.incoming_internal_links_count, change: p.changeType },
    ]));
    const finish = (crawlId: string) => repo.finalizeCanonicalLinkGraph(config, { crawlId, workspaceId: ws, siteId: site, startUrl: 'https://links.test' });

    const first = await crawl();
    await persist(first, '/', { discovered_via: 'start', depth: 0, title: 'Home' }, ['/a', '/moved']);
    await persist(first, '/a', { depth: 1, response_time_ms: 3300 }, ['/']);
    await persist(first, '/moved', { depth: 1, final_url: 'https://links.test/new' });
    await persist(first, '/new', { discovered_via: 'sitemap', depth: null, title: 'New' });
    await persist(first, '/lonely', { discovered_via: 'sitemap', depth: null, title: 'Lonely' }, ['/lonely']);
    await finish(first);
    expect(await read(first)).toEqual({
      '/': { depth: 0, via: 'start', ms: 40, incoming: 1, change: 'new' },
      '/a': { depth: 1, via: 'link', ms: 3300, incoming: 1, change: 'new' },
      '/moved': { depth: 1, via: 'link', ms: 40, incoming: 1, change: 'new' },
      // Reached through the address that redirects to it.
      '/new': { depth: 1, via: 'sitemap', ms: 40, incoming: 1, change: 'new' },
      '/lonely': { depth: null, via: 'sitemap', ms: 40, incoming: 0, change: 'new' },
    });

    // The same content the next time, linked and measured differently.
    const second = await crawl();
    await persist(second, '/', { discovered_via: 'start', depth: 0, title: 'Home' }, ['/a', '/moved']);
    await persist(second, '/a', { depth: 1, response_time_ms: 90 }, ['/', '/lonely']);
    await persist(second, '/lonely', { discovered_via: 'link', depth: 2, title: 'Lonely' }, ['/lonely']);
    await finish(second);
    expect(await read(second)).toEqual({
      '/': { depth: 0, via: 'start', ms: 40, incoming: 1, change: 'unchanged' },
      '/a': { depth: 1, via: 'link', ms: 90, incoming: 1, change: 'unchanged' },
      '/lonely': { depth: 2, via: 'link', ms: 40, incoming: 1, change: 'unchanged' },
    });
    // The first crawl still says what it measured.
    expect((await read(first))['/lonely']).toEqual({ depth: null, via: 'sitemap', ms: 40, incoming: 0, change: 'new' });
  }, 60_000);
});

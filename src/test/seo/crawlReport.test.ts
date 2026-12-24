/**
 * What a whole crawl says about a site: the real worker pipeline
 * (processCrawl) over a small fake site, with only the database, the plan
 * lookup and the network faked. Each case is a site whose right report is
 * known.
 *
 *   · a link is broken when its target answers with an error or cannot be
 *     reached, not when the site's robots.txt closes it to crawlers or when it
 *     leads to another public site;
 *   · a page no link leads to is an orphan, once the whole site was visited;
 *   · a page's depth is its clicks from the home page, unknown (null) when no
 *     link leads to it, and it is this crawl's, not an older one's;
 *   · PageSpeed measures the home page, then the most linked pages;
 *   · an address that gave no page (an error, a file, one closed to crawlers)
 *     is reported for that, never as served over HTTP, noindexed or untitled;
 *   · `/sitemap.xml` is a guess: missing, it is neither an error nor a sitemap;
 *   · a robots.txt rule that names a query closes the addresses it names;
 *   · a page is slow when it was in this crawl, also when its content is the
 *     same as before;
 *   · whatever a crawl downloads counts in its byte limit, and sitemaps leave
 *     half of it to the pages;
 *   · a crawl that is run again has each of its issues and sitemaps once;
 *   · its progress counts against the pages it found, not against a plan's
 *     number that the site never reaches, and never goes back;
 *   · the stored duration is the crawl's own.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';
import { SEO_RULES } from '../../../server/services/seo/rules/checks.js';

process.env.WORKER_ID = 'worker-1';

const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SITE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const ORIGIN = 'https://example.com';

type Row = Record<string, unknown>;
type Answer = Row;

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
/** The site: path → what it answers. */
let site: Record<string, Answer>;
let robots: { disallow: string[]; sitemaps: string[] };
let limits: Record<string, number>;
const fetched: string[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/middleware/featureGating.js', () => ({ getWorkspacePlanInfo: vi.fn(async () => null) }));
vi.mock('../../../server/services/seo/performanceLimits.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/seo/performanceLimits.js')>()),
  resolvePerformanceLimits: async () => ({ limits: { seo_performance_max_pages_per_audit: 2, seo_performance_audit_frequency_hours: 0 } }),
}));
vi.mock('../../../server/services/ai-agent/crawler/robots.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/crawler/robots.js')>()),
  getRobotsRules: async () => ({ allow: [], disallow: robots.disallow }),
}));
vi.mock('../../../server/services/seo/crawler/seoFetch.js', () => ({
  seoFetch: vi.fn(async (url: string) => {
    fetched.push(url);
    const base = { finalUrl: url, redirectChain: [], responseTimeMs: 5, headers: {} };
    const path = url.startsWith(ORIGIN) ? url.slice(ORIGIN.length) : url;
    if (path === '/robots.txt') {
      return { ...base, ok: true, status: 200, html: ['User-agent: *', ...robots.sitemaps.map((s) => `Sitemap: ${s}`)].join('\n') };
    }
    return { ...base, ...(site[path] ?? { ok: false, status: 404, error: 'http_404' }) };
  }),
}));

const { createCrawl, getCrawl, listCrawlPages, listCrawlIssues, listCrawlLinks, getIssueAffectedUrls } = await import('../../../server/services/seo/crawlService.js');
const { createPerformanceAudit } = await import('../../../server/services/seo/performanceAuditService.js');
const { claimNextJob } = await import('../../../server/services/jobs/queue.js');
const { processCrawl } = await import('../../../worker/seo-crawler/index.js');
const { seoFetch } = await import('../../../server/services/seo/crawler/seoFetch.js');
const { UNLIMITED_IS } = await import('../../../server/services/billing/servicePlanLimits.js');

const config = {} as unknown as Parameters<typeof createCrawl>[0];

/** A page with links to other paths (or whole addresses). */
const page = (...links: string[]): Answer => ({
  ok: true, status: 200, contentType: 'text/html',
  html: `<html><head><title>A page</title></head><body>${links.map((to) => `<a href="${to}">x</a>`).join(' ')}</body></html>`,
});
const sitemap = (...paths: string[]): Answer => ({
  ok: true, status: 200, html: `<urlset>${paths.map((p) => `<url><loc>${ORIGIN}${p}</loc></url>`).join('')}</urlset>`,
});
const redirect = (path: string, to: string): Answer => ({
  ok: false, error: 'redirect_blocked', finalUrl: to, redirectChain: [{ url: `${ORIGIN}${path}`, status: 302 }],
});

async function crawlTheSite() {
  for (const row of tables.seo_crawls) row.created_at = new Date(Date.parse(String(row.created_at)) - 25 * 3_600_000).toISOString();
  const { id } = await createCrawl(config, { workspaceId: WS, siteId: SITE, userId: USER });
  const job = await claimNextJob(config, { jobTypes: ['seo_crawl'], workerId: 'worker-1', lockTtlSeconds: 120 });
  const row = tables.seo_crawls.find((c) => c.id === id)!;
  Object.assign(row.limits, limits);
  // The worker loads the row; what it writes later does not change its copy.
  await processCrawl(config, job!.id, { ...row });
  const crawl = await getCrawl(config, WS, id);
  expect(crawl?.status).toBe('completed');

  const { pages } = await listCrawlPages(config, WS, id, { limit: 200 });
  const { issues, checks_total } = await listCrawlIssues(config, WS, id, { limit: 200 });
  // One check per kind of issue: "Passed checks" is this less the kinds found.
  expect(checks_total).toBe(SEO_RULES.length);
  expect(new Set(issues.map((i) => i.issue_type)).size).toBe(issues.length);
  const { links: brokenLinks } = await listCrawlLinks(config, WS, id, { brokenOnly: true, limit: 200 });
  const path = (url: unknown) => String(url).replace(ORIGIN, '');
  return {
    id,
    depths: (pages as Row[]).map((p) => [path(p.url), p.depth]),
    pages: Object.fromEntries((pages as Row[]).map((p) => [path(p.url), p])),
    broken: brokenLinks.map((l) => path(l.target_url)).sort(),
    sitemaps: tables.seo_sitemaps.filter((s) => s.crawl_id === id).map((s) => [path(s.url), s.status]),
    sitemapSummary: crawl!.sitemap_summary as { sitemapCount: number; validSitemapCount: number; invalidSitemapCount: number },
    summary: tables.seo_crawl_summaries.find((s) => s.crawl_id === id)!,
    affected: async (type: string) => {
      const issue = (issues as Row[]).find((i) => i.issue_type === type);
      if (!issue) return null;
      return (await getIssueAffectedUrls(config, WS, id, String(issue.id), { limit: 200 })).urls.map((u: Row) => path(u.url)).sort();
    },
  };
}

beforeEach(() => {
  tables = {
    workspace_domains: [{ id: SITE, workspace_id: WS, domain: 'example.com', verified: false, is_primary: true, created_at: new Date().toISOString() }],
    seo_crawls: [], seo_sitemaps: [], seo_crawl_summaries: [],
  };
  fakeSb = makeFakeSupabase(tables);
  site = {};
  robots = { disallow: [], sitemaps: [] };
  limits = { seo_crawl_delay_ms: 0 };
  fetched.length = 0;
});

describe('broken internal links', () => {
  it('are links to an error or to nothing, not to a closed page or to another site', async () => {
    robots.disallow = ['/cart'];
    site = {
      '/': page('/cart', '/login', '/dead', '/unreachable', '/inside', '/pdf', '/fine'),
      '/login': redirect('/login', 'https://app.example.com/login?client_id=1&scope=a&state=b&nonce=c&d=1&e=2&f=3&g=4&h=5'),
      '/unreachable': { ok: false, error: 'timeout' },
      '/inside': redirect('/inside', 'http://10.0.0.5/admin'),
      '/pdf': { ok: false, status: 200, error: 'unsupported_content_type' },
      '/fine': page('/'),
    };
    const report = await crawlTheSite();
    expect(report.broken).toEqual(['/dead', '/inside', '/unreachable']);
    expect(await report.affected('broken_internal_links')).toEqual(['/']);
    expect(report.pages['/login'].fetch_error).toBe('redirect_external');

    // Without the three, no page of the site carries a broken link.
    site['/'] = page('/cart', '/login', '/pdf', '/fine');
    const clean = await crawlTheSite();
    expect(clean.broken).toEqual([]);
    expect(await clean.affected('broken_internal_links')).toBeNull();
  });

  it('are what this crawl saw: a verdict of an earlier crawl does not stay on a link not visited again', async () => {
    site = { '/': page('/a', '/b'), '/a': page('/') };
    expect((await crawlTheSite()).broken).toEqual(['/b']);
    limits.seo_max_pages_per_crawl = 2;
    expect((await crawlTheSite()).broken).toEqual([]);
  });
});

describe('an address that gave no page', () => {
  it('is reported for what it is, and for nothing a page would have said', async () => {
    robots.disallow = ['/cart'];
    const file = { ok: false, status: 200, error: 'unsupported_content_type', contentType: 'application/pdf' };
    site = {
      '/': page('/gone', '/cart', '/slow', '/list.pdf', '/private.pdf'),
      '/slow': { ok: false, error: 'timeout' },
      '/list.pdf': file,
      '/private.pdf': { ...file, headers: { 'x-robots-tag': 'noindex' } },
      '/sitemap.xml': sitemap('/', '/gone', '/list.pdf', '/private.pdf'),
    };
    const report = await crawlTheSite();
    expect(await report.affected('http_4xx')).toEqual(['/gone']);
    expect(await report.affected('robots_blocked')).toEqual(['/cart']);
    expect(await report.affected('not_https')).toBeNull();
    // A file says it by its header.
    expect(await report.affected('noindex_pages')).toEqual(['/private.pdf']);
    expect(await report.affected('sitemap_non_indexable_urls')).toEqual(['/gone', '/private.pdf']);
    // Only the home page is a page, so only it can lack what a page has.
    for (const type of ['missing_meta_description', 'missing_canonical', 'missing_h1', 'missing_lang', 'missing_open_graph', 'missing_twitter_card', 'low_content']) {
      expect([type, await report.affected(type)]).toEqual([type, ['/']]);
    }
    expect(await report.affected('missing_title')).toBeNull();
    expect(Object.fromEntries(['/gone', '/slow', '/list.pdf', '/private.pdf'].map((p) => [p, report.pages[p].is_indexable])))
      .toEqual({ '/gone': false, '/slow': false, '/list.pdf': true, '/private.pdf': false });
  });

  it('is served over HTTP only when it answered there', async () => {
    robots.disallow = ['/closed'];
    const http = ORIGIN.replace('https:', 'http:');
    site = {
      '/': page(`${http}/old`, `${http}/closed`, '/moved'),
      [`${http}/old`]: page(),
      '/moved': redirect('/moved', 'http://other.example/'),
    };
    expect(await (await crawlTheSite()).affected('not_https')).toEqual([`${http}/old`]);
  });
});

describe('orphan pages', () => {
  it('are the pages no other page links to, in every crawl of the site', async () => {
    site = {
      '/': page('/a', '/old'),
      '/a': page('/'),
      // An address that redirects to a page leads to it.
      '/old': { ...page(), finalUrl: `${ORIGIN}/new`, redirectChain: [{ url: `${ORIGIN}/old`, status: 301 }] },
      '/new': page(),
      '/lonely': page('/lonely', '/lonely#top'),
      '/sitemap.xml': sitemap('/', '/a', '/new', '/lonely'),
    };
    expect(await (await crawlTheSite()).affected('orphan_pages')).toEqual(['/lonely']);
    // The same site again: no page changed, and the report is the same.
    const again = await crawlTheSite();
    expect(await again.affected('orphan_pages')).toEqual(['/lonely']);
    expect(again.pages['/a'].incoming_internal_links_count).toBe(1);
    expect(again.pages['/lonely'].incoming_internal_links_count).toBe(0);

    // A page starts to link to it.
    site['/a'] = page('/', '/lonely');
    expect(await (await crawlTheSite()).affected('orphan_pages')).toBeNull();
  });

  it('are not claimed by a crawl that stopped before the whole site was visited', async () => {
    site = {
      '/': page('/a'), '/a': page('/lonely'), '/lonely': page(),
      '/sitemap.xml': sitemap('/lonely'),
    };
    limits.seo_max_pages_per_crawl = 2;
    expect(await (await crawlTheSite()).affected('orphan_pages')).toBeNull();
  });
});

describe('the PageSpeed run of a crawl', () => {
  it('measures pages, not files', async () => {
    site = {
      '/': page('/a', '/list.pdf'), '/a': page('/list.pdf'),
      '/list.pdf': { ok: false, status: 200, error: 'unsupported_content_type', contentType: 'application/pdf' },
    };
    const { id } = await crawlTheSite();
    const run = await createPerformanceAudit(config, { workspaceId: WS, crawlId: id, userId: USER });
    expect(tables.seo_performance_results.filter((r) => r.audit_id === run.id).map((r) => String(r.url).replace(ORIGIN, ''))).toEqual(['/', '/a']);
  });

  it('takes the home page and the pages with the most links to them', async () => {
    const plain = ['/p1', '/p2', '/p3'];
    site = {
      '/': page(...plain, '/hub'), '/hub': page('/'), '/quiet': page('/hub'),
      ...Object.fromEntries(plain.map((p) => [p, page('/hub', '/')])),
      '/sitemap.xml': sitemap('/quiet', ...plain, '/hub'),
    };
    const { id } = await crawlTheSite();
    const run = await createPerformanceAudit(config, { workspaceId: WS, crawlId: id, userId: USER });
    expect(tables.seo_performance_results.filter((r) => r.audit_id === run.id).map((r) => String(r.url).replace(ORIGIN, ''))).toEqual(['/', '/hub']);
  });
});

describe('depth', () => {
  it('is the clicks from the home page, for a page of the sitemap too, and unknown without a link', async () => {
    site = {
      '/': page('/a'), '/a': page('/b', '/'), '/b': page('/c'), '/c': page(), '/lonely': page(),
      '/sitemap.xml': sitemap('/lonely', '/c', '/b', '/a', '/'),
    };
    // Nearest first; the page no link leads to comes last.
    const expected = [['/', 0], ['/a', 1], ['/b', 2], ['/c', 3], ['/lonely', null]];
    expect((await crawlTheSite()).depths).toEqual(expected);

    // A shorter way to an unchanged page counts in the next crawl.
    site['/'] = page('/a', '/c');
    expect(Object.fromEntries((await crawlTheSite()).depths)).toEqual({ '/': 0, '/a': 1, '/c': 1, '/b': 2, '/lonely': null });
  });

  it('limits how far links are followed from the home page, also through pages of the sitemap', async () => {
    site = {
      '/': page('/a'), '/a': page('/b'), '/b': page('/c'), '/c': page(),
      '/sitemap.xml': sitemap('/', '/a', '/b'),
    };
    limits.seo_max_depth = 2;
    limits.seo_crawl_concurrency = 1;
    // /b is two clicks away: its links are beyond the limit.
    expect((await crawlTheSite()).depths).toEqual([['/', 0], ['/a', 1], ['/b', 2]]);
    limits.seo_max_depth = 3;
    expect((await crawlTheSite()).depths).toEqual([['/', 0], ['/a', 1], ['/b', 2], ['/c', 3]]);
  });
});

describe('sitemaps', () => {
  it('a declared sitemap that works leaves /sitemap.xml alone', async () => {
    robots.sitemaps = [`${ORIGIN}/sitemap_index.xml`];
    site = { '/': page('/a'), '/a': page('/'), '/sitemap_index.xml': sitemap('/', '/a') };
    const report = await crawlTheSite();
    expect(report.sitemaps).toEqual([['/sitemap_index.xml', 'valid']]);
    expect(report.sitemapSummary).toMatchObject({ sitemapCount: 1, validSitemapCount: 1, invalidSitemapCount: 0 });
    expect(await report.affected('sitemap_errors')).toBeNull();
    expect(fetched).not.toContain(`${ORIGIN}/sitemap.xml`);
  });

  it('a site without a sitemap has none, and no sitemap error', async () => {
    site = { '/': page(), '/sitemap.xml': { ok: false, status: 404, error: 'http_404' } };
    const missing = await crawlTheSite();
    expect(missing.sitemaps).toEqual([]);
    expect(missing.sitemapSummary).toMatchObject({ sitemapCount: 0, validSitemapCount: 0, invalidSitemapCount: 0 });
    expect(await missing.affected('sitemap_errors')).toBeNull();

    // A site that answers every address with its app page.
    site['/sitemap.xml'] = page();
    const app = await crawlTheSite();
    expect(app.sitemaps).toEqual([]);
    expect(await app.affected('sitemap_errors')).toBeNull();
  });

  it('a declared sitemap that fails is reported, and /sitemap.xml is tried', async () => {
    robots.sitemaps = [`${ORIGIN}/gone.xml`];
    site = { '/': page('/a'), '/a': page('/'), '/sitemap.xml': sitemap('/', '/a') };
    const report = await crawlTheSite();
    expect(report.sitemaps).toEqual([['/gone.xml', 'unreachable'], ['/sitemap.xml', 'valid']]);
    expect(await report.affected('sitemap_errors')).toEqual(['/gone.xml']);
  });
});

describe('robots.txt', () => {
  it('a rule may name the query: the addresses it closes are not visited', async () => {
    robots.disallow = ['/?s=', '/search?'];
    site = { '/': page('/?s=shoes', '/?lang=fa', '/search', '/search?q=shoes'), '/?lang=fa': page(), '/search': page(), '/?s=shoes': page(), '/search?q=shoes': page() };
    const report = await crawlTheSite();
    expect(await report.affected('robots_blocked')).toEqual(['/?s=shoes', '/search?q=shoes']);
    expect(fetched.filter((url) => url.includes('shoes'))).toEqual([]);
    expect(report.pages['/?lang=fa'].http_status).toBe(200);
    expect(report.pages['/search'].http_status).toBe(200);
  });
});

describe('how fast a page answers', () => {
  it('is what this crawl measured, also when the page itself did not change', async () => {
    const answering = (ms: number) => ({ ...page(), responseTimeMs: ms });
    site = { '/': page('/a', '/b'), '/a': answering(3310), '/b': answering(40) };
    const first = await crawlTheSite();
    expect(await first.affected('slow_response')).toEqual(['/a']);

    Object.assign(site, { '/a': answering(40), '/b': answering(3310) });
    const second = await crawlTheSite();
    expect(await second.affected('slow_response')).toEqual(['/b']);
    expect([second.pages['/a'].response_time_ms, second.pages['/b'].response_time_ms]).toEqual([40, 3310]);
    // The older report keeps what it measured.
    expect(tables.seo_crawl_url_membership.filter((m) => m.crawl_id === first.id).map((m) => m.response_time_ms).sort()).toEqual([3310, 40, 5]);
  });
});

describe('the byte limit of a crawl', () => {
  it('counts sitemaps and pages given up as too large, and keeps half for the pages', async () => {
    robots.sitemaps = [`${ORIGIN}/map.xml`];
    site = {
      '/map.xml': { ...sitemap('/', '/a', '/b'), contentLength: 450 },
      '/': { ...page('/a', '/b'), contentLength: 100 },
      '/a': { ok: false, status: 200, error: 'page_too_large', contentLength: 500 },
      '/b': page(),
    };
    Object.assign(limits, { seo_max_total_bytes: 1000, seo_crawl_concurrency: 1 });
    expect(Object.keys((await crawlTheSite()).pages)).toEqual(['/', '/a']);
    expect(vi.mocked(seoFetch).mock.calls.find(([url]) => url.endsWith('/map.xml'))![1]).toMatchObject({ maxBytes: 500 });

    limits.seo_max_total_bytes = 1100;
    expect(Object.keys((await crawlTheSite()).pages)).toEqual(['/', '/a', '/b']);
  });
});

describe('a crawl that is run again', () => {
  it('replaces what the first attempt wrote', async () => {
    robots.sitemaps = [`${ORIGIN}/map.xml`];
    site = { '/': page('/dead'), '/map.xml': sitemap('/') };
    const { id, sitemaps } = await crawlTheSite();
    const issues = () => tables.seo_issues.filter((i) => i.crawl_id === id).map((i) => i.issue_type).sort();
    const once = issues();
    expect(once).toContain('broken_internal_links');

    // The worker died after its last write: the job is claimed again.
    const crawl = tables.seo_crawls.find((c) => c.id === id)!;
    const job = tables.background_jobs.find((j) => j.id === crawl.job_id)!;
    Object.assign(job, { status: 'processing', lock_expires_at: new Date(0).toISOString() });
    await claimNextJob(config, { jobTypes: ['seo_crawl'], workerId: 'worker-1', lockTtlSeconds: 120 });
    await processCrawl(config, job.id, { ...crawl } as Parameters<typeof processCrawl>[2]);
    expect(crawl.status).toBe('completed');
    expect(issues()).toEqual(once);
    expect(tables.seo_sitemaps.filter((s) => s.crawl_id === id)).toHaveLength(sitemaps.length);
  });
});

describe('crawl summary', () => {
  it('stores how long this crawl took', async () => {
    site = { '/': page() };
    const { summary } = await crawlTheSite();
    expect(summary.duration_ms).toEqual(expect.any(Number));
    expect(summary.duration_ms).toBeLessThan(60_000);
  });
});

describe('the progress of a crawl', () => {
  /** What the job said each time one of these pages was asked for. */
  const progressAt = (pages: Record<string, Answer>): number[] => {
    const seen: number[] = [];
    for (const [path, answer] of Object.entries(pages)) {
      Object.defineProperty(site, path, { get: () => { seen.push(Number(tables.background_jobs[0].progress)); return answer; } });
    }
    return seen;
  };

  it.each([
    ['an unlimited plan', UNLIMITED_IS.seo_max_pages_per_crawl, [18, 36, 54, 72]],
    ['a plan smaller than the site', 3, [30, 60]],
  ])('moves with the pages it found, on %s', async (_plan, max, expected) => {
    limits = { seo_crawl_delay_ms: 0, seo_crawl_concurrency: 1, seo_max_pages_per_crawl: max };
    site = { '/': page('/a', '/b', '/c', '/d') };
    const seen = progressAt({ '/a': page('/'), '/b': page('/'), '/c': page('/'), '/d': page('/') });
    await crawlTheSite();
    expect(seen).toEqual(expected);
  });

  it('does not go back when a page leads to many more', async () => {
    limits = { seo_crawl_delay_ms: 0, seo_crawl_concurrency: 1, seo_max_pages_per_crawl: 10_000 };
    site = { '/': page('/a') };
    const seen = progressAt({ '/a': page('/b', '/c', '/d', '/e'), '/b': page('/'), '/c': page('/'), '/d': page('/'), '/e': page('/') });
    await crawlTheSite();
    expect(seen).toEqual([45, 45, 45, 60, 75]);
  });
});

/**
 * What a crawl says about a site by how its addresses answer. The worker's
 * pipeline and its transports (redirects, scope, robots.txt) are the real
 * ones; only the database, the DNS and the sockets are faked.
 *
 *   · an address that only redirects is kept as a redirect: the page it leads
 *     to is audited once, under its own address, and never as a second page
 *     with the same title;
 *   · a site that lives on www is one site: its robots.txt counts there, and
 *     it is read there when the bare domain does not answer;
 *   · a site no page of which can be read has no audit and no score: the crawl
 *     failed, for the reason the site gave;
 *   · a call to the database that fails is never taken for "there is none":
 *     the crawl is run again and says what it would have said;
 *   · a crawl that a limit cut short says so, and a page it did not reach is
 *     not a page that was removed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase, type FakeTables } from './testUtils/fakeSupabase.js';

process.env.WORKER_ID = 'worker-1';
// A whole crawl per case: leaves time for a busy machine.
vi.setConfig({ testTimeout: 30_000 });

const WS = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SITE = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const USER = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

type Row = Record<string, unknown>;
interface Answer { status?: number; location?: string; body?: string; type?: string; headers?: Record<string, string>; error?: string }

let tables: FakeTables;
let fakeSb: ReturnType<typeof makeFakeSupabase>;
/** The network: address → its answer. Anything else on a known host is a 404. */
let network: Record<string, Answer>;
let limits: Record<string, number>;
/** The database calls that fail, while the worker runs. */
let refuse: (table: string, call: string, payload?: Row | Row[]) => boolean;
const asked: string[] = [];

/** Hosts the network knows have a public address, others have no DNS record. */
const lookupImpl = async (host: string) => {
  if (!Object.keys(network).some((url) => new URL(url).hostname === host)) throw new Error('ENOTFOUND');
  return [{ address: '93.184.216.34', family: 4 }];
};
const fetchImpl = (async (input: string) => {
  const url = String(input);
  asked.push(url);
  const host = new URL(url).origin;
  const answer = network[url] ?? network[`${host}/*`] ?? { status: 404, body: '' };
  if (answer.error) throw new Error(answer.error);
  return new Response(answer.location ? null : answer.body ?? '', {
    status: answer.status ?? (answer.location ? 301 : 200),
    headers: { 'content-type': answer.type ?? 'text/html', ...(answer.location ? { location: answer.location } : {}), ...answer.headers },
  });
}) as unknown as typeof fetch;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));
vi.mock('../../../server/middleware/featureGating.js', () => ({ getWorkspacePlanInfo: vi.fn(async () => null) }));
vi.mock('../../../server/services/seo/performanceLimits.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/seo/performanceLimits.js')>()),
  resolvePerformanceLimits: async () => ({ limits: { seo_performance_max_pages_per_audit: 1, seo_performance_audit_frequency_hours: 0 } }),
}));
vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/ai-agent/crawler/safeCrawlFetch.js')>();
  return { ...real, safeCrawlFetch: (url: string, opts: Parameters<typeof real.safeCrawlFetch>[1]) => real.safeCrawlFetch(url, { ...opts, lookupImpl, fetchImpl }) };
});
vi.mock('../../../server/services/seo/crawler/seoFetch.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/seo/crawler/seoFetch.js')>();
  return { ...real, seoFetch: (url: string, opts: Parameters<typeof real.seoFetch>[1]) => real.seoFetch(url, { ...opts, lookupImpl, fetchImpl }) };
});

const { createCrawl, listCrawlPages, listCrawlIssues, listCrawlLinks, getIssueAffectedUrls } = await import('../../../server/services/seo/crawlService.js');
const { createPerformanceAudit } = await import('../../../server/services/seo/performanceAuditService.js');
const { tick } = await import('../../../worker/seo-crawler/index.js');

const config = {} as unknown as Parameters<typeof createCrawl>[0];

const page = (title: string, ...links: string[]): Answer => ({
  body: `<html><head><title>${title}</title><meta name="description" content="About ${title}"></head>`
    + `<body><h1>${title}</h1>${links.map((to) => `<a href="${to}">x</a>`).join(' ')}</body></html>`,
});
const text = (body: string): Answer => ({ body, type: 'text/plain' });
const sitemap = (...urls: string[]): Answer => ({ type: 'application/xml', body: `<urlset>${urls.map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>` });

/** Each case has a domain of its own: robots.txt rules are kept for a while. */
let domainCount = 0;
let domain: string;

/** One audit of the site, through the worker's own poll until its job is over. */
async function audit(refused: typeof refuse = () => false) {
  for (const row of tables.seo_crawls) row.created_at = new Date(Date.parse(String(row.created_at)) - 25 * 3_600_000).toISOString();
  const { id } = await createCrawl(config, { workspaceId: WS, siteId: SITE, userId: USER });
  const crawl = tables.seo_crawls.find((c) => c.id === id)!;
  Object.assign(crawl.limits, limits);
  refuse = refused;
  while (await tick(config)) { /* until nothing is queued */ }
  refuse = () => false;
  const { pages } = await listCrawlPages(config, WS, id, { limit: 200 });
  const { issues } = await listCrawlIssues(config, WS, id, { limit: 200 });
  const { links } = await listCrawlLinks(config, WS, id, { limit: 200 });
  return {
    id, crawl, links,
    pages: Object.fromEntries((pages as Row[]).map((p) => [String(p.url), p])),
    affected: async (type: string) => {
      const issue = (issues as Row[]).find((i) => i.issue_type === type);
      return issue ? (await getIssueAffectedUrls(config, WS, id, String(issue.id), { limit: 200 })).urls.map((u: Row) => String(u.url)).sort() : null;
    },
  };
}

beforeEach(() => {
  domain = `site${++domainCount}.example`;
  tables = {
    workspace_domains: [{ id: SITE, workspace_id: WS, domain, verified: false, is_primary: true, created_at: new Date().toISOString() }],
    background_jobs: [], seo_crawls: [], seo_sitemaps: [], seo_crawl_summaries: [],
  };
  refuse = () => false;
  fakeSb = makeFakeSupabase(tables, (table, call, payload) => refuse(table, call, payload));
  network = {};
  limits = { seo_crawl_delay_ms: 0 };
  asked.length = 0;
  vi.spyOn(console, 'log').mockImplementation(() => {});
});

describe('a site as minifiers and sitemap plugins write one', () => {
  const at = (path: string) => `https://${domain}${path}`;

  it('is read whole: no link lost, none asked for under another address', async () => {
    network = {
      [at('/robots.txt')]: text(`Sitemap: ${at('/sitemap.xml')}`),
      [at('/sitemap.xml')]: sitemap(at('/q?a=1&amp;b=2'), `<![CDATA[${at('/only-here')}]]>`),
      [at('/')]: { body: '<html lang=en><title>Home</title><meta name=description content="All of it"><h1>Home</h1><!-- <meta name=robots content=noindex> --><a href=/blog/post>x</a><img src=http://cdn.example/a.png alt=Shoe>' },
      [at('/blog/post')]: { body: '<title>Post</title><base href=/><a href=about>x</a><a href="/q?b=3&amp;a=1">x</a>' },
      [at('/about')]: page('About'), [at('/only-here')]: page('Only here'),
      [at('/q?a=1&b=2')]: page('List'), [at('/q?b=3&a=1')]: page('Another list'),
    };
    const report = await audit();
    expect(Object.keys(report.pages).sort()).toEqual(['/', '/about', '/blog/post', '/only-here', '/q?a=1&b=2', '/q?b=3&a=1'].map(at));
    expect(report.crawl).toMatchObject({ pages_crawled: 6, pages_failed: 0 });
    expect(report.pages[at('/')]).toMatchObject({ lang: 'en', meta_description: 'All of it', is_indexable: true, images_missing_alt_count: 0, has_mixed_content: true });
    for (const issue of ['http_4xx', 'noindex_pages', 'sitemap_non_indexable_urls']) expect(await report.affected(issue)).toBeNull();
  });
});

describe('an address that redirects', () => {
  it('is a redirect in the report, and its page is audited once', async () => {
    const at = (path: string) => `https://${domain}${path}`;
    network = {
      [at('/')]: page('Home', '/a', '/old', '/older', `http://${domain}/b`),
      [at('/a')]: page('Page A', '/'),
      [at('/old')]: { location: '/a' },
      [at('/older')]: { status: 302, location: '/only-here/' },
      [at('/only-here/')]: page('Only here', '/deeper'),
      [at('/deeper')]: page('Deeper'),
      [`http://${domain}/b`]: { location: at('/b') },
      [at('/b')]: page('Page B'),
    };
    const report = await audit();
    for (const type of ['duplicate_title', 'duplicate_meta_description', 'duplicate_h1', 'not_https']) {
      expect([type, await report.affected(type)]).toEqual([type, null]);
    }
    // One address, one row: the page has the content, the redirect its status.
    expect(report.pages[at('/old')]).toMatchObject({ http_status: 301, final_url: at('/a'), redirect_chain: [{ url: at('/old'), status: 301 }] });
    expect(report.pages[at('/old')].title).toBeUndefined();
    expect([report.pages[at('/old')].is_indexable, report.pages[at('/a')].is_indexable]).toEqual([false, true]);
    expect(report.pages[at('/older')]).toMatchObject({ http_status: 302, final_url: at('/only-here/'), depth: 1 });
    expect(report.pages[at('/only-here')]).toMatchObject({ http_status: 200, title: 'Only here', redirect_chain: [], depth: 1 });
    expect(report.pages[at('/deeper')]).toMatchObject({ title: 'Deeper', depth: 2 });
    // What a page must have is not asked of a redirect.
    expect(await report.affected('missing_title')).toBeNull();
    expect(await report.affected('missing_canonical')).toEqual(['/', '/a', '/b', '/deeper', '/only-here'].map(at).sort());
    // Six addresses were read, five of them are pages: the plan counts pages.
    expect(report.crawl).toMatchObject({ status: 'completed', pages_crawled: 5, pages_failed: 0 });
    expect(asked.filter((url) => url === at('/only-here/'))).toHaveLength(1);
    // A link to a redirect works.
    expect(report.links.filter((l) => l.is_broken)).toEqual([]);
  });

  it('to an address that slash or tracking alone tells apart is the page itself', async () => {
    const at = (path: string) => `https://${domain}${path}`;
    network = { [at('/')]: page('Home', '/about'), [at('/about')]: { location: '/about/' }, [at('/about/')]: page('About', '/') };
    const { pages, crawl } = await audit();
    expect(Object.keys(pages).sort()).toEqual([at('/'), at('/about')]);
    expect(pages[at('/about')]).toMatchObject({ http_status: 200, title: 'About' });
    expect(crawl.pages_crawled).toBe(2);
  });

  it('that leads to an error is a broken link, as before', async () => {
    const at = (path: string) => `https://${domain}${path}`;
    network = { [at('/')]: page('Home', '/old'), [at('/old')]: { location: '/gone' } };
    const report = await audit();
    expect(await report.affected('http_4xx')).toEqual([at('/old')]);
    expect(await report.affected('broken_internal_links')).toEqual([at('/')]);
  });

  it('to a page robots.txt closes leaves that page unread', async () => {
    const at = (path: string) => `https://${domain}${path}`;
    network = {
      [at('/robots.txt')]: text('User-agent: *\nDisallow: /private\n'),
      [at('/')]: page('Home', '/old'), [at('/old')]: { location: '/private' }, [at('/private')]: page('Private', '/secret'),
    };
    const report = await audit();
    expect(await report.affected('robots_blocked')).toEqual([at('/private')]);
    expect(report.pages[at('/private')].title).toBeUndefined();
    expect(report.pages[at('/secret')]).toBeUndefined();
  });
});

describe('a site that lives on www', () => {
  it('has one home page, and its robots.txt and sitemap are read there', async () => {
    const www = (path: string) => `https://www.${domain}${path}`;
    network = {
      [`https://${domain}/*`]: { location: www('/') },
      [`https://${domain}/robots.txt`]: { location: www('/robots.txt') },
      [www('/robots.txt')]: text(`User-agent: *\nDisallow: /cart\nSitemap: ${www('/map.xml')}\n`),
      [www('/map.xml')]: sitemap(www('/'), www('/a')),
      [www('/')]: page('Home', '/a', '/cart'),
      [www('/a')]: page('Page A', '/'),
      [www('/cart')]: page('Cart'),
    };
    const report = await audit();
    expect(report.crawl.robots_summary).toMatchObject({ exists: true, disallowDirectiveCount: 1 });
    expect(report.crawl.sitemap_summary).toMatchObject({ sitemapCount: 1, validSitemapCount: 1 });
    expect(await report.affected('robots_blocked')).toEqual([www('/cart')]);
    expect(asked).not.toContain(www('/cart'));
    expect(await report.affected('duplicate_title')).toBeNull();
    expect(await report.affected('orphan_pages')).toBeNull();
    expect(report.pages[`https://${domain}/`]).toMatchObject({ http_status: 301, depth: 0 });
    expect(report.pages[www('/')]).toMatchObject({ title: 'Home', depth: 0 });
    expect(report.pages[www('/a')]).toMatchObject({ depth: 1 });
    expect(report.crawl.pages_crawled).toBe(2);

    // PageSpeed measures the home page itself first.
    const run = await createPerformanceAudit(config, { workspaceId: WS, crawlId: report.id, userId: USER });
    expect(tables.seo_performance_results.filter((r) => r.audit_id === run.id).map((r) => r.url)).toEqual([www('/')]);
  });

  it.each([
    ['has no DNS record', undefined],
    ['has no valid certificate', { error: 'Hostname/IP does not match certificate\'s altnames' }],
  ])('is read there when the bare domain %s', async (_why, bare) => {
    const www = (path: string) => `https://www.${domain}${path}`;
    network = {
      ...(bare ? { [`https://${domain}/*`]: bare } : {}),
      [www('/robots.txt')]: text('User-agent: *\nDisallow: /cart\n'),
      [www('/')]: page('Home', '/a', '/cart'),
      [www('/a')]: page('Page A', '/'),
    };
    const report = await audit();
    expect(report.crawl).toMatchObject({ status: 'completed', pages_crawled: 2, robots_summary: { exists: true } });
    expect(await report.affected('robots_blocked')).toEqual([www('/cart')]);
    expect([report.pages[www('/')].depth, report.pages[www('/a')].depth]).toEqual([0, 1]);
  });
});

describe('a site no page of which can be read', () => {
  const at = (path: string) => `https://${domain}${path}`;
  const down = { error: 'connect ECONNREFUSED 93.184.216.34:443' };

  it.each<[string, () => Record<string, Answer>, category: string, reason: string, attempts: number]>([
    ['answers with a server error', () => ({ [at('/*')]: { status: 503 } }), 'http_error', 'http_503', 2],
    ['refuses the crawler', () => ({ [at('/*')]: { status: 403 } }), 'http_error', 'http_403', 1],
    ['does not accept a connection', () => ({ [at('/*')]: down }), 'connection_failure', down.error, 2],
    ['has no DNS record', () => ({}), 'dns_failure', 'dns_failure', 2],
    ['is closed to crawlers', () => ({ [at('/robots.txt')]: text('User-agent: *\nDisallow: /\n'), [at('/')]: page('Home') }), 'robots_blocked', 'robots_blocked', 1],
    ['sends visitors to another site', () => ({ [at('/')]: { location: 'https://elsewhere.example/' }, 'https://elsewhere.example/': page('Other') }), 'redirect', 'redirect_external', 1],
    ['answers with nothing', () => ({ [at('/')]: {} }), 'unreadable_page', 'fetch_failed', 1],
    ['has a home page that is a file', () => ({ [at('/')]: { body: '%PDF', type: 'application/pdf' } }), 'unreadable_page', 'unsupported_content_type', 1],
  ])('%s: the audit failed, without a score', async (_why, answers, category, reason, attempts) => {
    network = answers();
    const { crawl } = await audit();
    expect(crawl).toMatchObject({ status: 'failed', error_category: category, error_message: `site_unreadable: ${reason}`, score: null, pages_crawled: 0 });
    // Another try is made only where the answer may be another one.
    expect(tables.background_jobs[0]).toMatchObject({ status: 'failed', attempts });
  });

  it('leaves the addresses it knew as they were', async () => {
    network = { [at('/')]: page('Home', '/a'), [at('/a')]: page('Page A', '/') };
    await audit();
    network = { [at('/*')]: { status: 503 } };
    expect((await audit()).crawl.status).toBe('failed');
    expect(tables.seo_urls.map((u) => [u.normalized_url, u.is_active])).toEqual([[at('/'), true], [at('/a'), true]]);
    expect(tables.seo_crawl_url_membership.filter((m) => m.state === 'removed')).toEqual([]);
  });

  it('is audited when other pages than the home page answer', async () => {
    network = { [at('/')]: { status: 503 }, [at('/sitemap.xml')]: sitemap(at('/a')), [at('/a')]: page('Page A') };
    const report = await audit();
    expect(report.crawl).toMatchObject({ status: 'completed', pages_crawled: 1, score: expect.any(Number) });
    expect(await report.affected('http_5xx')).toEqual([at('/')]);
  });
});

describe('what a page says to search engines', () => {
  const at = (path: string) => `https://${domain}${path}`;
  const robotsMeta = (path: string, content: string): Answer => ({ body: `<html><head><title>${path}</title><meta name="robots" content="${content}"></head><body><h1>${path}</h1></body></html>` });

  it('`none` is noindex and nofollow, in the page and in its header', async () => {
    network = {
      [at('/')]: page('Home', '/meta', '/header', '/one-crawler', '/file', '/preview', '/open', '/two-tags'),
      [at('/meta')]: robotsMeta('/meta', 'None, noarchive'),
      [at('/header')]: { ...page('Header'), headers: { 'x-robots-tag': 'none' } },
      [at('/one-crawler')]: { ...page('One crawler'), headers: { 'x-robots-tag': 'googlebot: none' } },
      [at('/file')]: { type: 'application/pdf', body: '%PDF', headers: { 'x-robots-tag': 'none' } },
      // No picture in the results, and that is all it says.
      [at('/preview')]: robotsMeta('/preview', 'max-image-preview: none'),
      // The theme's tag and a plugin's: the strictest counts.
      [at('/two-tags')]: { body: '<html><head><title>Two</title><meta name="robots" content="index, follow"><meta name="robots" content="noindex"></head><body><h1>Two</h1></body></html>' },
      [at('/open')]: robotsMeta('/open', 'index, follow, max-image-preview:none'),
    };
    const report = await audit();
    expect(await report.affected('noindex_pages')).toEqual(['/file', '/header', '/meta', '/one-crawler', '/two-tags'].map(at));
    const closed = Object.fromEntries(Object.entries(report.pages).map(([url, p]) => [new URL(url).pathname, [p.is_indexable, p.is_nofollow]]));
    expect(closed).toMatchObject({ '/meta': [false, true], '/header': [false, true], '/one-crawler': [false, true], '/preview': [true, false], '/open': [true, false] });
  });
});

describe('the issues of a report', () => {
  it('come from the most severe to the least, the ones on most pages first', async () => {
    const crawlId = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
    const issue = (severity: string, affected_count: number) => ({ id: `${severity}-${affected_count}`, workspace_id: WS, crawl_id: crawlId, severity, affected_count, category: 'content', status: 'new' });
    tables.seo_issues = [issue('info', 9), issue('low', 1), issue('medium', 2), issue('high', 1), issue('critical', 1), issue('medium', 7), { ...issue('critical', 5), id: 'other', crawl_id: 'another' }];
    const ids = async (filters: Parameters<typeof listCrawlIssues>[3]) => {
      const { issues, total } = await listCrawlIssues(config, WS, crawlId, filters);
      return { total, ids: (issues as Row[]).map((i) => i.id) };
    };
    expect(await ids({})).toEqual({ total: 6, ids: ['critical-1', 'high-1', 'medium-7', 'medium-2', 'low-1', 'info-9'] });
    expect(await ids({ limit: 2, offset: 2 })).toEqual({ total: 6, ids: ['medium-7', 'medium-2'] });
    expect(await ids({ severity: 'medium', limit: 1 })).toEqual({ total: 2, ids: ['medium-7'] });
  });
});

describe('a crawl during which a database call fails', () => {
  const at = (path: string) => `https://${domain}${path}`;
  /** The site audited once, then changed: one page has other text, two are gone, one is new and one link is dead. */
  let before: FakeTables;
  beforeEach(async () => {
    network = {
      [at('/robots.txt')]: text(`User-agent: *\nSitemap: ${at('/sitemap.xml')}\n`),
      [at('/sitemap.xml')]: sitemap(at('/'), at('/lonely')),
      [at('/')]: page('Home', '/a', '/b', '/gone'), [at('/a')]: page('Page A', '/'), [at('/b')]: page('Page B', '/'), [at('/lonely')]: page('Lonely'),
    };
    await audit();
    network[at('/')] = page('Home', '/a', '/c', '/dead');
    network[at('/a')] = page('Page A, changed', '/');
    network[at('/c')] = page('Page C', '/c');
    before = structuredClone(tables);
  });

  /** All that the next audit leaves behind, its `fails`-th call to the database refused. */
  const next = async (fails: number | null) => {
    Object.assign(tables, structuredClone(before));
    let calls = 0;
    let refused = '';
    let attemptsDue = 2;
    const { id, crawl, links, pages } = await audit((table, call, payload) => {
      if (!table.startsWith('seo_') || ++calls !== fails) return false;
      refused = `${call} ${table}`;
      // The progress shown while it runs is part of no report: the run goes on.
      const progress = ['progress', 'progress_stage', 'pages_crawled', 'pages_discovered'];
      if (table === 'seo_crawls' && call === 'update' && Object.keys(payload!).every((key) => progress.includes(key))) attemptsDue = 1;
      return true;
    });
    const summary = tables.seo_crawl_summaries.find((s) => s.crawl_id === id)!;
    return {
      calls, refused, attemptsDue, attempts: tables.background_jobs.at(-1)!.attempts,
      told: {
        crawl: [crawl.status, crawl.score, crawl.pages_crawled, crawl.error_message],
        links: links.map((l) => [l.source_page.url, l.target_url, l.is_broken]).sort(),
        pages: Object.entries(pages).map(([url, p]) => [url, p.title, p.depth]).sort(),
        states: tables.seo_crawl_url_membership.filter((m) => m.crawl_id === id)
          .map((m) => [tables.seo_urls.find((u) => u.id === m.url_id)!.normalized_url, m.state]).sort(),
        issues: tables.seo_issues.filter((i) => i.crawl_id === id)
          .map((i) => [i.issue_type, i.status, i.affected_count, tables.seo_issue_pages.filter((a) => a.issue_id === i.id).length]).sort(),
        sitemaps: tables.seo_sitemaps.filter((s) => s.crawl_id === id).map((s) => [s.url, s.status]),
        active: Object.fromEntries(tables.seo_urls.map((u) => [new URL(u.normalized_url).pathname, u.is_active])),
        summary: [summary.urls_new, summary.urls_changed, summary.urls_unchanged, summary.urls_removed, summary.internal_links],
      },
    };
  };

  it('is run again, and tells the same', async () => {
    const { calls, attempts, told } = await next(null);
    expect(attempts).toBe(1);
    expect(told).toMatchObject({
      active: { '/': true, '/a': true, '/b': false, '/lonely': true, '/gone': false, '/c': true, '/dead': true },
      summary: [2, 1, 2, 2, 5],
    });
    const differ: string[] = [];
    for (let n = 1; n <= calls; n++) {
      const again = await next(n);
      if (again.attempts !== again.attemptsDue || JSON.stringify(again.told) !== JSON.stringify(told)) differ.push(`${n}: ${again.refused}`);
    }
    expect(differ).toEqual([]);
  });
});

describe('a crawl that a limit cut short', () => {
  const at = (path: string) => `https://${domain}${path}`;
  const active = () => Object.fromEntries(tables.seo_urls.map((u) => [u.normalized_url, u.is_active]));
  const removed = (crawlId: string) => tables.seo_crawl_url_membership.filter((m) => m.crawl_id === crawlId && m.state === 'removed').length;
  /** `/` → `/a`, `/b`; `/b` → `/c`. */
  const wholeSite = () => ({ [at('/')]: page('Home', '/a', '/b'), [at('/a')]: page('Page A', '/'), [at('/b')]: page('Page B', '/c'), [at('/c')]: page('Page C') });

  it.each([
    ['its page limit', { seo_max_pages_per_crawl: 3 }, 'max_pages'],
    ['its page limit, with nothing left in line', { seo_max_pages_per_crawl: 2 }, 'max_pages'],
    ['its depth limit', { seo_max_depth: 1 }, 'max_depth'],
    ['its byte limit', { seo_max_total_bytes: 100, seo_crawl_concurrency: 1 }, 'max_total_bytes'],
  ])('says so, and calls no page it did not reach removed: %s', async (_what, limit, reason) => {
    network = wholeSite();
    limits.seo_max_depth = 5;
    const whole = await audit();
    expect(whole.crawl).toMatchObject({ pages_crawled: 4, truncated_by: null });

    Object.assign(limits, limit);
    const part = await audit();
    expect(part.crawl).toMatchObject({ status: 'completed', truncated_by: reason });
    expect(part.crawl.pages_crawled).toBeLessThan(4);
    expect(removed(part.id)).toBe(0);
    expect(active()).toEqual({ [at('/')]: true, [at('/a')]: true, [at('/b')]: true, [at('/c')]: true });
  });

  it('a page a whole crawl did not find any more is removed', async () => {
    network = wholeSite();
    limits.seo_max_depth = 5;
    await audit();
    network[at('/b')] = page('Page B');
    delete network[at('/c')];
    const after = await audit();
    expect(after.crawl.truncated_by).toBeNull();
    expect(removed(after.id)).toBe(1);
    expect(active()[at('/c')]).toBe(false);
  });

  it('a sitemap longer than the page limit is a part of the site', async () => {
    network = { [at('/')]: page('Home'), [at('/a')]: page('Page A'), [at('/sitemap.xml')]: sitemap(at('/a'), at('/b')) };
    limits.seo_max_pages_per_crawl = 2;
    expect((await audit()).crawl).toMatchObject({ pages_crawled: 2, truncated_by: 'max_pages' });
  });

  it('a site with more sitemaps than are read is seen in part, for the limit that counts most', async () => {
    const files = Array.from({ length: 21 }, (_, i) => at(`/s${i}.xml`));
    network = {
      ...wholeSite(),
      [at('/robots.txt')]: text(files.map((url) => `Sitemap: ${url}`).join('\n')),
      ...Object.fromEntries(files.map((url) => [url, sitemap(at('/a'))])),
    };
    limits.seo_max_depth = 5;
    const part = await audit();
    expect(part.crawl).toMatchObject({ status: 'completed', pages_crawled: 4, truncated_by: 'max_sitemaps' });
    // What it did not read may name a page: none is taken for removed.
    network[at('/b')] = page('Page B');
    const later = await audit();
    expect(removed(later.id)).toBe(0);
    expect(active()[at('/c')]).toBe(true);

    limits.seo_max_pages_per_crawl = 2;
    expect((await audit()).crawl.truncated_by).toBe('max_pages');
  });

  it('an address robots.txt closes is not a part that was left out', async () => {
    network = { ...wholeSite(), [at('/robots.txt')]: text('User-agent: *\nDisallow: /cart\n'), [at('/c')]: page('Page C', '/cart?add=1') };
    limits.seo_max_depth = 2;
    expect((await audit()).crawl).toMatchObject({ pages_crawled: 4, truncated_by: null });
    network[at('/c')] = page('Page C', '/cart?add=1', '/d');
    expect((await audit()).crawl).toMatchObject({ pages_crawled: 4, truncated_by: 'max_depth' });
  });

  it('an address there was no room for at first, and then was, leaves the crawl whole', async () => {
    // The two dead links take the room of /a until they turn out to be none.
    network = { [at('/')]: page('Home', '/dead', '/gone', '/next', '/a'), [at('/next')]: page('Next', '/a'), [at('/a')]: page('Page A', '/dead') };
    Object.assign(limits, { seo_max_pages_per_crawl: 4, seo_crawl_concurrency: 1 });
    const { crawl, pages } = await audit();
    expect(pages[at('/a')].title).toBe('Page A');
    expect(crawl).toMatchObject({ pages_crawled: 3, truncated_by: null });
  });
});

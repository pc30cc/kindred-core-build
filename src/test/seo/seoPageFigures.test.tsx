/**
 * What the SEO pages show and send, over the real hooks and a faked API:
 *   · the audit history follows a running audit to its end;
 *   · "Passed checks" is the checks that found nothing, not a page count;
 *   · Persian commas set seed keywords apart, as the ASCII comma does;
 *   · a bare day of the ranking chart is that day in every time zone;
 *   · "View all" in Site Explorer opens the list of the explored domain;
 *   · Site Explorer takes any domain, starting from the workspace's own;
 *   · the watchlist is all of it, however long;
 *   · a tracked keyword is removed after a question that names its history;
 *   · a site chosen among several stays chosen after a reload;
 *   · without audit pages on the plan no audit can be started, and it says so;
 *   · links are read page by page, with their total;
 *   · "not on your plan" and "nothing yet" are said only of what was read;
 *   · a list or a count that was not read is a retry or a dash, never "none";
 *   · an address from a crawl or the vendor is a link only when it is a web one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';
import { toast } from '@/lib/toast';
import { installLocalizedDateDefaults, setAppTimeZone } from '@/lib/date';

const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(params[name])) : key;
};
const h = vi.hoisted(() => ({ crawl: {} as Record<string, unknown>, issues: [] as string[], sites: [] as Array<Record<string, unknown>>, limits: {} as Record<string, number>, links: 0, unchecked: false, seeds: vi.fn(), chart: [] as unknown[], explored: [] as string[], tracked: 0, refuse: new Set<string>(), removed: vi.fn(), ran: null as true | null, sourceUrl: 'https://linking.example/' }));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'ws-1' } }),
  useWorkspacePath: () => (path: string) => `/ws-1${path}`,
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('recharts', async (importOriginal) => ({
  ...(await importOriginal<typeof import('recharts')>()),
  ResponsiveContainer: ({ children }: { children: ReactNode }) => <>{children}</>,
  LineChart: ({ data }: { data: unknown[] }) => { h.chart = data; return null; },
}));
/** The answer of a faked read, unless the test has the server fail it. */
const read = <A extends unknown[], T>(name: string, answer: (...args: A) => T) => async (...args: A) => {
  if (h.refuse.has(name)) throw new Error('request_failed_500');
  return answer(...args);
};
vi.mock('@/lib/seo-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/seo-api')>()),
  listSeoSites: read('sites', () => ({ sites: h.sites })),
  getSeoLimits: async () => ({ limits: h.limits }),
  getLatestCrawl: read('crawl', () => ({ crawl: { ...h.crawl } })),
  listCrawlHistory: async () => ({ crawls: [{ ...h.crawl }], total: 1 }),
  compareCrawl: read('comparison', () => ({ hasPrevious: false, newIssues: [], resolvedIssues: [], persistentIssues: [] })),
  listCrawlIssues: read('issues', () => ({
    issues: h.issues.map((issue_type) => ({ id: issue_type, issue_type, title: issue_type, severity: 'medium', category: 'content', affected_count: 6 })),
    total: h.issues.length, checks_total: 33,
  })),
  listCrawlPages: read('pages', () => ({ pages: [], total: 0 })),
  listCrawlSitemaps: read('sitemaps', () => ({ sitemaps: [] })),
  listRankChecks: read('checks', () => ({ checks: [] })),
  listBacklinks: read('lists', () => ({ backlinks: [], total: 0 })),
  listKeywordResults: read('lists', () => ({ results: [], total: 0 })),
  listPerformanceResults: read('lists', () => ({ results: [] })),
  listCrawlLinks: read('links', (_ws: string, _crawl: string, { limit = 50, offset = 0 } = {}) => ({
    links: Array.from({ length: h.links }, (_, i) => ({ target_url: `https://site.example/gone${i}`, http_status: 404, source_page: { url: 'https://site.example/%D9%85' } })).slice(offset, offset + limit),
    total: h.links,
  })),
  getKeywordsLimits: read('limits', () => ({ limits: { seo_keywords_max_per_lookup: 20 } })),
  getLatestKeywordRun: async () => ({ run: h.ran && { id: 'run', status: 'completed', total_keywords: 7 } }),
  startKeywordRun: h.seeds,
  getRankTrackingLimits: read('limits', () => ({ limits: { seo_rank_tracking_max_keywords: 2000 } })),
  getBacklinksLimits: read('limits', () => ({ limits: { seo_backlinks_max_per_scan: 5 } })),
  getPerformanceLimits: read('limits', () => ({ limits: { seo_performance_max_pages_per_audit: 5 } })),
  getLatestBacklinkScan: async () => ({ scan: h.ran && { id: 'scan', status: 'completed', total_backlinks: 7, dofollow_count: 7, dofollow_backlinks: 7 } }),
  getLatestPerformanceAudit: async () => ({ audit: h.ran && { id: 'audit', status: 'completed' } }),
  getRankTrackingOverview: async () => ({ totalKeywords: 0 }),
  getRankTrackingCompetitors: async () => ({ rows: [] }),
  getGscConnection: read('gsc', () => ({ connection: null, platformConfigured: true })),
  listGscProperties: async () => ({ properties: [] }),
  listTrackedKeywords: async (_ws: string, _site: string, { limit = 100, offset = 0 } = {}) => ({
    keywords: Array.from({ length: h.tracked }, (_, i) => ({ id: `k${i}`, keyword: `word ${i}`, last_position: h.unchecked ? null : i < 100 ? 1 : 51, last_checked_at: null }))
      .slice(offset, offset + Math.min(limit, 500)),
    total: h.tracked,
  }),
  removeTrackedKeyword: h.removed,
  getRankTrackingLandscape: async () => ({ points: [{ date: '2026-12-20', avgPosition: 4, top10Count: 2 }] }),
  getLatestExplorerBacklinkScan: read('explorer', (_ws: string, domain: string) => { h.explored.push(domain); return { scan: { id: 'scan', status: 'completed', total_backlinks: 1, referring_domains: 1 } }; }),
  getLatestExplorerKeywordScan: async () => ({ scan: { id: 'words', status: 'completed', total_keywords: 1 } }),
  getLatestExplorerCompetitorScan: async () => ({ scan: { id: 'rivals', status: 'completed', total_domains: 1 } }),
  listExplorerTopPages: read('explorerLists', () => ({ rows: [], total: 0 })),
  listExplorerKeywords: read('explorerLists', () => ({ results: [{ id: 'k', keyword: 'word', ranking_url: '/relative' }], total: 1 })),
  listExplorerCompetitors: read('explorerLists', () => ({ results: [], total: 0 })),
  listExplorerBacklinks: read('explorerLists', () => ({ backlinks: [{ id: 'b', source_domain: 'linking.example', source_url: h.sourceUrl, target_url: 'https://site.example/', is_dofollow: true, domain_rank: 9 }], total: 1 })),
  listExplorerReferringDomains: read('explorerLists', () => ({ rows: [], total: 0 })),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const SeoPage = (await import('@/pages/app/seo/SeoPage')).default;
const open = (page: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[`/ws-1/seo/${page}`]}>
      <Routes><Route path="/:slug/seo/:section/:subsection" element={<SeoPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);

beforeEach(() => {
  h.crawl = { id: 'crawl-1', status: 'completed', progress: 100, pages_crawled: 10, score: 80, finished_at: '2026-01-01', created_at: '2026-01-01' };
  h.issues = [];
  h.sites = [{ id: 'site-1', domain: 'site.example', is_primary: true }];
  h.limits = {};
  h.links = 0;
  localStorage.clear();
  h.explored = [];
  h.tracked = 0;
  h.unchecked = false;
  h.refuse.clear();
  h.ran = null;
  h.sourceUrl = 'https://linking.example/';
  h.seeds.mockReset().mockResolvedValue({ run: { id: 'run', status: 'queued' } });
});
afterEach(() => { cleanup(); vi.useRealTimers(); setAppTimeZone(null); });

describe('the SEO pages', () => {
  it('the audit history shows the audit that has just ended as ended', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    h.crawl = { ...h.crawl, status: 'running', score: null, pages_crawled: 0 };
    open('site-audit/history');
    await screen.findByText(en.seo.empty.runningTitle);
    h.crawl = { ...h.crawl, status: 'completed', score: 73, pages_crawled: 10 };
    await act(async () => { await vi.advanceTimersByTimeAsync(9000); });
    const row = (await screen.findAllByRole('row')).at(-1)!;
    expect(row.textContent).toContain('73');
  });

  it('"Passed checks" is the checks that found nothing', async () => {
    h.issues = ['missing_title', 'missing_h1'];
    open('site-audit/overview');
    const label = await screen.findByText(en.seo.summary.passedChecks);
    await waitFor(() => expect(label.parentElement!.textContent).toBe(`${en.seo.summary.passedChecks}31`));
  });

  it('the warnings tile counts the issues, as the list of them does', async () => {
    h.issues = ['missing_title', 'missing_h1'];
    open('site-audit/overview');
    const label = await screen.findByText(en.seo.summary.warnings);
    await waitFor(() => expect(label.parentElement!.textContent).toBe(`${en.seo.summary.warnings}2`));
  });

  it('a site chosen among several is still chosen after a reload', async () => {
    h.sites = [{ id: 'site-1', domain: 'site.example' }, { id: 'site-2', domain: 'second.example' }];
    Element.prototype.scrollIntoView ??= () => {};
    open('site-audit/overview');
    fireEvent.keyDown(await screen.findByRole('combobox'), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('option', { name: 'second.example' }), { key: 'Enter' });
    await screen.findByText(en.seo.summary.warnings);
    cleanup();
    open('site-audit/overview');
    expect((await screen.findByRole('combobox')).textContent).toBe('second.example');
    await screen.findByText(en.seo.summary.warnings);
    cleanup();
    localStorage.setItem('seo-site:ws-1', 'a site since removed');
    open('site-audit/overview');
    await waitFor(() => expect(screen.getByRole('combobox').textContent).toBe(en.seo.sitePlaceholder));
  });

  it('a plan without audit pages has the button off, with the reason', async () => {
    h.limits = { seo_max_pages_per_crawl: 0 };
    open('site-audit/overview');
    await screen.findByText(en.seo.limits.no_pages_in_plan);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.seo.runAgain }).disabled).toBe(true);
    cleanup();
    h.crawl = { ...h.crawl, status: 'failed' };
    open('site-audit/overview');
    await screen.findByText(new RegExp(en.seo.limits.no_pages_in_plan));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.seo.empty.failedCta }).disabled).toBe(true);
  });

  it('links are read page by page, with their total', async () => {
    h.links = 130;
    open('site-audit/links');
    await screen.findByText('1–100 of 130');
    const cell = screen.getByText('https://site.example/gone0');
    expect([cell.dir, cell.hasAttribute('data-latin-digits')]).toEqual(['ltr', true]);
    expect(screen.getAllByText('https://site.example/م')).toHaveLength(100);
    fireEvent.click(screen.getByRole('button', { name: en.common.next }));
    await screen.findByText('101–130 of 130');
    expect(screen.getByText('https://site.example/gone129')).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>('button', { name: en.common.next }).disabled).toBe(true);
  });

  it('a keyword waiting for its first check is not called unranked', async () => {
    h.tracked = 1;
    h.unchecked = true;
    open('rank-tracker/trackedKeywords');
    await screen.findByText(en.seo.rankTracking.pendingFirstCheck);
    expect(screen.queryByText(en.seo.rankTracking.notRanked)).toBeNull();
  });

  it('Persian commas set seed keywords apart', async () => {
    open('site-audit/keywords');
    fireEvent.change(await screen.findByPlaceholderText(en.seo.keywords.seedInputPlaceholder), { target: { value: 'کفش، کیف؛ کمربند, belt\nکفش' } });
    fireEvent.click(screen.getByRole('button', { name: en.seo.keywords.runLookup }));
    await waitFor(() => expect(h.seeds).toHaveBeenCalledWith('ws-1', 'site-1', ['کفش', 'کیف', 'کمربند', 'belt']));
  });

  it('a day of the ranking chart is that day west of UTC too', async () => {
    installLocalizedDateDefaults();
    setAppTimeZone('America/New_York');
    open('rank-tracker/landscape');
    await waitFor(() => expect(h.chart).toMatchObject([{ date: '12/20/2026' }]));
  });

  it('a tracked keyword goes only after a yes, and the question says its history goes too', async () => {
    h.tracked = 1;
    h.removed.mockReset().mockResolvedValue({ ok: true });
    const R = en.seo.rankTracking;
    open('rank-tracker/trackedKeywords');
    const bin = await screen.findByRole('button', { name: `${R.removeConfirm}: word 0` });
    fireEvent.click(bin);
    expect(screen.getByRole('alertdialog').textContent).toContain(`word 0${R.removeDescription}`);
    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    expect(h.removed).not.toHaveBeenCalled();
    fireEvent.click(bin);
    fireEvent.click(screen.getByRole('button', { name: R.removeConfirm }));
    await waitFor(() => expect(h.removed).toHaveBeenCalledWith('ws-1', 'k0'));
  });

  it('"View all" keeps the explored domain', async () => {
    open('site-explorer/overview');
    await waitFor(() => expect(screen.getByRole('button', { name: en.seo.explorer.search.cta })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
    fireEvent.click((await screen.findAllByText(en.seo.gsc.overview.viewAll))[0]);
    expect(await screen.findByText('linking.example')).toBeInTheDocument();
  });

  it("Site Explorer starts with the workspace's site and takes any other domain", async () => {
    open('site-explorer/overview');
    const box = await screen.findByPlaceholderText(en.seo.explorer.search.placeholder);
    await waitFor(() => expect(box).toHaveValue('site.example'));
    const explore = () => fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
    fireEvent.change(box, { target: { value: 'not a domain' } });
    explore();
    expect(toast.error).toHaveBeenCalledWith(en.seo.explorer.errors.invalid_domain);
    expect(h.explored).toEqual([]);
    fireEvent.change(box, { target: { value: ' https://www.Rival.example/shop ' } });
    explore();
    await waitFor(() => expect(h.explored).toEqual(['rival.example']));
    expect(await screen.findByRole('heading', { name: 'rival.example' })).toBeInTheDocument();
  });

  it('a watchlist longer than one read is counted and listed whole', async () => {
    h.tracked = 501;
    open('rank-tracker/trackedKeywords');
    expect(await screen.findByText(t('seo.rankTracking.watchlistCount', { count: 501, max: 2000 }))).toBeInTheDocument();
    expect(screen.getByText('word 500')).toBeInTheDocument();
    expect(screen.getByText(en.seo.rankTracking.avgPosition).parentElement!.textContent).toContain('41');
  }, 30_000);

  it.each<[string, string, string]>([
    ['site-audit/keywords', 'limits', en.seo.keywords.empty.notAvailableTitle],
    ['site-audit/backlinks', 'limits', en.seo.backlinks.empty.notAvailableTitle],
    ['site-audit/performance', 'limits', en.seo.performance.empty.notAvailableTitle],
    ['rank-tracker/overview', 'limits', en.seo.rankTracking.empty.notAvailableTitle],
    ['rank-tracker/trackedKeywords', 'limits', en.seo.rankTracking.empty.notAvailableTitle],
    ['rank-tracker/landscape', 'limits', en.seo.rankTracking.empty.notAvailableTitle],
    ['rank-tracker/competitors', 'limits', en.seo.rankTracking.empty.notAvailableTitle],
    ['site-audit/overview', 'crawl', en.seo.empty.neverCrawledTitle],
    ['site-audit/overview', 'sites', en.seo.empty.noSitesTitle],
    ['gsc-insights/overview', 'gsc', en.seo.gsc.connect.title],
  ])('%s: a failed read of the %s is told and tried again', async (page, name, notSaid) => {
    h.refuse.add(name);
    open(page);
    expect(await screen.findByText(en.seo.errors.loadFailed)).toBeInTheDocument();
    expect(screen.queryByText(notSaid)).toBeNull();
    h.refuse.clear();
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(screen.queryByText(en.seo.errors.loadFailed)).toBeNull());
  });

  it('Site Explorer: a lookup that could not be read is not one that was never made', async () => {
    h.refuse.add('explorer');
    open('site-explorer/backlinks');
    await waitFor(() => expect(screen.getByRole('button', { name: en.seo.explorer.search.cta })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
    expect(await screen.findByText(en.seo.errors.loadFailed)).toBeInTheDocument();
    expect(screen.queryByText(en.seo.explorer.cta.backlinksTitle)).toBeNull();
  });

  const failedOnce = async (page: string, name: string, notSaid: string, explore = false) => {
    h.refuse.add(name);
    open(page);
    if (explore) {
      await waitFor(() => expect(screen.getByRole('button', { name: en.seo.explorer.search.cta })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
    }
    const retry = await screen.findByRole('button', { name: en.common.retry });
    expect(screen.queryByText(notSaid)).toBeNull();
    h.refuse.clear();
    fireEvent.click(retry);
  };

  it.each<[string, string, string]>([
    ['site-audit/overview', 'issues', en.seo.overview.noIssues],
    ['site-audit/issues', 'issues', en.seo.issues.empty],
    ['site-audit/pages', 'pages', en.seo.pages.empty],
    ['site-audit/links', 'links', en.seo.links.empty],
    ['site-audit/sitemap', 'sitemaps', en.seo.sitemap.empty],
    ['site-audit/backlinks', 'lists', en.seo.backlinks.empty.noBacklinks],
    ['site-audit/keywords', 'lists', en.seo.keywords.empty.noResults],
    ['site-audit/performance', 'lists', en.seo.performance.empty.noResults],
  ])('%s: a list that was not read is not an empty one', async (page, name, empty) => {
    h.ran = true;
    await failedOnce(page, name, empty);
    expect((await screen.findAllByText(empty)).length).toBeGreaterThan(0);
  });

  it.each(['referringDomains', 'topPages', 'competingDomains'])('Site Explorer, %s: a list that was not read is not an empty one', async (page) => {
    await failedOnce(`site-explorer/${page}`, 'explorerLists', en.seo.explorer.noData, true);
    expect(await screen.findByText(en.seo.explorer.noData)).toBeInTheDocument();
  });

  it('a count that was not read is a dash, not a zero', async () => {
    const figures = (...labels: string[]) => labels.map((label) => screen.getByText(label).parentElement!.textContent!.replace(label, ''));
    const { summary, history } = en.seo;
    h.refuse.add('issues').add('comparison');
    open('site-audit/history');
    await screen.findByText(history.newIssues);
    await waitFor(() => expect(figures(summary.criticalIssues, summary.warnings, summary.passedChecks)).toEqual(['—', '—', '—']));
    expect(figures(history.newIssues, history.resolvedIssues, history.persistentIssues)).toEqual(['—', '—', '—']);
  });

  it('on a phone the figures take the width, and "run again" its own line', async () => {
    open('site-audit/overview');
    const button = await screen.findByRole('button', { name: en.seo.runAgain });
    const tiles = screen.getByText(en.seo.summary.seoScore).closest('.grid')!;
    expect(tiles.parentElement).toBe(button.closest('.flex-wrap'));
    expect(tiles.className).toMatch(/(^| )basis-full .*sm:basis-0/);
  });

  it("a keyword's history that was not read is not an empty one", async () => {
    h.tracked = 1;
    h.refuse.add('checks');
    open('rank-tracker/trackedKeywords');
    fireEvent.click(await screen.findByText('word 0'));
    expect(await screen.findByRole('button', { name: en.common.retry })).toBeInTheDocument();
    expect(screen.queryByText(en.seo.rankTracking.empty.noHistory)).toBeNull();
    expect(screen.getByRole('button', { name: `${en.seo.rankTracking.checkNow}: word 0` })).toBeInTheDocument();
  });

  it('an address is a link only when it is a web address', async () => {
    for (const [page, address, text, linked] of [
      ['backlinks', 'https://linking.example/', 'linking.example', true],
      ['backlinks', 'data:text/html,x', 'linking.example', false],
      ['organicKeywords', '', '/relative', false],
    ] as const) {
      h.sourceUrl = address;
      open(`site-explorer/${page}`);
      await waitFor(() => expect(screen.getByRole('button', { name: en.seo.explorer.search.cta })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
      const shown = await screen.findByText(text);
      expect(shown.closest('a')?.getAttribute('href') ?? null).toBe(linked ? address : null);
      cleanup();
    }
  });
});

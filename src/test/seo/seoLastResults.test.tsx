/**
 * What stays on the Site Audit pages when the newest run is no result, over
 * the real hooks and a faked API, in the panel's three languages:
 *   · the last completed audit, scan, lookup or speed audit stays, under a line
 *     that says how the newest run stands;
 *   · backlinks, keywords and the history are there whatever the audit's state,
 *     also for a site never audited;
 *   · a completed audit of the history opens its report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const locales = { en, fa, tr };
type Run = Record<string, unknown> | null;
const h = vi.hoisted(() => ({
  locale: 'en' as 'en' | 'fa' | 'tr',
  latest: {} as Record<'crawl' | 'scan' | 'run' | 'audit', { newest: Run; completed: Run }>,
  history: [] as Record<string, unknown>[],
}));
const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locales[h.locale]);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(params[name])) : key;
};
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
  ResponsiveContainer: () => null,
}));
const latest = (key: 'crawl' | 'scan' | 'run' | 'audit') => async () => ({ [key]: h.latest[key].newest, completed: h.latest[key].completed });
vi.mock('@/lib/seo-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/seo-api')>()),
  listSeoSites: async () => ({ sites: [{ id: 'site-1', domain: 'site.example', is_primary: true }] }),
  getSeoLimits: async () => ({ limits: {} }),
  getBacklinksLimits: async () => ({ limits: { seo_backlinks_max_per_scan: 5 } }),
  getKeywordsLimits: async () => ({ limits: { seo_keywords_max_per_lookup: 5 } }),
  getPerformanceLimits: async () => ({ limits: { seo_performance_max_pages_per_audit: 5 } }),
  getLatestCrawl: latest('crawl'),
  getLatestBacklinkScan: latest('scan'),
  getLatestKeywordRun: latest('run'),
  getLatestPerformanceAudit: latest('audit'),
  listCrawlHistory: async () => ({ crawls: h.history, total: h.history.length }),
  compareCrawl: async () => ({ hasPrevious: true, newIssues: [], resolvedIssues: [], persistentIssues: [] }),
  listCrawlIssues: async () => ({ issues: [], total: 0, checks_total: 33 }),
  listBacklinks: async (_ws: string, scan: string) => ({ backlinks: [{ id: 'b', source_domain: `${scan}.example`, source_url: `https://${scan}.example/`, domain_rank: 1 }], total: 1 }),
  listKeywordResults: async (_ws: string, run: string) => ({ results: [{ id: 'k', keyword: `word of ${run}`, search_volume: null, cpc: null }], total: 1 }),
  listPerformanceResults: async (_ws: string, audit: string) => ({ results: [{ id: 'p', status: 'completed', url: `https://${audit}.example/`, performance_score: null, lcp_ms: null }] }),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const SeoPage = (await import('@/pages/app/seo/SeoPage')).default;
const open = (tab: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[`/ws-1/seo/site-audit/${tab}`]}>
      <Routes><Route path="/:slug/seo/:section/:subsection" element={<SeoPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const run = (id: string, status: string, more: Record<string, unknown> = {}) => ({ id, status, progress: 40, created_at: '2026-12-01', finished_at: '2026-12-01', ...more });
const none = { newest: null, completed: null };

beforeEach(() => {
  h.locale = 'en';
  h.latest = { crawl: none, scan: none, run: none, audit: none };
  h.history = [];
});
afterEach(cleanup);

describe.each(['en', 'fa', 'tr'] as const)('the Site Audit pages while the newest run is no result (%s)', (locale) => {
  beforeEach(() => { h.locale = locale; });
  const words = locales[locale].seo;
  const done = run('done', 'completed', { score: 73, pages_crawled: 10 });

  it('keep the last report under a line on the newest audit', async () => {
    for (const [status, title] of [['running', words.empty.runningTitle], ['failed', words.empty.failedTitle], ['cancelled', words.empty.cancelledTitle]]) {
      h.latest.crawl = { newest: run('new', status), completed: done };
      open('overview');
      expect((await screen.findByRole('status')).textContent).toContain(title);
      expect(screen.getByRole('status')).toHaveTextContent(words.empty.lastReport);
      expect(screen.getByText('73')).toBeInTheDocument();
      cleanup();
    }
  });

  it('keep the last backlinks, keywords and page speed', async () => {
    h.latest = {
      crawl: { newest: done, completed: done },
      scan: { newest: run('new', 'failed', { error_category: 'backlinks_timeout' }), completed: run('good-scan', 'completed', { total_backlinks: 137 }) },
      run: { newest: run('new', 'failed', { error_category: 'keywords_insufficient_credit' }), completed: run('good-run', 'completed', { total_keywords: 1 }) },
      audit: { newest: run('new', 'failed', { error_category: 'performance_provider_disabled' }), completed: run('good-audit', 'completed') },
    };
    for (const [tab, title, result, why] of [
      ['backlinks', words.backlinks.empty.failedTitle, /good-scan/, words.runFailure.noAnswer],
      ['keywords', words.keywords.empty.failedTitle, /good-run/, words.runFailure.ours],
      ['performance', words.performance.empty.failedTitle, /good-audit/, words.runFailure.unavailable],
    ] as const) {
      open(tab);
      expect(await screen.findByText(result), tab).toBeInTheDocument();
      expect(screen.getByRole('status'), tab).toHaveTextContent(title);
      expect(screen.getByRole('status'), tab).toHaveTextContent(`${why} ${words.empty.lastResult}`);
      cleanup();
    }
  });
});

describe('backlinks, keywords and the history', () => {
  it('are there whatever became of the audits, also for a site never audited', async () => {
    h.history = [run('new', 'failed', { pages_crawled: 0 })];
    h.latest.scan = { newest: run('s', 'completed', { total_backlinks: 137 }), completed: run('s', 'completed') };
    for (const newest of [null, run('new', 'running'), run('new', 'failed'), run('new', 'cancelled')]) {
      h.latest.crawl = { newest, completed: null };
      open('backlinks');
      expect(await screen.findByText('137')).toBeInTheDocument();
      expect(screen.queryAllByRole('status')).toHaveLength(newest ? 1 : 0);
      cleanup();
      open('keywords');
      expect(await screen.findByText(en.seo.keywords.empty.neverRunTitle)).toBeInTheDocument();
      cleanup();
      open('history');
      expect(await screen.findByRole('cell', { name: en.seo.status.failed })).toBeInTheDocument();
      cleanup();
    }
  });

  it('a completed audit of the history opens its report, and leads back to the latest', async () => {
    const newest = run('new', 'completed', { score: 90, pages_crawled: 10 });
    h.latest.crawl = { newest, completed: newest };
    h.history = [newest, run('old', 'completed', { score: 41, pages_crawled: 7 }), run('bad', 'failed', { pages_crawled: 0 })];
    open('history');
    const buttons = await screen.findAllByRole('button', { name: en.seo.viewReport });
    expect(buttons).toHaveLength(2);
    fireEvent.click(buttons[1]);
    expect(await screen.findByText(en.seo.overview.topIssues)).toBeInTheDocument();
    expect(screen.getByText('41')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en.seo.history.backToLatest }));
    expect(await screen.findByText('90')).toBeInTheDocument();
  });

  it('a scan that was cancelled, with none before it, is not a scan that found nothing', async () => {
    h.latest.scan = { newest: run('new', 'cancelled'), completed: null };
    open('backlinks');
    expect(await screen.findByText(en.seo.backlinks.empty.failedTitle)).toBeInTheDocument();
  });
});

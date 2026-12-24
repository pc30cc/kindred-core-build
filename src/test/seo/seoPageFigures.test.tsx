/**
 * What the SEO pages show and send, over the real hooks and a faked API:
 *   · the audit history follows a running audit to its end;
 *   · "Passed checks" is the checks that found nothing, not a page count;
 *   · Persian commas set seed keywords apart, as the ASCII comma does;
 *   · a bare day of the ranking chart is that day in every time zone;
 *   · "View all" in Site Explorer opens the list of the explored domain.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';
import { installLocalizedDateDefaults, setAppTimeZone } from '@/lib/date';

const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(params[name])) : key;
};
const h = vi.hoisted(() => ({ crawl: {} as Record<string, unknown>, issues: [] as string[], seeds: vi.fn(), chart: [] as unknown[] }));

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
vi.mock('@/lib/seo-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/seo-api')>()),
  listSeoSites: async () => ({ sites: [{ id: 'site-1', domain: 'site.example', is_primary: true }] }),
  getSeoLimits: async () => ({ limits: {} }),
  getLatestCrawl: async () => ({ crawl: { ...h.crawl } }),
  getCrawl: async () => ({ crawl: { ...h.crawl } }),
  listCrawlHistory: async () => ({ crawls: [{ ...h.crawl }], total: 1 }),
  compareCrawl: async () => ({ hasPrevious: false, newIssues: [], resolvedIssues: [], persistentIssues: [] }),
  listCrawlIssues: async () => ({
    issues: h.issues.map((issue_type) => ({ id: issue_type, issue_type, title: issue_type, severity: 'medium', category: 'content', affected_count: 6 })),
    total: h.issues.length, checks_total: 33,
  }),
  getKeywordsLimits: async () => ({ limits: { seo_keywords_max_per_lookup: 20 } }),
  getLatestKeywordRun: async () => ({ run: null }),
  startKeywordRun: h.seeds,
  getRankTrackingLimits: async () => ({ limits: { seo_rank_tracking_max_keywords: 5 } }),
  getRankTrackingLandscape: async () => ({ points: [{ date: '2026-12-20', avgPosition: 4, top10Count: 2 }] }),
  getLatestExplorerBacklinkScan: async () => ({ scan: { id: 'scan', status: 'completed', total_backlinks: 1, referring_domains: 1 } }),
  getLatestExplorerKeywordScan: async () => ({ scan: { id: 'words', status: 'completed', total_keywords: 1 } }),
  listExplorerBacklinks: async () => ({ backlinks: [{ id: 'b', source_domain: 'linking.example', source_url: 'https://linking.example/', target_url: 'https://site.example/', is_dofollow: true, domain_rank: 9 }], total: 1 }),
  listExplorerReferringDomains: async () => ({ rows: [], total: 0 }),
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

  it('"View all" keeps the explored domain', async () => {
    open('site-explorer/overview');
    await waitFor(() => expect(screen.getByRole('button', { name: en.seo.explorer.search.cta })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
    fireEvent.click((await screen.findAllByText(en.seo.gsc.overview.viewAll))[0]);
    expect(await screen.findByText('linking.example')).toBeInTheDocument();
  });
});

/**
 * The Site Audit page, over the real hooks and a faked API:
 *   · an issue's addresses can all be read, page after page, and a search or
 *     Copy all covers every one of them, not only those read so far;
 *   · a read that failed says so, and is never "no addresses";
 *   · a domain rank is coloured on the scale it is shown in, 0 to 100;
 *   · a keyword that could not be removed is told.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';

const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(params[name])) : key;
};
const { toast, api } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  api: { urls: vi.fn(), remove: vi.fn() },
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'ws-1' } }),
  useWorkspacePath: () => (path: string) => `/ws-1${path}`,
}));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('@/lib/seo-api', async (importOriginal) => {
  const crawl = {
    id: 'crawl-1', status: 'completed', progress: 100, pages_discovered: 450, pages_crawled: 450, pages_failed: 0, pages_skipped: 0,
    score: 80, score_version: null, score_breakdown: null, robots_summary: null, sitemap_summary: null, finished_at: '2026-01-01',
  };
  const issue = { id: 'issue-1', issue_type: 'missing_title', title: 'Missing title', severity: 'high', category: 'metadata', affected_count: 450 };
  const link = (id: string, domain_rank: number) => ({ id, source_domain: `${id}.example`, source_url: `https://${id}.example/`, target_url: 'https://site.example/', domain_rank, is_dofollow: true });
  return {
    ...(await importOriginal<typeof import('@/lib/seo-api')>()),
    listSeoSites: async () => ({ sites: [{ id: 'site-1', domain: 'site.example' }] }),
    getSeoLimits: async () => ({ limits: {} }),
    getLatestCrawl: async () => ({ crawl }),
    listCrawlHistory: async () => ({ crawls: [crawl], total: 1 }),
    listCrawlIssues: async () => ({ issues: [issue], total: 1 }),
    listIssueAffectedUrls: api.urls,
    getBacklinksLimits: async () => ({ limits: { seo_backlinks_max_per_scan: 100 } }),
    getLatestBacklinkScan: async () => ({ scan: { id: 'scan', status: 'completed', total_backlinks: 3, referring_domains: 3, dofollow_count: 3, nofollow_count: 0 } }),
    listBacklinks: async () => ({ backlinks: [link('strong', 63), link('fair', 27), link('weak', 4)], total: 3 }),
    getRankTrackingLimits: async () => ({ limits: { seo_rank_tracking_max_keywords: 5 } }),
    listTrackedKeywords: async () => ({ keywords: [{ id: 'kw', keyword: 'shoes', last_position: 3, last_checked_at: null }], total: 1 }),
    removeTrackedKeyword: api.remove,
  };
});
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const SeoPage = (await import('@/pages/app/seo/SeoPage')).default;

function open(page: string) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[`/ws-1/seo/${page}`]}>
        <Routes><Route path="/:slug/seo/:section/:subsection" element={<SeoPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

const words = en.seo.issues;
const all = Array.from({ length: 450 }, (_, n) => ({ url: `https://site.example/p${n + 1}`, page_id: null }));
/** The server's own answer: 200 addresses at the most. */
const served = async (_ws: string, _crawl: string, _issue: string, opts: { limit?: number; offset?: number } = {}) => {
  const from = opts.offset ?? 0;
  return { urls: all.slice(from, from + Math.min(opts.limit ?? 50, 200)), total: all.length };
};
const openIssue = async () => { open('site-audit/issues'); fireEvent.click(await screen.findByText(en.seo.issues.types.missing_title.title)); };
const shown = (n: number) => screen.findByText(`(${words.urlsShown.replace('{{shown}}', String(n)).replace('{{total}}', '450')})`, {}, { timeout: 4000 });
const more = () => screen.queryByText(words.loadMoreUrls);
const copied = vi.fn(async (_text: string) => {});

beforeEach(() => {
  for (const spy of [toast.success, toast.error, api.urls, api.remove, copied]) spy.mockClear();
  api.urls.mockImplementation(served);
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: copied }, configurable: true });
});

describe('the addresses of an issue', () => {
  it('are read page after page to the last one', async () => {
    await openIssue();
    await shown(200);
    fireEvent.click(more()!);
    await shown(400);
    fireEvent.click(more()!);
    await shown(450);
    expect(more()).toBeNull();
    expect(screen.getByText('/p450')).toBeInTheDocument();
  });

  it('are all searched', async () => {
    await openIssue();
    await shown(200);
    fireEvent.change(screen.getByPlaceholderText(words.searchUrls), { target: { value: '/p437' } });
    await shown(1);
    expect(screen.getByText('/p437')).toBeInTheDocument();
  });

  it('are all copied', async () => {
    await openIssue();
    await shown(200);
    fireEvent.click(screen.getByText(words.copyAll));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(words.urlsCopied));
    expect(copied.mock.calls[0][0].split('\n')).toEqual(all.map((u) => u.url));
  });

  it('are not copied in part when the rest cannot be read', async () => {
    await openIssue();
    await shown(200);
    api.urls.mockRejectedValue(new Error('down'));
    fireEvent.click(screen.getByText(words.copyAll));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.common.error));
    expect(copied).not.toHaveBeenCalled();
    expect(await screen.findByText(en.seo.errors.loadFailed)).toBeInTheDocument();
  });

  it('that could not be read are not none', async () => {
    api.urls.mockRejectedValue(new Error('down'));
    await openIssue();
    expect(await screen.findByText(en.seo.errors.loadFailed)).toBeInTheDocument();
    expect(screen.queryByText(words.noUrls)).toBeNull();
    api.urls.mockImplementation(served);
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await shown(200);
  });
});

it('a domain rank is coloured on its 0 to 100 scale', async () => {
  open('site-audit/backlinks');
  const tone = async (rank: string) => /emerald|sky/.exec((await screen.findAllByText(rank)).map((el) => el.className).join(' '))?.[0];
  expect([await tone('63'), await tone('27'), await tone('4')]).toEqual(['emerald', 'sky', undefined]);
});

it('a keyword that could not be removed is told', async () => {
  api.remove.mockRejectedValue(new Error('down'));
  open('rank-tracker/trackedKeywords');
  const row = (await screen.findByText('shoes')).closest('tr')!;
  fireEvent.click(row.querySelector('button.text-destructive')!);
  fireEvent.click(screen.getByRole('button', { name: en.seo.rankTracking.removeConfirm }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.seo.rankTracking.errors.removeFailed));
});

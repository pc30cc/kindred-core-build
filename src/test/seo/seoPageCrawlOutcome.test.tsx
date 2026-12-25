/**
 * What the Site Audit page says of an audit that did not go the whole way, in
 * the panel's three languages:
 *   · a site no page of which could be read: why, in words;
 *   · any other failure is one on our side, and shows no internal message;
 *   · a report on a part of the site says so, and which limit it met;
 *   · a site has a sitemap when one could be read.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const locales = { en, fa, tr };
let locale: keyof typeof locales = 'en';
/** The panel's own lookup: the words of a key, or the key when there are none. */
const t = (key: string, params: Record<string, unknown> = {}) => {
  const text = key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locales[locale]);
  return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_m, name) => String(params[name])) : key;
};

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t, dir: 'ltr' }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'ws-1' } }),
  useWorkspacePath: () => (path: string) => `/ws-1${path}`,
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

let crawl: Record<string, unknown>;
const nothing = () => ({ data: undefined, isLoading: false });
vi.mock('@/hooks/useSeo', () => ({
  useSeoSites: () => ({ data: { sites: [{ id: 'site-1', domain: 'example.com', verified: true, is_primary: true, created_at: '' }] }, isLoading: false }),
  useLatestCrawl: () => ({ data: { crawl }, isLoading: false }),
  useCrawlHistory: () => ({ data: { crawls: [], total: 0 } }),
  useStartCrawl: () => ({ mutate: vi.fn(), isPending: false }),
  useCancelCrawl: () => ({ mutate: vi.fn(), isPending: false }),
  useSeoLimits: nothing, useCrawlPages: nothing, useCrawlIssues: () => ({ data: { issues: [], total: 0 }, isLoading: false }), useIssueAffectedUrls: nothing,
  useCrawlLinks: nothing, useCrawlSitemaps: nothing, useCrawlComparison: nothing,
}));

beforeAll(() => {
  globalThis.ResizeObserver ||= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});

const SeoPage = (await import('@/pages/app/seo/SeoPage')).default;

function show(language: keyof typeof locales, outcome: Record<string, unknown>) {
  cleanup();
  locale = language;
  crawl = {
    id: 'crawl-1', job_id: 'job-1', workspace_id: 'ws-1', website_id: 'site-1', canonical_url: 'https://example.com',
    progress: 100, progress_stage: null, pages_discovered: 1, pages_crawled: 0, pages_failed: 1, pages_skipped: 0,
    score: null, score_version: null, score_breakdown: null, robots_summary: null, sitemap_summary: null,
    error_message: null, error_category: null, created_at: '', started_at: '', finished_at: '', ...outcome,
  };
  render(
    <MemoryRouter initialEntries={['/ws-1/seo/site-audit/overview']}>
      <Routes><Route path="/:slug/seo/:section/:subsection" element={<SeoPage />} /></Routes>
    </MemoryRouter>,
  );
}

describe.each(['en', 'fa', 'tr'] as const)('an audit that failed (%s)', (language) => {
  const words = locales[language].seo.empty.failedReason;

  it('says why no page of the site could be read', () => {
    for (const category of ['dns_failure', 'timeout', 'connection_failure', 'robots_blocked', 'redirect', 'unreadable_page'] as const) {
      show(language, { status: 'failed', error_category: category, error_message: 'site_unreadable: x' });
      expect(screen.getByText(words[category])).toBeInTheDocument();
    }
    show(language, { status: 'failed', error_category: 'http_error', error_message: 'site_unreadable: http_403' });
    expect(screen.getByText(words.http_error.replace('{{status}}', '403'))).toBeInTheDocument();
    show(language, { status: 'failed', error_category: 'limit_exceeded', error_message: 'site_unreadable: max_duration' });
    expect(screen.getByText(words.other)).toBeInTheDocument();
  });

  it('says of any other failure that it was on our side, without its internal message', () => {
    show(language, { status: 'failed', error_category: 'timeout', error_message: 'seo_storage_failed: seo_urls: statement timeout' });
    expect(screen.getByText(words.internal)).toBeInTheDocument();
    expect(screen.queryByText(/seo_storage_failed/)).toBeNull();
  });
});

describe.each(['en', 'fa', 'tr'] as const)('an audit that a limit cut short (%s)', (language) => {
  const words = locales[language].seo.partial;

  it('says that the report is on a part of the site', () => {
    for (const limit of ['max_pages', 'max_depth', 'max_duration', 'max_total_bytes', 'max_sitemaps'] as const) {
      show(language, { status: 'completed', pages_crawled: 100, score: 80, truncated_by: limit });
      expect(screen.getByRole('note')).toHaveTextContent(words[limit]);
    }
  });

  it('and nothing of one on the whole site', () => {
    show(language, { status: 'completed', pages_crawled: 100, score: 80, truncated_by: null });
    expect(screen.queryByRole('note')).toBeNull();
    show(language, { status: 'completed', pages_crawled: 100, score: 80 });
    expect(screen.queryByRole('note')).toBeNull();
  });
});

describe('the technical overview', () => {
  it('has the sitemap in order only when one could be read', () => {
    // The menu has the same word.
    const row = () => screen.getAllByText(en.seo.overview.sitemapStatus).map((label) => label.nextElementSibling).find((mark) => mark?.tagName === 'svg');
    for (const [validSitemapCount, mark] of [[1, 'text-emerald-500'], [0, 'text-amber-500']] as const) {
      show('en', { status: 'completed', pages_crawled: 100, score: 80, sitemap_summary: { sitemapCount: 1, validSitemapCount, invalidSitemapCount: 1 - validSitemapCount } });
      expect(row()).toHaveClass(mark);
    }
  });
});

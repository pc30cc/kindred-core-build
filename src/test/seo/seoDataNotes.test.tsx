/**
 * The SEO pages say what a lookup's figures cover: which market they are for,
 * and that the counts beside the total are over the links the plan reads.
 * Links lost since are not asked for, so no figure is shown for them. A lookup
 * that failed says why in words.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const text = (key: string, values: Record<string, string> = {}): string => {
  const found = key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en) as string ?? key;
  return found.replace(/\{\{(\w+)\}\}/g, (_, name: string) => values[name] ?? '');
};
const { scans } = vi.hoisted(() => ({ scans: { backlinks: {} as Record<string, unknown> } }));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: text, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/pages/app/seo/SeoPage', () => ({ GradientStatCard: ({ label, value }: { label: string; value: ReactNode }) => <div>{label}: {value}</div> }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('@/hooks/useSeo', () => {
  const start = () => ({ mutateAsync: vi.fn(), isPending: false });
  const done = { id: 's', status: 'completed', total_keywords: 3, total_traffic_estimate: 9, total_domains: 2 };
  return {
    useSeoSites: () => ({ data: { sites: [{ domain: 'shop.test', is_primary: true }] }, isLoading: false }),
    useLatestExplorerBacklinkScan: () => ({ data: { scan: scans.backlinks }, isLoading: false }),
    useLatestExplorerKeywordScan: () => ({ data: { scan: done }, isLoading: false }),
    useLatestExplorerCompetitorScan: () => ({ data: { scan: done }, isLoading: false }),
    useStartExplorerBacklinkScan: start,
    useStartExplorerKeywordScan: start,
    useStartExplorerCompetitorScan: start,
    useExplorerBacklinks: () => ({ data: { backlinks: [] }, isLoading: false }),
    useExplorerReferringDomains: () => ({ data: { rows: [] }, isLoading: false }),
    useExplorerTopPages: () => ({ data: { rows: [] }, isLoading: false }),
    useExplorerKeywords: () => ({ data: { results: [] }, isLoading: false }),
    useExplorerCompetitors: () => ({ data: { results: [] }, isLoading: false }),
  };
});

const { SiteExplorerSection } = await import('@/pages/app/seo/SiteExplorerSection');

function open(subsectionKey: string) {
  const page = render(<MemoryRouter><SiteExplorerSection workspaceId="ws-1" subsectionKey={subsectionKey} /></MemoryRouter>);
  fireEvent.click(screen.getByRole('button', { name: en.seo.explorer.search.cta }));
  return page;
}
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
const coverage = 'Referring domains, dofollow and new links are counted over 100 of the 12,000 backlinks.';

beforeEach(() => {
  scans.backlinks = { id: 'b', status: 'completed', total_backlinks: 12000, referring_domains: 90, dofollow_count: 80, nofollow_count: 20, new_backlinks: 4, lost_backlinks: 0 };
});

describe('what the figures cover', () => {
  it.each(['overview', 'backlinks', 'referringDomains', 'topPages'])('%s: the counts are over the links that were read', (page) => {
    open(page);
    expect(screen.getByText(coverage)).toBeInTheDocument();
    expect(screen.queryByText('Lost')).toBeNull();
  });

  it('says nothing when every link was read', () => {
    Object.assign(scans.backlinks, { total_backlinks: 100 });
    open('backlinks');
    expect(screen.queryByText(/are counted over/)).toBeNull();
  });

  it.each(['overview', 'organicKeywords', 'competingDomains'])('%s: names the market', (page) => {
    open(page);
    expect(screen.getByText(en.seo.dataNote.market)).toBeInTheDocument();
  });

  it.each(['overview', 'backlinks', 'referringDomains', 'topPages'])('%s: a failed lookup gives the vendor\'s reason, or the general text', (page) => {
    Object.assign(scans.backlinks, { status: 'failed', error_category: 'backlinks_rate_limited', error_message: 'Too many requests' });
    const { unmount } = open(page);
    expect(screen.getByText('Too many requests')).toBeInTheDocument();
    unmount();
    Object.assign(scans.backlinks, { error_category: 'internal_error', error_message: 'results_not_saved' });
    open(page);
    expect(screen.getByText(en.seo.explorer.errors.generic)).toBeInTheDocument();
    expect(screen.queryByText('results_not_saved')).toBeNull();
  });

  it('every language has both sentences', () => {
    for (const { dataNote } of [en.seo, fa.seo, tr.seo]) {
      expect(dataNote.market.length).toBeGreaterThan(20);
      expect(dataNote.backlinksRead).toMatch(/\{\{read\}\}.*\{\{total\}\}|\{\{total\}\}.*\{\{read\}\}/);
    }
  });
});

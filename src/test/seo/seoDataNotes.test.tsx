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
const { scans } = vi.hoisted(() => ({ scans: { backlinks: {} as Record<string, unknown>, keywords: {} as Record<string, unknown> } }));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: text, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/pages/app/seo/SeoPage', () => ({ GradientStatCard: ({ label, value }: { label: string; value: ReactNode }) => <div>{label}: {value}</div> }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('@/hooks/useSeo', () => {
  const start = () => ({ mutateAsync: vi.fn(), isPending: false });
  const done = { id: 's', status: 'completed', total_keywords: 3, max_keywords: 30, total_traffic_estimate: 9, total_domains: 2 };
  return {
    useSeoSites: () => ({ data: { sites: [{ domain: 'shop.test', is_primary: true }] }, isLoading: false }),
    useLatestExplorerBacklinkScan: () => ({ data: { scan: scans.backlinks }, isLoading: false }),
    useLatestExplorerKeywordScan: () => ({ data: { scan: { ...done, ...scans.keywords } }, isLoading: false }),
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
  scans.keywords = {};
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

  it.each(['overview', 'backlinks', 'referringDomains', 'topPages'])('%s: a failed lookup says why in the panel\'s words, never in the vendor\'s', (page) => {
    for (const [category, words] of [
      ['backlinks_insufficient_credit', en.seo.runFailure.ours],
      ['backlinks_provider_disabled', en.seo.runFailure.unavailable],
      ['backlinks_timeout', en.seo.runFailure.noAnswer],
      ['backlinks_invalid_target', en.seo.runFailure.addressRefused],
      ['internal_error', en.seo.runFailure.ours],
    ]) {
      Object.assign(scans.backlinks, { status: 'failed', error_category: category, error_message: 'Payment Required.' });
      const { unmount } = open(page);
      expect(screen.getByText(words)).toBeInTheDocument();
      expect(screen.queryByText(/Payment Required/)).toBeNull();
      unmount();
    }
  });

  it.each(['overview', 'organicKeywords'])('%s: the traffic is of the keywords the plan reads, the number is the domain\'s', (page) => {
    scans.keywords = { ...scans.keywords, total_keywords: 65, max_keywords: 30 };
    open(page);
    expect(screen.getByText(`${en.seo.explorer.stat.organicKeywords}: 65`)).toBeInTheDocument();
    expect(screen.getByText('Organic traffic is counted over 30 of the 65 keywords, and those are the ones listed.')).toBeInTheDocument();
  });

  it('a domain nothing was found for is not a Search Console page', () => {
    for (const page of ['backlinks', 'referringDomains', 'topPages', 'organicKeywords', 'competingDomains']) {
      const { unmount } = open(page);
      expect(screen.getByText(en.seo.explorer.noData), page).toBeInTheDocument();
      expect(screen.queryByText(/Search Console/), page).toBeNull();
      unmount();
    }
  });

  it('every language has the sentences', () => {
    for (const { dataNote, runFailure } of [en.seo, fa.seo, tr.seo]) {
      expect(Object.keys(runFailure)).toEqual(Object.keys(en.seo.runFailure));
      expect(dataNote.keywordsRead).toMatch(/\{\{read\}\}.*\{\{total\}\}|\{\{total\}\}.*\{\{read\}\}/);
      expect(dataNote.market.length).toBeGreaterThan(20);
      expect(dataNote.backlinksRead).toMatch(/\{\{read\}\}.*\{\{total\}\}|\{\{total\}\}.*\{\{read\}\}/);
    }
  });
});

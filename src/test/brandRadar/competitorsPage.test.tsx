/**
 * Brand Radar compares names, and knows only the workspace's own site: where
 * a page gives a search position (or clicks) for a competitor's name, it says
 * whose it is, in every language.
 */
import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const page = vi.hoisted(() => ({ locale: {} as object }));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({
    t: (key: string) => String(key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], page.locale) ?? key),
    dir: 'ltr',
  }),
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/lib/brandRadar-api', async (original) => ({
  ...(await original<object>()),
  getSettings: async () => ({ settings: { workspaceId: 'ws-1', brandName: 'Shop', competitorNames: ['Rival'], siteId: 'site-1' } }),
  getCompetitors: async () => ({
    rows: [
      { name: 'Shop', isOwnBrand: true, aiMentionRate: 50, webPosition: 1, searchClicks: 90 },
      { name: 'Rival', isOwnBrand: false, aiMentionRate: 100, webPosition: 34, searchClicks: 2 },
    ],
  }),
  getWebVisibility: async () => ({
    available: true, rows: [{ id: 'w1', term: 'Rival', isOwnBrand: false, device: 'desktop', position: 34, rankingUrl: null, createdAt: '2026-12-10T08:00:00.000Z' }],
  }),
}));

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { BrandRadarSection } = await import('@/pages/app/seo/BrandRadarSection');

const headers = async (locale: object, subsectionKey: string) => {
  page.locale = locale;
  const view = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter><BrandRadarSection workspaceId="ws-1" subsectionKey={subsectionKey} /></MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByText('Rival');
  const names = [...view.container.querySelectorAll('th')].map((cell) => cell.textContent);
  view.unmount();
  return names;
};

describe('a position beside a competitor\'s name is the position of the workspace\'s own site', () => {
  it.each([
    ['en', en, "Your site's position", 'Clicks to your site'],
    ['fa', fa, 'رتبه سایت شما', 'کلیک‌ها به سایت شما'],
    ['tr', tr, 'Sitenizin konumu', 'Sitenize tıklamalar'],
  ])('%s', async (_name, locale, position, clicks) => {
    expect((await headers(locale, 'competitors')).slice(-2)).toEqual([position, clicks]);
    expect((await headers(locale, 'webVisibility'))[1]).toBe(position);
  });
});

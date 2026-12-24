/**
 * The analytics reports speak the panel's language, whatever the browser's
 * is: the digits, the units of a duration, and the names of the rows the
 * server sends as keys with an English label (channels, devices, continents,
 * languages, bot categories, "(unknown)").
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const row = (key: string, label = key) => ({ key, label, sessions: 1500, pageviews: 42 });

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/lib/webAnalytics-api', async (original) => ({
  ...(await original<object>()),
  getOverview: async () => ({
    sessions: 1500, uniqueVisitors: 12, pageviews: 2600, avgPagesPerSession: 1.7, avgVisitDurationSeconds: 184, bounceRate: 41.5, trend: [], truncated: false,
  }),
  getLiveVisitorCount: async () => ({ count: 7 }),
  getTrafficSources: async () => ({ rows: [row('organic_search', 'Organic Search'), row('(unknown)')], truncated: false }),
  getGeography: async (_ws: string, dimension: string) => ({
    rows: dimension === 'continent' ? [row('EU', 'Europe'), row('(unknown)')] : [row('fa'), row('(unknown)')], truncated: false,
  }),
  getBrowsersSystems: async (_ws: string, dimension: string) => ({ rows: dimension === 'device' ? [row('mobile')] : [row('Chrome')], truncated: false }),
}));
vi.mock('@/lib/botAnalytics-api', async (original) => ({
  ...(await original<object>()),
  getBotOverview: async () => ({ hasImports: true, totalVisits: 1500, uniqueBots: 3, uniquePaths: 4, topBots: [], topCategories: [], trend: [], truncated: false }),
  getBotCategories: async () => ({ rows: [{ key: 'search_engine', label: 'Search Engine', visits: 1500, uniqueBots: 3 }], truncated: false }),
  getBotAnalyticsLimits: async () => ({ limits: { bot_analytics_max_log_lines: 50000 } }),
  listBotImports: async () => ({ imports: [] }),
}));

const { WebAnalyticsSection } = await import('@/pages/app/seo/WebAnalyticsSection');
const { BotAnalyticsSection } = await import('@/pages/app/seo/BotAnalyticsSection');

const LOCALES = { fa, tr } as const;
const open = (locale: 'fa' | 'tr', page: React.ReactNode) =>
  render(
    <I18nProvider initialLocale={locale as Locale} initialTranslations={LOCALES[locale] as never}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter>{page}</MemoryRouter>
      </QueryClientProvider>
    </I18nProvider>,
  );

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
afterEach(cleanup);

describe('web analytics in the panel\'s language', () => {
  it('Persian: the figures wear Persian digits and Persian units', async () => {
    const view = open('fa', <WebAnalyticsSection workspaceId="ws-1" subsectionKey="overview" />);
    expect(await screen.findByText('۱٫۷')).toBeInTheDocument();
    expect(screen.getByText('۴۱٫۵٪')).toBeInTheDocument();
    expect(screen.getByText('۳ دقیقه ۴ ثانیه')).toBeInTheDocument();
    expect(await screen.findByText('۷ بازدیدکننده آنلاین')).toBeInTheDocument();
    const figures = [...view.container.querySelectorAll('[data-figure="stat"]')].map((card) => card.textContent ?? '');
    expect(figures).toHaveLength(6);
    for (const figure of figures) expect(figure).not.toMatch(/[0-9]/);
  });

  it.each([
    ['fa', 'channels', ['جستجوی ارگانیک', 'نامشخص'], ['Organic Search', '(unknown)']],
    ['tr', 'channels', ['Organik Arama', 'Bilinmiyor'], ['Organic Search', '(unknown)']],
    ['fa', 'continents', ['اروپا', 'نامشخص'], ['Europe', '(unknown)']],
    ['tr', 'continents', ['Avrupa', 'Bilinmiyor'], ['Europe', '(unknown)']],
    ['fa', 'devices', ['موبایل'], ['mobile']],
    ['tr', 'languages', ['Farsça', 'Bilinmiyor'], ['fa', '(unknown)']],
  ] as const)('%s, %s: the rows are named in it', async (locale, subsection, names, english) => {
    open(locale, <WebAnalyticsSection workspaceId="ws-1" subsectionKey={subsection} />);
    for (const name of names) expect(await screen.findByText(name)).toBeInTheDocument();
    for (const name of english) expect(screen.queryByText(name)).toBeNull();
  });
});

describe('bot analytics in the panel\'s language', () => {
  it.each([['fa', 'موتور جستجو', '۱٫۵ هزار'], ['tr', 'Arama Motoru', '1,5 B']] as const)('%s: the category and its visits', async (locale, name, visits) => {
    open(locale, <BotAnalyticsSection workspaceId="ws-1" subsectionKey="categories" />);
    expect(await screen.findByText(name)).toBeInTheDocument();
    expect(screen.getByText((text) => text.replace(/\u00a0/g, ' ') === visits)).toBeInTheDocument();
    expect(screen.queryByText('Search Engine')).toBeNull();
  });
});

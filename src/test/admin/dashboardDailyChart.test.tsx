/**
 * Super Admin → Dashboard: the 7 and 30 day chart counts by the reader's
 * calendar day, so a day's figures stand under that day's name.
 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';

const zone = vi.hoisted(() => { const before = process.env.TZ; process.env.TZ = 'Asia/Tehran'; return { before }; });
const chart = vi.hoisted(() => ({ data: [] as Array<{ label: string; conversations: number }> }));
vi.mock('recharts', async (orig) => ({
  ...(await orig<typeof import('recharts')>()),
  ResponsiveContainer: ({ children }: { children: JSX.Element }) => children,
  PieChart: () => null,
  AreaChart: ({ data }: { data: typeof chart.data }) => { chart.data = data; return null; },
}));
vi.mock('@/features/aiModels/AiHealthBanner', () => ({ AiHealthBanner: () => null }));
vi.mock('@/hooks/useAdmin', () => {
  const none = () => ({ data: undefined, isLoading: false, isFetching: false, isError: false, dataUpdatedAt: 0, refetch: async () => {} });
  return {
    useAdminAuditLogs: none, useAdminFeatureFlags: none, useAdminProfileCount: none, useAdminProfiles: none,
    useAdminWorkspaceCount: none, useAdminWorkspaces: none,
  };
});
vi.mock('@/features/providers/useProviderStates', () => ({
  useProviderStates: () => ({ query: { isLoading: false, isFetching: false, isError: false, dataUpdatedAt: 0, refetch: async () => {} }, stateOf: () => null, configured: null, total: 0 }),
}));
vi.mock('@/lib/admin-alerts-api', () => ({ fetchActiveAlerts: async () => ({ active: [] }) }));
vi.mock('@/lib/admin-perf-api', () => ({ fetchPerfSummary: async () => ({ rows: [] }) }));
const row = (bucket_hour: string, new_conversations: number) => ({ bucket_hour, new_conversations, resolved_conversations: 0 });
vi.mock('@/lib/admin-reliability-api', () => ({
  fetchSla: async () => ({ rows: [] }),
  fetchWorkspaceHealth: async () => ({ counts: { healthy: 0, warning: 0, at_risk: 0 }, workspaces: [] }),
  // Newest first, as the server answers. Tehran is 3:30 ahead of UTC.
  fetchBusinessMetrics: async () => ({
    rows: [
      row('2026-12-22T21:00:00Z', 1), // the 23rd, 00:30
      row('2026-12-22T10:00:00Z', 10),
      row('2026-12-21T22:00:00Z', 20), // the 22nd, 01:30
      row('2026-12-21T09:00:00Z', 100),
    ],
  }),
}));

import AdminDashboardPage from '@/pages/admin/DashboardPage';

afterAll(() => { if (zone.before === undefined) delete process.env.TZ; else process.env.TZ = zone.before; });

describe('the daily chart', () => {
  it('puts each hour under the day the reader’s calendar gives it', async () => {
    expect(new Date('2026-12-22T21:00:00Z').getDate()).toBe(23);
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminDashboardPage /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('radio', { name: en.admin.dashboard.ranges['7d'] }));
    await waitFor(() => expect(chart.data.map((d) => [d.label, d.conversations])).toEqual([['Dec 21', 100], ['Dec 22', 30], ['Dec 23', 1]]));
  });

  it('names the days of the Persian calendar in Persian', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="fa" initialTranslations={fa as never}><MemoryRouter><AdminDashboardPage /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.click((await screen.findAllByRole('radio', { name: fa.admin.dashboard.ranges['7d'] })).at(-1)!);
    await waitFor(() => expect(chart.data.map((d) => d.label)).toEqual(['۳۰ آذر', '۱ دی', '۲ دی']));
  });
});

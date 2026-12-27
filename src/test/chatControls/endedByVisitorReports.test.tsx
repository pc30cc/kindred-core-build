/**
 * A chat its visitor ended while it was open or pending is nobody's resolve
 * (shared/inactivityClose.ts): the Overview has a pill of its own for them,
 * the operators' report a column and the CSV a field, as the automatic
 * closes have. One an operator had resolved stays that operator's. The pages'
 * data is stubbed as in src/test/inbox/presenceDashboards.test.tsx.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import type { OperatorActivityRow, OperatorActivityStats } from '@/lib/operator-activity-api';

const state = vi.hoisted(() => ({ chats: [] as unknown[], report: null as unknown }));

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me', email: 'me@acme.test' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }), useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'acme' }), useWorkspacePath: () => (path: string) => `/acme${path}` }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }), isWorkspaceAdmin: () => true }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({ data: { presence: [] } }) }));
vi.mock('@/hooks/useConversations', async (original) => ({ ...(await original<object>()), useConversations: () => ({ data: state.chats, isPending: false }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({ useWorkspaceSections: () => ({ visible: (section: string) => section === 'inbox', roleKnown: true, ready: true, workspaceId: 'ws-1' }) }));
vi.mock('@/hooks/useKnowledgeBase', async (original) => ({ ...(await original<object>()), useKBArticles: () => ({ data: [] }) }));
vi.mock('@/hooks/useWorkspaceMembers', async (original) => ({ ...(await original<object>()), useWorkspaceMembers: () => ({ data: [], isPending: false }) }));
vi.mock('@/hooks/usePlans', async (original) => ({ ...(await original<object>()), useWorkspaceUsage: () => ({ data: null }) }));
vi.mock('@/hooks/useEntitlements', async (original) => ({ ...(await original<object>()), useWorkspaceEffectiveEntitlements: () => ({ data: { plan: null, entitlements: {} } }) }));
vi.mock('@/hooks/useVisitors', () => ({ useOnlineVisitors: () => ({ data: [] }), useVisitsToday: () => ({ data: 0 }) }));
vi.mock('@/hooks/useAiWalletSummary', () => ({ useAiWalletSummary: () => ({ data: null }) }));
vi.mock('@/hooks/useEdition', async (original) => ({ ...(await original<object>()), useEdition: () => ({ isIran: true }) }));
vi.mock('@/themes/art/charts/useArtCharts', () => ({ useArtCharts: () => null }));
vi.mock('@/components/magic/NumberTicker', () => ({ NumberTicker: ({ value, format }: { value: number; format: (n: number) => string }) => <span>{format(value)}</span> }));
vi.mock('@/lib/operator-activity-api', async (original) => ({ ...(await original<object>()), fetchOperatorActivity: async () => state.report }));

const { default: OverviewPage } = await import('@/pages/app/OverviewPage');
const { default: OperatorActivityPage } = await import('@/pages/app/settings/OperatorActivityPage');
const { summaryRows } = await import('@/lib/operator-activity-export');

// A busy machine draws slower than the default second.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
beforeAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }; });
afterEach(cleanup);

const show = (page: React.ReactElement, locale: 'en' | 'fa' = 'en') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? fa : en}><MemoryRouter>{page}</MemoryRouter></I18nProvider>
  </QueryClientProvider>,
);

describe('the Overview', () => {
  const chat = (id: string, status: string, closed_reason?: string, closed_from?: string) => ({ id, status, metadata: closed_reason ? { closed_reason, closed_from } : null, created_at: '2026-12-20T10:00:00Z', contacts: null });
  const pill = (attribute: string) => document.querySelector(`[${attribute}]`);

  it('counts them apart from what was resolved and from what closed by itself', async () => {
    state.chats = [
      chat('a', 'resolved'), chat('b', 'closed', 'operator', 'open'),
      chat('c', 'closed', 'visitor', 'resolved'), // the operator had resolved it: stays a resolve
      chat('d', 'closed', 'visitor', 'open'), chat('e', 'closed', 'visitor', 'pending'),
      chat('f', 'closed', 'inactivity', 'open'),
      chat('g', 'open', 'visitor', 'open'), // began again
    ];
    show(<OverviewPage />);
    await waitFor(() => expect(pill('data-resolved')!.textContent).toBe('Resolved or closed: 3'));
    expect(pill('data-closed-by-visitor')!.textContent).toBe('Ended by the visitor: 2');
    expect(pill('data-closed-by-visitor')!.getAttribute('title')).toBe(en.dashboard.visitorClosedHint);
    expect(pill('data-auto-closed')!.textContent).toBe('Closed automatically: 1');
  });

  it('has no such pill while there is none; in Persian with Persian digits', async () => {
    state.chats = [chat('a', 'closed', 'visitor', 'resolved')];
    show(<OverviewPage />);
    await waitFor(() => expect(pill('data-resolved')!.textContent).toBe('Resolved or closed: 1'));
    expect(pill('data-closed-by-visitor')).toBeNull();
    cleanup();
    state.chats = [chat('a', 'closed', 'visitor', 'open')];
    show(<OverviewPage />, 'fa');
    await waitFor(() => expect(pill('data-closed-by-visitor')!.textContent).toBe('پایان توسط بازدیدکننده: ۱'));
    expect(pill('data-resolved')!.textContent).toBe('حل‌شده یا بسته: ۰');
  });
});

describe('the operators’ report', () => {
  const row = (user_id: string, name: string, extra: Partial<OperatorActivityRow> = {}): OperatorActivityRow => ({
    user_id, role: 'agent', profile: { id: user_id, full_name: name, email: null, avatar_url: null }, online_minutes: 0, present_minutes: 0, active_days: 0, avg_minutes_per_active_day: 0,
    last_seen: null, daily: {}, conversations_assigned: 6, conversations_resolved: 3, replies_sent: 9, current_state: 'online', current_reason: '', presence_state: 'active', ...extra,
  });
  const report = (operators: OperatorActivityRow[], totals: Partial<OperatorActivityStats['totals']> = {}): OperatorActivityStats => ({
    days: 7, since: '2026-12-20T00:00:00Z', online_time_tracked: false, operators,
    totals: { operators: operators.length, online_minutes: 0, replies_sent: 9, conversations_assigned: 6, online_now: 1, ...totals },
  });
  const cells = () => [...document.querySelectorAll('[data-closed-by-visitor]')].map((el) => [el.getAttribute('data-closed-by-visitor'), el.textContent]);

  it('has a column for them while there is one, and leaves the resolves as they are', async () => {
    state.report = report([row('sara', 'Sara', { conversations_closed_by_visitor: 2 }), row('reza', 'Reza')], { conversations_closed_by_visitor: 2 });
    show(<OperatorActivityPage />);
    await screen.findByText('Sara');
    expect(cells()).toEqual([['sara', 'Ended by the visitor2'], ['reza', 'Ended by the visitor0']]);
    expect(document.querySelector('[data-closed-by-visitor] [title]')!.getAttribute('title')).toBe(en.operatorActivity.visitorClosedHint);
    expect(document.querySelector('[data-auto-closed]')).toBeNull();
    expect(screen.getAllByText('3/6')).toHaveLength(2);
    cleanup();
    state.report = report([row('sara', 'Sara', { conversations_closed_by_visitor: 12 })]);
    show(<OperatorActivityPage />, 'fa');
    await screen.findByText('Sara');
    expect(cells()).toEqual([['sara', 'پایان توسط بازدیدکننده۱۲']]);
  });

  it('has none without one, or from a server that does not count them', async () => {
    for (const none of [report([row('sara', 'Sara', { conversations_closed_by_visitor: 0 })], { conversations_closed_by_visitor: 0 }), report([row('sara', 'Sara')])]) {
      state.report = none;
      show(<OperatorActivityPage />);
      await screen.findByText('Sara');
      expect(cells()).toEqual([]);
      cleanup();
    }
  });

  it('exports them right after the automatic closes, 0 from a server that does not count them', () => {
    const words = (key: string) => String(key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], en) ?? key);
    const csv = en.operatorActivity.csv;
    const [head, first, second] = summaryRows(report([row('sara', 'Sara', { conversations_auto_closed: 1, conversations_closed_by_visitor: 2 }), row('reza', 'Reza')]), words);
    const at = head.indexOf(csv.visitorClosed);
    expect(head.slice(at - 2, at + 1)).toEqual([csv.resolved, csv.autoClosed, csv.visitorClosed]);
    expect(first.slice(at - 2, at + 1)).toEqual([3, 1, 2]);
    expect(second.slice(at - 2, at + 1)).toEqual([3, 0, 0]);
  });
});

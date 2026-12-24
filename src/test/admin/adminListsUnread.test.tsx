/**
 * Super Admin's lists and figures: a read that failed says so and offers
 * Retry, its numbers are a dash, and "nothing here", "not found", "never" or a
 * zero wait for an answer. A page that edits what it read opens no edit
 * without it.
 */
import type { ReactNode } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ down: null as RegExp | null }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useEdition', () => ({
  useKnownEdition: () => 'iran',
  useEdition: () => ({ edition: 'iran', isIran: true, isInternational: false, allowsCurrency: () => true, features: { smsVerification: true } }),
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/features/providers/useProviderStates', () => ({
  useProviderStates: () => ({ configured: 1, total: 3, query: { isError: false, isFetching: false, isLoading: false, data: {}, dataUpdatedAt: 0, refetch: vi.fn() } }),
}));
vi.mock('@/components/admin/observability/EffectivePolicyPanel', () => ({ default: () => null }));
vi.mock('@/components/admin/observability/SystemDegradedBanner', () => ({ default: () => null }));
vi.mock('@/i18n', async (original) => {
  const t = (key: string) => key;
  const value = { t, locale: 'en', dir: 'ltr' };
  return { ...(await original<typeof import('@/i18n')>()), useTranslation: () => value, useI18n: () => value };
});

const page = async (name: string) => (await import(`../../pages/admin/${name}.tsx`)).default as () => ReactNode;
const panel = async (name: string) => (await import(`../../components/admin/observability/${name}.tsx`)).default as () => ReactNode;

/** Every read's empty answer: a server that did answer, and has nothing. */
const NOTHING = {
  events: [], ips: [], flags: [], domains: [], workspaces: [], profiles: [], users: [], plans: [], subscriptions: [], rows: [], active: [],
  rules: [], breaches: [], actions: [], normalizations: [], definitions: [], slos: [], logs: [], attempts: [], alerts: [], config: [],
  counts: { healthy: 0, warning: 0, at_risk: 0 }, at_risk: [], total: 0, count: 0, latest: null, samples: [], summary: null, branding: {},
  members: [], invitations: [], capabilities: [],
  failed_logins_24h: 0, rate_limited_24h: 0, blocked_ips: 0, unresolved_events: 0, brute_force_24h: 0, abuse_detected_24h: 0, critical_events_24h: 0,
};

const show = (ui: ReactNode, at = '/') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[at]}>{ui}</MemoryRouter>
  </QueryClientProvider>,
);
const FAILED = /^(admin\.simpleBilling\.common\.loadFailed|common\.loadFailed|admin\.system\.metricsUnavailable)$/;
const RETRY = /^(admin\.simpleBilling\.common\.retry|common\.retry)$/;
const retryAll = () => { for (const b of screen.getAllByRole('button', { name: RETRY, hidden: true })) fireEvent.click(b); };
const openTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });
const nothingSaid = (...words: string[]) => { for (const w of words) expect(screen.queryByText(w), w).toBeNull(); };

beforeEach(() => {
  srv.down = null;
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (srv.down?.test(String(url))
    ? new Response('{"error":"unavailable"}', { status: 503 })
    : new Response(JSON.stringify(/metrics\/summary/.test(String(url)) ? { counts: {} } : /management\/(users|workspaces)\/[0-9a-f]{8}-[^/]*$/.test(String(url)) ? null : NOTHING), { status: 200 }))));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('a list that could not be read', { timeout: 60_000 }, () => {
  it.each([
    ['SecurityPage', page, ['admin.security.emptyEvents']],
    ['DomainsPage', page, ['admin.domains.empty']],
    ['WorkspacesPage', page, ['admin.workspacesPage.empty']],
    ['UsersPage', page, ['admin.users.noUsers']],
    ['DashboardPage', page, ['admin.dashboard.alerts.empty', 'admin.dashboard.health.empty', 'admin.dashboard.activity.empty', 'admin.dashboard.recentUsers.empty', 'admin.dashboard.recentWorkspaces.empty', 'admin.dashboard.audit.empty']],
    ['SystemPage', page, ['admin.system.noRuntimeConfig']],
    ['ObservabilityPage', page, ['admin.observability.metrics.emptyRange', 'admin.observability.metrics.noEvents']],
    ['AutoActionsPanel', panel, ['admin.observability.autoActions.noActive', 'admin.observability.autoActions.noEvents']],
    ['AlertsPanel', panel, ['admin.observability.alerts.noEvents']],
    ['EnforcementPanel', panel, ['admin.observability.enforcement.active.empty']],
    ['PerformancePanel', panel, ['admin.observability.performance.empty', 'admin.observability.performance.noSamples']],
    ['ReliabilityPanel', panel, ['admin.observability.reliability.allHealthy']],
  ] as const)('%s: the failure and Retry, no zero, then what the answer says', async (name, load, empty) => {
    const Shown = await load(name);
    srv.down = /./;
    show(<Shown />);
    expect((await screen.findAllByText(FAILED)).length).toBeGreaterThan(0);
    nothingSaid(...empty, '0', '0 / 0', '0%');
    srv.down = null;
    retryAll();
    for (const words of empty) expect(await screen.findByText(words), words).toBeTruthy();
  });

  it('feature flags: three dashes and Retry, then three zeros', async () => {
    const Flags = await page('FeatureFlagsPage');
    srv.down = /feature-flags/;
    show(<Flags />);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(3);
    nothingSaid('0');
    srv.down = null;
    retryAll();
    await waitFor(() => expect(screen.getAllByText('0')).toHaveLength(3));
  });

  it('security: no "live", and the blocked list says neither "none" nor how many', async () => {
    const Security = await page('SecurityPage');
    srv.down = /security/;
    show(<Security />);
    await screen.findByText(FAILED);
    nothingSaid('admin.security.liveMonitoring');
    // Without a list the tab has its name only, no count.
    openTab('admin.security.stats.blockedIps');
    const tab = () => within(screen.getByRole('tabpanel'));
    expect(tab().getByText(FAILED)).toBeTruthy();
    nothingSaid('admin.security.blocklist.empty');
    srv.down = null;
    fireEvent.click(tab().getByRole('button', { name: RETRY }));
    expect(await tab().findByText('admin.security.blocklist.empty')).toBeTruthy();
    expect(screen.getByRole('tab', { name: 'admin.security.tabs.blocked' })).toBeTruthy();
  });

  it('the dashboard is not "healthy" while the alerts are unread', async () => {
    const Dashboard = await page('DashboardPage');
    let answer = () => {};
    const waiting = new Promise<void>((go) => { answer = go; });
    const read = globalThis.fetch;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (/alerts/.test(String(url))) await waiting;
      return read(url);
    }));
    show(<Dashboard />);
    await screen.findByText('admin.dashboard.health.empty');
    nothingSaid('admin.dashboard.platform.healthy');
    answer();
    expect(await screen.findByText('admin.dashboard.platform.healthy')).toBeTruthy();
  });

  it('brand uploads: the kit is not named as the logo in use', async () => {
    const { BrandAssetUploads } = await import('@/components/admin/BrandAssetUploads');
    srv.down = /platform-branding/;
    show(<BrandAssetUploads />);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    nothingSaid('admin.brandingPage.identity.kitDefault');
  });

  it('invitations: a later failure leaves the list on the screen', async () => {
    const { InvitationManagement } = await import('@/features/invitations/InvitationManagement');
    const client = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
    client.setQueryData(['ws-members', 'ws-1'], [{ user_id: 'me', role: 'owner' }]);
    render(<QueryClientProvider client={client}><MemoryRouter><InvitationManagement workspaceId="ws-1" mode="staff" /></MemoryRouter></QueryClientProvider>);
    expect(await screen.findByTestId('invitations-empty')).toBeTruthy();
    srv.down = /workspace-invitations/;
    await act(async () => { await client.refetchQueries({ queryKey: ['ws-invitations', 'ws-1'] }); });
    expect(screen.queryByText('invitations.errors.INTERNAL_ERROR')).toBeNull();
    expect(screen.getByTestId('invitations-empty')).toBeTruthy();
  });

  it('a list read while its total was not still pages, with a dash for the total', async () => {
    const Workspaces = await page('WorkspacesPage');
    srv.down = /workspaces\/count/;
    show(<Workspaces />);
    expect(await screen.findByText('admin.workspacesPage.empty')).toBeTruthy();
    // The four cards of the summary.
    await waitFor(() => expect(screen.getAllByText('—')).toHaveLength(4));
  });
});

describe('one record that could not be read', { timeout: 60_000 }, () => {
  const ID = '3fa85f64-5717-4562-b3fc-000000000001';
  it.each([
    ['WorkspacesPage', `/?id=${ID}`, 'admin.workspacesPage.notFound'],
    ['UsersPage', `/?user=${ID}`, 'admin.users.userNotFound'],
  ])('%s: "not found" is an answer', async (name, at, notFound) => {
    const Shown = await page(name);
    srv.down = /./;
    show(<Shown />, at);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    nothingSaid(notFound);
    srv.down = null;
    retryAll();
    expect(await screen.findByText(notFound)).toBeTruthy();
  });

  it('panel theme: no theme is named as the active one, and none can be changed', async () => {
    const Theme = await page('PanelThemePage');
    srv.down = /platform-branding/;
    show(<Theme />);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    nothingSaid('admin.panelThemes.current', 'admin.panelThemes.active');
    expect(screen.queryAllByRole('button', { name: /activate|save/i })).toHaveLength(0);
    srv.down = null;
    retryAll();
    expect(await screen.findByText('admin.panelThemes.current')).toBeTruthy();
  });

  it('invitations: members that could not be read are no refusal', async () => {
    const { InvitationManagement } = await import('@/features/invitations/InvitationManagement');
    srv.down = /workspace-members/;
    show(<InvitationManagement workspaceId="ws-1" mode="staff" />);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByTestId('invitations-forbidden')).toBeNull();
    srv.down = null;
    retryAll();
    expect(await screen.findByTestId('invitations-forbidden')).toBeTruthy();
  });
});

/**
 * Super Admin → Mobile, Windows and macOS app: one draft over one stored row.
 * A newer row behind the page keeps what is typed and not saved, a save sends
 * only what was changed, and rows that could not be read are said to be so.
 */
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const srv = vi.hoisted(() => ({
  row: {} as Record<string, unknown>,
  puts: [] as Array<Record<string, unknown>>,
  down: false,
  /** Set to hold a save until it is called. */
  hold: false,
  finish: null as null | (() => void),
}));

vi.mock('@/hooks/useAdmin', async (original) => ({
  ...(await original<typeof import('@/hooks/useAdmin')>()),
  adminFetch: vi.fn(async (path: string, options?: RequestInit) => {
    if (srv.down) throw new Error('HTTP 503');
    const body = options?.body ? JSON.parse(String(options.body)) as Record<string, unknown> : null;
    if (path.endsWith('/checklist')) srv.row = { ...srv.row, checklist: { [String(body!.key)]: { done: true } }, updated_at: 'ticked' };
    if (path.endsWith('/settings') && body) {
      srv.puts.push(body);
      if (srv.hold) await new Promise<void>((resolve) => { srv.finish = resolve; });
      // The server trims, as its schemas do.
      const clean = Object.fromEntries(Object.entries(body).map(([k, v]) => [k, typeof v === 'string' ? v.trim() : v]));
      srv.row = { ...srv.row, ...clean, updated_at: `v${srv.puts.length}` };
    }
    if (path.endsWith('/settings') || path.endsWith('/checklist')) {
      return {
        settings: structuredClone(srv.row),
        checks: [{ id: 'minimumFunctionality', group: 'compliance', severity: 'warning', status: 'manual', acknowledgeable: true }],
        summary: { score: 1, blockers: 0, submittable: true },
        environment: { pushConfigured: true, apns: { configured: true, environment: 'production', problem: null }, nativeProject: { available: false }, provisioned: true, androidRelease: null },
      };
    }
    return { plans: [], campaigns: [], email: 'review@example.com', exists: false };
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined }));
vi.mock('@/i18n', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }), useI18n: () => ({ t, locale: 'en', dir: 'ltr' }) };
});
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran', isInternational: false, isIran: true }) }));
vi.mock('@/components/admin/mobile/useIosProjectText', () => ({ useIosProjectText: () => ({}) }));

const MobileAppPage = (await import('@/pages/admin/MobileAppPage')).default;
const DesktopAppPage = (await import('@/pages/admin/DesktopAppPage')).default;
const MacosAppPage = (await import('@/pages/admin/MacosAppPage')).default;
const { DesktopCampaignsTab } = await import('@/components/admin/desktop/DesktopCampaignsTab');
const { DesktopLiveTab } = await import('@/components/admin/desktop/DesktopLiveTab');
const { MobileReviewTab } = await import('@/components/admin/mobile/MobileReviewTab');
const { MOBILE_APP_DEFAULTS } = await import('../../../server/services/mobileApp/settings');
const { DESKTOP_APP_DEFAULTS } = await import('../../../server/services/desktopApp/settings');
const { MACOS_APP_DEFAULTS } = await import('../../../server/services/desktopApp/macosSettings');

let client: QueryClient;
const show = (page: ReactNode) => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><MemoryRouter>{page}</MemoryRouter></QueryClientProvider>);
};
const refetch = () => act(async () => { await client.refetchQueries(); });
const openTab = (name: string) => {
  const tab = screen.getByRole('tab', { name });
  fireEvent.mouseDown(tab, { button: 0 });
  fireEvent.focus(tab);
};
const type = async (from: string, to: string) => fireEvent.change(await screen.findByDisplayValue(from), { target: { value: to } });
const save = () => fireEvent.click(screen.getByRole('button', { name: /common\.save$/ }));
const saveBar = () => screen.queryByText(/common\.unsaved$/);

beforeEach(() => { srv.puts = []; srv.down = false; srv.hold = false; srv.finish = null; });

const PAGES: Array<[string, () => ReactNode, unknown, string, string, Row]> = [
  ['Mobile', () => <MobileAppPage />, MOBILE_APP_DEFAULTS, 'admin.mobileApp.tabs.identity', 'marketing_url', { android_maintenance_enabled: true }],
  ['Windows', () => <DesktopAppPage />, DESKTOP_APP_DEFAULTS, 'admin.desktopApp.tabs.updates', 'download_url', { minimum_supported_version: '1.2.0' }],
  ['macOS', () => <MacosAppPage />, MACOS_APP_DEFAULTS, 'admin.macosApp.tabs.updates', 'download_url', { minimum_supported_version: '1.2.0' }],
];

describe.each(PAGES)('%s app page', (_name, page, defaults, tab, field, others) => {
  const start = async () => {
    srv.row = { ...(defaults as Row), [field]: 'https://a.example.com', checklist: {}, updated_at: 'v0' };
    show(page());
    await screen.findByRole('tab', { name: tab });
    openTab(tab);
    await type('https://a.example.com', 'https://b.example.com ');
  };

  it('keeps what is typed when a newer row is read, and sends only that', async () => {
    await start();
    srv.row = { ...srv.row, ...others, updated_at: 'other admin' };
    await refetch();
    expect(screen.getByDisplayValue(/b\.example\.com/)).toBeInTheDocument();
    save();
    await waitFor(() => expect(srv.puts).toHaveLength(1));
    expect(srv.puts[0]).toEqual({ [field]: 'https://b.example.com ' });
    expect(srv.row).toMatchObject(others);
    // The server's trimmed value is what is shown, and nothing is left to save.
    await waitFor(() => expect(saveBar()).toBeNull());
    expect((screen.getByDisplayValue(/b\.example\.com/) as HTMLInputElement).value).toBe('https://b.example.com');
  });

  it('does not write back what somebody else saved since the page was read', async () => {
    await start();
    srv.row = { ...srv.row, ...others };
    save();
    await waitFor(() => expect(saveBar()).toBeNull());
    expect(srv.row).toMatchObject(others);
  });

  it('keeps what is typed while a save runs', async () => {
    await start();
    srv.hold = true;
    save();
    await waitFor(() => expect(srv.finish).not.toBeNull());
    fireEvent.change(screen.getByDisplayValue(/b\.example\.com/), { target: { value: 'https://c.example.com' } });
    await act(async () => { srv.finish!(); await new Promise((r) => setTimeout(r, 30)); });
    await waitFor(() => expect(srv.row.updated_at).toBe('v1'));
    expect(screen.getByDisplayValue('https://c.example.com')).toBeInTheDocument();
    expect(saveBar()).not.toBeNull();
  });

  it('a first read that failed says so', async () => {
    srv.down = true;
    show(page());
    expect(await screen.findByText(/common\.loadFailed$/)).toBeInTheDocument();
  });
});

it('marking an App Store requirement as done keeps the unsaved fields', async () => {
  srv.row = { ...(MOBILE_APP_DEFAULTS as unknown as Row), bundle_id: 'com.example.one', checklist: {}, updated_at: 'v0' };
  show(<MobileAppPage />);
  await screen.findByRole('tab', { name: 'admin.mobileApp.tabs.identity' });
  openTab('admin.mobileApp.tabs.identity');
  await type('com.example.one', 'com.example.two');
  openTab('admin.mobileApp.tabs.appStore');
  fireEvent.click((await screen.findByText(/minimumFunctionality\.title/)).closest('button')!);
  fireEvent.click(await screen.findByText(/acknowledge|markDone/i));
  await waitFor(() => expect(srv.row.updated_at).toBe('ticked'));
  openTab('admin.mobileApp.tabs.identity');
  expect(await screen.findByDisplayValue('com.example.two')).toBeInTheDocument();
});

describe('a value the server would refuse', () => {
  const P = 'adminPages.refusedFields.problems';

  it.each([
    ['Windows', () => <DesktopAppPage />, DESKTOP_APP_DEFAULTS, 'admin.desktopApp.tabs.updates', 'admin.desktopApp.tabs.behaviour', 'latest_version'],
    ['Mobile', () => <MobileAppPage />, MOBILE_APP_DEFAULTS, 'admin.mobileApp.tabs.build', 'admin.mobileApp.tabs.identity', 'marketing_version'],
  ] as const)('%s: a version that is none is told at its field, and holds the save back', async (_name, page, defaults, tab, other, field) => {
    srv.row = { ...(defaults as unknown as Row), [field]: '7.7.7', checklist: {}, updated_at: 'v0' };
    show(page());
    await screen.findByRole('tab', { name: tab });
    openTab(tab);
    await type('7.7.7', 'abc');
    const typed = screen.getByDisplayValue('abc');
    expect(document.getElementById(typed.getAttribute('aria-describedby')!)).toHaveTextContent(`${P}.version`);
    expect(screen.getByRole('button', { name: /common\.save$/ })).toBeDisabled();
    // From another tab, the save bar leads to it.
    openTab(other);
    fireEvent.click(await screen.findByRole('button', { name: 'admin.macosApp.common.showIssue' }));
    fireEvent.change(await screen.findByDisplayValue('abc'), { target: { value: '7.7.8' } });
    save();
    await waitFor(() => expect(srv.puts).toEqual([{ [field]: '7.7.8' }]));
  });

  it('one stored before the rule does not hold back the rest of the page', async () => {
    srv.row = { ...(DESKTOP_APP_DEFAULTS as unknown as Row), latest_version: 'old', download_url: 'https://a.example.com', updated_at: 'v0' };
    show(<DesktopAppPage />);
    await type('https://a.example.com', 'https://b.example.com');
    save();
    await waitFor(() => expect(srv.puts).toEqual([{ download_url: 'https://b.example.com' }]));
  });
});

describe('what could not be read is not "nothing here"', () => {
  beforeEach(() => { srv.down = true; });

  it('the ads and announcements', async () => {
    show(<DesktopCampaignsTab />);
    expect(await screen.findByText('admin.desktopApp.common.loadFailed')).toBeInTheDocument();
    expect(screen.queryByText('admin.desktopApp.campaigns.empty')).toBeNull();
  });

  it('the live numbers', async () => {
    show(<DesktopLiveTab />);
    expect(await screen.findByText('admin.desktopApp.common.loadFailed')).toBeInTheDocument();
  });

  it('the App Review account', async () => {
    show(<MobileReviewTab draft={MOBILE_APP_DEFAULTS as never} set={() => {}} />);
    expect(await screen.findByText('admin.mobileApp.common.loadFailed')).toBeInTheDocument();
    expect(screen.queryByText('admin.mobileApp.reviewAccount.missing')).toBeNull();
    expect(screen.queryByRole('button', { name: 'admin.mobileApp.reviewAccount.seed' })).toBeNull();
  });
});

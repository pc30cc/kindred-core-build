/**
 * Super Admin pages whose rows could not be read say so and offer Retry; only
 * an answer may say "nothing here", "unknown" or "not configured".
 */
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ down: new Set<string>() }));
const answer = vi.hoisted(() => (name: string, value: unknown) => async () => {
  if (srv.down.has(name) || srv.down.has('*')) throw new Error('HTTP 503');
  return value;
});
vi.mock('@/lib/api', async (original) => {
  const none = { totalScans: 7 };
  return {
    ...(await original<typeof import('@/lib/api')>()),
    getBackupOverview: answer('overview', null),
    listBackupRuns: answer('runs', { runs: [] }),
    listRestoreDrills: answer('drills', { drills: [] }),
    adminGetBacklinksStats: answer('scanStats', none), adminListRecentBacklinkScans: answer('scans', { scans: [] }),
    adminGetKeywordsStats: answer('kwStats', none), adminListRecentKeywordRuns: answer('kwRuns', { runs: [] }),
    adminGetRankTrackingStats: answer('rankStats', none), adminListRecentRankChecks: answer('rankChecks', { checks: [] }),
    adminGetPerformanceStats: answer('perfStats', none), adminListRecentPerformanceAudits: answer('audits', { audits: [] }),
    adminGetGscPlatformConfig: answer('gscConfig', { configured: false }), adminGetGscStats: answer('gscStats', none),
    adminListRecentGscConnections: answer('gsc', { connections: [] }),
    adminGetExplorerStats: answer('exStats', none), adminListRecentExplorerLookups: answer('lookups', { lookups: [] }),
  };
});
vi.mock('@/lib/plugins-api', async (original) => ({
  ...(await original<typeof import('@/lib/plugins-api')>()),
  adminPluginsApi: { list: answer('plugins', { items: [] }), update: vi.fn() },
}));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: true }) }));
vi.mock('@/components/plugins/ChannelsRuntimePanel', () => ({ ChannelsRuntimePanel: () => null }));
vi.mock('@/features/providers/AdminBacklinksProviderCard', () => ({ AdminBacklinksProviderCard: () => null }));
vi.mock('@/features/providers/AdminKeywordsProviderCard', () => ({ AdminKeywordsProviderCard: () => null }));
vi.mock('@/features/providers/AdminRankTrackingProviderCard', () => ({ AdminRankTrackingProviderCard: () => null }));
vi.mock('@/features/providers/AdminPerformanceProviderCard', () => ({ AdminPerformanceProviderCard: () => null }));
vi.mock('@/i18n', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }), useI18n: () => ({ t, locale: 'en', dir: 'ltr' }) };
});

const { default: PluginsPage } = await import('@/pages/admin/PluginsPage');
const { default: PluginDetailPage } = await import('@/pages/admin/PluginDetailPage');
const { default: SeoIntegrationsPage } = await import('@/pages/admin/SeoIntegrationsPage');
const { default: BackupPage } = await import('@/pages/admin/BackupPage');
const { default: AuditLogsPage } = await import('@/pages/admin/AuditLogsPage');

const FAILED = 'admin.simpleBilling.common.loadFailed';
const RETRY = 'admin.simpleBilling.common.retry';
const show = (page: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={['/p/crm']}><Routes><Route path="/p/:pluginId" element={page} /></Routes></MemoryRouter>
  </QueryClientProvider>,
);
const openTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0, ctrlKey: false });

beforeEach(() => {
  srv.down.clear();
  // The audit log reads through adminFetch.
  vi.stubGlobal('fetch', vi.fn(async () => (srv.down.has('audit')
    ? new Response('{"error":"unavailable"}', { status: 503 })
    : new Response(JSON.stringify({ logs: [], total: 0, facets: { actions: [], entityTypes: [] } }), { status: 200 }))));
});
afterEach(() => vi.unstubAllGlobals());

describe('rows that could not be read', () => {
  it.each([
    ['plugins', <PluginsPage key="p" />, 'adminPages.plugins.list.empty'],
    ['plugins', <PluginDetailPage key="d" />, 'plugins.error.unknown_plugin'],
    ['audit', <AuditLogsPage key="a" />, 'admin.audit.empty'],
  ])('%s: the failure and Retry, then what the answer says', async (name, page, empty) => {
    srv.down.add(name);
    show(page);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByText(empty)).toBeNull();
    srv.down.clear();
    fireEvent.click(screen.getByRole('button', { name: RETRY }));
    expect(await screen.findByText(empty)).toBeTruthy();
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  it('SEO integrations: one failed read is said on its own tab and leaves the others shown', async () => {
    srv.down.add('kwRuns').add('gscConfig');
    show(<SeoIntegrationsPage />);
    expect(await screen.findByText('admin.seoIntegrations.noScans')).toBeTruthy();
    expect(screen.getByText('7')).toBeTruthy();
    openTab('admin.seoIntegrations.keywordsSection');
    expect(within(screen.getByRole('tabpanel')).getByText(FAILED)).toBeTruthy();
    openTab('admin.seoIntegrations.gscSection');
    expect(screen.queryByText('admin.seoIntegrations.gsc.notConfiguredTitle')).toBeNull();
    srv.down.clear();
    fireEvent.click(screen.getByRole('button', { name: 'adminPages.aiMapSeo.map.refresh' }));
    expect(await screen.findByText('admin.seoIntegrations.gsc.notConfiguredTitle')).toBeTruthy();
  });

  it('Backup: neither "no backups" nor "never drilled" before an answer', async () => {
    srv.down.add('*');
    show(<BackupPage />);
    expect(await screen.findByText(FAILED)).toBeTruthy();
    expect(screen.queryByText('admin.backup.noBackups')).toBeNull();
    expect(screen.queryByText('admin.backup.drillNever')).toBeNull();
    expect(screen.queryByText('admin.backup.health.critical')).toBeNull();
    for (const [tab, empty] of [['runs', 'admin.backup.noBackups'], ['drills', 'admin.backup.drillNever']]) {
      srv.down.add('*');
      openTab(`admin.backup.tabs.${tab}`);
      const panel = () => screen.getByRole('tabpanel');
      await waitFor(() => expect(within(panel()).getByText(FAILED)).toBeTruthy());
      expect(within(panel()).queryByText(empty)).toBeNull();
      srv.down.clear();
      fireEvent.click(within(panel()).getByRole('button', { name: RETRY }));
      expect(await within(panel()).findByText(empty)).toBeTruthy();
    }
  });
});

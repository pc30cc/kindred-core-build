/**
 * Provider screens around a list or a form that could not be loaded, a page
 * that no longer exists, and where the visitor map's tiles come from.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const api = vi.hoisted(() => ({
  settings: vi.fn(), roles: vi.fn(), list: vi.fn(), remove: vi.fn(), provider: vi.fn(),
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/lib/workspace-calls-api', () => ({
  fetchWorkspaceCallSettings: api.settings, updateWorkspaceCallSettings: vi.fn(),
  fetchWorkspaceRolePermissions: api.roles, setWorkspaceRolePermission: vi.fn(),
}));
vi.mock('@/features/providers/emailProviderApi', () => ({
  fetchEmailSuppressions: api.list, removeEmailSuppression: api.remove,
}));
vi.mock('@/providers', () => ({ getGlobalDefaultProvider: api.provider }));

import { WorkspaceCallSettingsCard } from '@/features/providers/WorkspaceCallSettingsCard';
import { WorkspaceRolePermissionsCard } from '@/features/providers/WorkspaceRolePermissionsCard';
import { EmailSuppressionsCard } from '@/features/providers/EmailSuppressionsCard';
import { VisitorIntelligenceSection } from '@/features/providers/VisitorIntelligenceSection';

const { calls, permissions } = en.settings.providersPage;
function show(ui: React.ReactElement) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={qc}><I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider></QueryClientProvider>);
}
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => { Object.values(api).forEach((m) => m.mockReset()); });
afterEach(cleanup);

describe('a workspace card that could not load', () => {
  it.each([
    ['call settings', 'settings', calls.loadFailed, WorkspaceCallSettingsCard],
    ['role permissions', 'roles', permissions.loadFailed, WorkspaceRolePermissionsCard],
  ] as const)('%s: says so and tries again', async (_n, key, words, Card) => {
    api[key].mockRejectedValue(new Error('offline'));
    show(<Card workspaceId="ws-1" />);
    expect(await screen.findByText(words)).toBeTruthy();
    expect(screen.queryByText('offline')).toBeNull();
    expect(document.querySelector('.animate-spin')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(api[key]).toHaveBeenCalledTimes(2));
  });
});

describe('the suppressed addresses', () => {
  it('steps back when the last address of the last page is gone', async () => {
    const all = Array.from({ length: 26 }, (_, i) => ({
      address: `a${i}@example.com`, reason: 'hard_bounce', detail: null, source: 'relay', bounce_count: 1,
      first_seen_at: '2026-01-01T00:00:00Z', last_seen_at: '2026-01-01T00:00:00Z', expires_at: null,
    }));
    api.list.mockImplementation(async ({ limit, offset }: { limit: number; offset: number }) => ({ rows: all.slice(offset, offset + limit), total: all.length }));
    api.remove.mockImplementation(async () => { all.pop(); return { removed: true }; });
    const words = en.adminProviders.email.suppressions;
    show(<EmailSuppressionsCard />);
    await screen.findByText('a0@example.com');
    fireEvent.click(screen.getByRole('button', { name: words.next }));
    await screen.findByText('a25@example.com');
    fireEvent.click(screen.getByRole('button', { name: words.remove }));
    fireEvent.click(await screen.findByRole('button', { name: words.remove }));
    expect(await screen.findByText('a0@example.com')).toBeTruthy();
    expect(screen.queryByText(words.empty)).toBeNull();
  });
});

describe('where the map tiles come from', () => {
  it('names Map & Geo, whatever tile vendor is saved here', async () => {
    api.provider.mockResolvedValue({ provider_name: 'maptiler', config: {}, secretKeysSet: ['api_key'] });
    show(<VisitorIntelligenceSection />);
    expect(await screen.findByText(en.adminProviders.mapTilesSource.label)).toBeTruthy();
    expect(screen.getByText(en.adminProviders.mapTilesSource.note)).toBeTruthy();
    expect(screen.queryByText(/Silent fallback|falling back to public/)).toBeNull();
  });
});

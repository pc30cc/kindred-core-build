/**
 * Provider screens around a list or a form that could not be loaded, a page
 * that no longer exists, and where the visitor map's tiles come from.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { CALL_PERMISSION_KEYS, CALL_PERMISSION_ROLES } from '../../../shared/callPermissions';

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

describe('the call permissions', () => {
  it('a cell no setting changes says its value; the others are buttons', async () => {
    const row = Object.fromEntries(CALL_PERMISSION_KEYS.map((key) => [key, true]));
    const none = Object.fromEntries(CALL_PERMISSION_KEYS.map((key) => [key, null]));
    const all = (v: object) => Object.fromEntries(CALL_PERMISSION_ROLES.map((role) => [role, v]));
    api.roles.mockResolvedValue({ platform: all(row), workspace: all(none), roles: CALL_PERMISSION_ROLES, permissions: ['can_transfer_calls', 'can_join_queue_calls'] });
    show(<WorkspaceRolePermissionsCard workspaceId="ws-1" />);
    // The owner and admins always transfer; sales agents and viewers never can.
    expect(await screen.findAllByText(permissions.always)).toHaveLength(2);
    expect(screen.getAllByText(permissions.never)).toHaveLength(2);
    expect(screen.getAllByRole('button')).toHaveLength(3 + 7);
    for (const role of CALL_PERMISSION_ROLES) expect(en.admin.voiceVideo.permissions.roles[role], role).toBeTruthy();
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

describe('where the map and its tiles come from', () => {
  it('names Map & Geo, whatever vendor is saved here', async () => {
    api.provider.mockResolvedValue({ provider_name: 'maptiler', config: {}, secretKeysSet: ['api_key'] });
    show(<VisitorIntelligenceSection />);
    // Both rows: where visitors are, and the map's tiles.
    expect(await screen.findAllByText(en.adminProviders.mapTilesSource.label)).toHaveLength(2);
    expect(screen.getByText(en.adminProviders.geoSource.note)).toBeTruthy();
    expect(screen.getByText(en.adminProviders.mapTilesSource.note)).toBeTruthy();
    expect(screen.queryByText(/Silent fallback|falling back to public|Active:/)).toBeNull();
  });
});

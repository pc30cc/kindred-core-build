/**
 * Super Admin → Desktop app (Windows) and macOS app: a save sends what was
 * changed and nothing else, so what another admin saved meanwhile stays.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const state = vi.hoisted(() => ({ settings: {} as Record<string, unknown>, saved: [] as unknown[] }));
const query = () => ({ data: { settings: state.settings }, isLoading: false, error: null });
const mutation = () => ({ isPending: false, mutateAsync: async (patch: unknown) => { state.saved.push(patch); } });
vi.mock('@/hooks/useDesktopApp', async (orig) => ({
  ...(await orig<typeof import('@/hooks/useDesktopApp')>()),
  useDesktopAppSettings: () => query(),
  useSaveDesktopAppSettings: () => mutation(),
}));
vi.mock('@/hooks/useMacosApp', async (orig) => ({
  ...(await orig<typeof import('@/hooks/useMacosApp')>()),
  useMacosAppSettings: () => query(),
  useSaveMacosAppSettings: () => mutation(),
}));
// The tabs are not the subject: each control they hold is one `set(patch)`.
const { Tab } = vi.hoisted(() => ({
  Tab: ({ set }: { set: (patch: Record<string, unknown>) => void }) => (
    <button onClick={() => set({ latest_version: '2.0.0' })}>type a version</button>
  ),
}));
vi.mock('@/components/admin/desktop/DesktopUpdatesTab', () => ({ DesktopUpdatesTab: Tab }));
vi.mock('@/components/admin/macos/MacosOverviewTab', () => ({ MacosOverviewTab: () => null }));
vi.mock('@/components/admin/macos/MacosUpdatesTab', () => ({ MacosUpdatesTab: Tab }));

import DesktopAppPage from '@/pages/admin/DesktopAppPage';
import MacosAppPage from '@/pages/admin/MacosAppPage';

beforeEach(() => {
  state.saved = [];
  state.settings = {
    update_channel: 'stable', latest_version: '1.0.0', minimum_supported_version: null, blocked_versions: [],
    auto_update_enabled: true, update_check_interval_minutes: 60, poll_interval_seconds: 30, poll_interval_realtime_seconds: 60,
    maintenance_enabled: false, maintenance_message: {}, maintenance_until: null, updated_at: '2026-12-01T00:00:00Z',
  };
});
afterEach(cleanup);

describe('Super Admin → desktop apps, Save', () => {
  it.each([
    ['Windows', DesktopAppPage, en.admin.desktopApp.tabs.updates, en.admin.desktopApp.common.save],
    ['macOS', MacosAppPage, en.admin.macosApp.tabs.updates, en.admin.macosApp.common.save],
  ])('%s sends the one field that was changed', async (_app, Page, updates, save) => {
    render(<I18nProvider initialLocale="en" initialTranslations={en}><Page /></I18nProvider>);
    fireEvent.mouseDown(screen.getByRole('tab', { name: updates }), { button: 0 });
    fireEvent.click(screen.getByText('type a version'));
    fireEvent.click(screen.getByText(save));
    await waitFor(() => expect(state.saved).toEqual([{ latest_version: '2.0.0' }]));
  });
});

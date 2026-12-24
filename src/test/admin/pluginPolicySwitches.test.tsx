/**
 * Super Admin → Plugins → one plugin: its policy is stored whole, so a switch
 * changes the policy as it is now. Two switches in a row, or one flipped by
 * somebody else meanwhile, never put an earlier one back.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const srv = vi.hoisted(() => ({ policy: {} as Record<string, unknown>, /** Reads made after a save wait for it. */ holdAfterSave: null as Promise<void> | null, hold: null as Promise<void> | null }));

vi.mock('@/lib/plugins-api', () => ({
  adminPluginsApi: {
    list: vi.fn(async () => {
      const policy = structuredClone(srv.policy);
      await srv.hold;
      return { items: [{ id: 'whmcs', version: '1', category: 'commerce', rolloutStatus: 'public', supportsAI: true, enabled: true, policy }] };
    }),
    update: vi.fn(async (_id: string, patch: { policy: Record<string, unknown> }) => { srv.policy = patch.policy; srv.hold = srv.holdAfterSave; return { state: {} }; }),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => key, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/components/plugins/ChannelsRuntimePanel', () => ({ ChannelsRuntimePanel: () => null }));
vi.mock('@/components/plugins/PluginLogsTable', () => ({ PluginLogsTable: () => null }));

const AdminPluginDetailPage = (await import('@/pages/admin/PluginDetailPage')).default;
const { WHMCS_CONNECTION_PERMISSIONS } = await import('../../../shared/commerce/whmcs');
const [first, second] = WHMCS_CONNECTION_PERMISSIONS;

const open = async () => {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/admin/plugins/whmcs']}>
        <Routes><Route path="/admin/plugins/:pluginId" element={<AdminPluginDetailPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  await screen.findByLabelText(`plugins.whmcs.permissions.${first}`);
};
const section = (name: string) => screen.getByLabelText(`plugins.whmcs.permissions.${name}`);

beforeEach(() => { srv.policy = { aiEnabled: false }; srv.hold = null; srv.holdAfterSave = null; });

describe("a plugin's policy", () => {
  it('stays closed to a second switch until the page shows the first', async () => {
    await open();
    let release = () => undefined as void;
    srv.holdAfterSave = new Promise((resolve) => { release = resolve; });
    fireEvent.click(section(first));
    await waitFor(() => expect(srv.policy).toMatchObject({ whmcsSections: { [first]: false } }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(section(second)).toBeDisabled();
    release();
    await waitFor(() => expect(section(second)).toBeEnabled());
    expect(section(first)).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(section(second));
    await waitFor(() => expect(srv.policy).toEqual({ aiEnabled: false, whmcsSections: { [first]: false, [second]: false } }));
  });

  it("keeps what somebody else changed since the page was read", async () => {
    await open();
    srv.policy = { aiEnabled: false, autoUpdateEnabled: false, whmcsSections: { [second]: false } };
    fireEvent.click(section(first));
    await waitFor(() => expect(srv.policy).toEqual({ aiEnabled: false, autoUpdateEnabled: false, whmcsSections: { [first]: false, [second]: false } }));
  });
});

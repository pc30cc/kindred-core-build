/**
 * Super Admin → the desktop apps' and the iPhone app's pages: a delete or a
 * tick the server did not take says so, and the push warning of the iPhone's
 * Capabilities reads the iPhone's own credentials (APNs), as its Overview and
 * checklist do, not the Android app's Firebase ones.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MobileAppPayload, MobileAppSettings, ReadinessCheck, ReadinessSummary } from '@/hooks/useMobileApp';

const toasts = vi.hoisted(() => [] as Array<{ title?: string; description?: string; variant?: string }>);
const campaign = vi.hoisted(() => ({
  id: 'c1', kind: 'ad', name: 'Autumn', placements: ['inbox_list'], target_plans: [], platforms: [], text: {}, image_url: null,
  cta_url: null, severity: 'info', dismissible: true, priority: 0, active: true, starts_at: null, ends_at: null,
}));

vi.mock('@/hooks/useAdmin', async (original) => ({
  ...(await original<typeof import('@/hooks/useAdmin')>()),
  adminFetch: vi.fn(async (path: string, options?: RequestInit) => {
    if (options?.method) throw new Error('HTTP 503');
    if (path.includes('/campaigns')) return { campaigns: [campaign] };
    if (path.includes('/live')) {
      return {
        live: { online: 1, users: 1, workspaces: 1, versions: {}, locales: {}, plans: {} },
        broadcasts: [{ id: 'b1', title: 'Hello', body: '', severity: 'info', url: null, platforms: [], createdAt: '2026-12-01T00:00:00Z' }],
      };
    }
    return { plans: [] };
  }),
}));
vi.mock('@/hooks/use-toast', () => ({ toast: (t: { title?: string }) => toasts.push(t) }));
vi.mock('@/i18n', () => {
  const t = (key: string) => key;
  return { useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }), useI18n: () => ({ t, locale: 'en', dir: 'ltr' }) };
});
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isInternational: false, isIran: true }) }));
vi.mock('@/components/admin/mobile/useIosProjectText', () => ({ useIosProjectText: () => ({}) }));

const { DesktopCampaignsTab } = await import('@/components/admin/desktop/DesktopCampaignsTab');
const { DesktopLiveTab } = await import('@/components/admin/desktop/DesktopLiveTab');
const { MobileAppStoreTab } = await import('@/components/admin/mobile/MobileAppStoreTab');
const { MobileCapabilitiesTab } = await import('@/components/admin/mobile/MobileCapabilitiesTab');

const show = (page: ReactNode) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{page}</QueryClientProvider>,
);
const trash = (container: HTMLElement) => fireEvent.click(container.querySelector('button.text-destructive')!);
const failure = (title: string) => waitFor(() => expect(toasts).toEqual([{ title, description: 'HTTP 503', variant: 'destructive' }]));

beforeEach(() => { toasts.length = 0; });

describe('a write the server did not take', () => {
  it('an ad that was not deleted', async () => {
    const { container } = show(<DesktopCampaignsTab />);
    await screen.findByText('Autumn');
    trash(container);
    const dialog = await screen.findByRole('alertdialog');
    fireEvent.click(dialog.querySelector('button.bg-destructive')!);
    await failure('admin.desktopApp.common.deleteFailed');
  });

  it('a broadcast that was not deleted', async () => {
    const { container } = show(<DesktopLiveTab />);
    await screen.findByText('Hello');
    trash(container);
    await failure('admin.desktopApp.common.deleteFailed');
  });

  it('a requirement that was not marked as done', async () => {
    const checks = [{ id: 'minimumFunctionality', group: 'compliance', severity: 'warning', status: 'manual', acknowledgeable: true }] as ReadinessCheck[];
    show(<MobileAppStoreTab checks={checks} summary={{ blockers: 0, submittable: true } as ReadinessSummary} settings={{ checklist: {} } as MobileAppSettings} />);
    fireEvent.click(screen.getByText(/minimumFunctionality\.title/).closest('button')!);
    fireEvent.click(await screen.findByText(/acknowledge|markDone/i));
    await failure('admin.mobileApp.common.saveFailed');
  });
});

describe("the iPhone's push warning", () => {
  const warning = 'admin.mobileApp.capabilities.pushNotConfigured';
  const tab = (apns: { configured: boolean; environment: 'production' | 'sandbox' | null }, pushConfigured: boolean) => show(
    <MobileCapabilitiesTab
      draft={{ cap_push_notifications: true } as MobileAppSettings}
      set={() => undefined}
      environment={{ apns, pushConfigured } as MobileAppPayload['environment']}
    />,
  );
  it.each([
    ['APNs in production, no Firebase', { configured: true, environment: 'production' as const }, false, false],
    ['no APNs key, Firebase set', { configured: false, environment: null }, true, true],
    ['APNs on the sandbox, Firebase set', { configured: true, environment: 'sandbox' as const }, true, true],
  ])('%s', (_name, apns, firebase, warned) => {
    tab(apns, firebase);
    expect(Boolean(screen.queryByText(warning))).toBe(warned);
  });
});

describe("an ad's priority", () => {
  it('stays as it is typed, its minus sign first', async () => {
    const { container } = show(<DesktopCampaignsTab />);
    await screen.findByText('Autumn');
    fireEvent.click(container.querySelector('svg.lucide-pencil')!.closest('button')!);
    const field = (await screen.findByText('admin.desktopApp.campaigns.priority')).parentElement!.querySelector('input')!;
    // A number field reports a lone minus sign as an empty value.
    fireEvent.change(field, { target: { value: '' } });
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: '-5' } });
    fireEvent.blur(field);
    expect(field.value).toBe('-5');
    fireEvent.change(field, { target: { value: '500' } });
    fireEvent.blur(field);
    expect(field.value).toBe('100');
  });
});

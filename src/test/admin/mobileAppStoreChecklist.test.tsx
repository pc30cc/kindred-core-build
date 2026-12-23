/**
 * Super Admin → Mobile App → App Store: the checklist offers "Mark as done"
 * only where a tick settles the requirement (`acknowledgeable`,
 * server/services/mobileApp/readiness.ts), not on every open one: the App
 * Store record, for one, is settled by its Apple id on the Identity tab.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import type { MobileAppSettings, ReadinessCheck, ReadinessSummary } from '@/hooks/useMobileApp';

const acknowledge = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/useMobileApp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useMobileApp')>()),
  useAcknowledgeRequirement: () => ({ mutate: acknowledge, isPending: false }),
}));
vi.mock('@/components/admin/mobile/useIosProjectText', () => ({ useIosProjectText: () => ({}) }));

const { MobileAppStoreTab } = await import('@/components/admin/mobile/MobileAppStoreTab');

afterEach(cleanup);

describe('the App Store checklist\'s "Mark as done"', () => {
  const summary: ReadinessSummary = { total: 3, passed: 0, failed: 0, manual: 3, blockers: 1, score: 0, submittable: false };
  const checks: ReadinessCheck[] = [
    { id: 'minimumFunctionality', group: 'compliance', severity: 'warning', status: 'manual', acknowledgeable: true },
    { id: 'appStoreConnectRecord', group: 'identity', severity: 'blocker', status: 'manual' },
    { id: 'screenshots', group: 'build', severity: 'blocker', status: 'pass', acknowledgeable: true },
  ];

  it('is offered where a tick settles the requirement, and nowhere else', async () => {
    const settings = { checklist: { screenshots: { done: true } } } as unknown as MobileAppSettings;
    render(<I18nProvider initialLocale="en"><MobileAppStoreTab checks={checks} summary={summary} settings={settings} /></I18nProvider>);
    const open = async (title: string) => fireEvent.click((await screen.findByText(title)).closest('button')!);
    await open('App record exists in App Store Connect');
    expect(screen.queryByRole('button', { name: 'Mark as done' })).toBeNull();
    await open('More than a repackaged website');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as done' }));
    expect(acknowledge).toHaveBeenCalledWith({ key: 'minimumFunctionality', done: true });
    await open('Store screenshots uploaded');
    fireEvent.click(await screen.findByRole('button', { name: 'Mark as not done' }));
    expect(acknowledge).toHaveBeenLastCalledWith({ key: 'screenshots', done: false });
  });
});

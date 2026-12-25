/**
 * Super Admin → Mobile App: its eleven tabs are saved as one, so a value the
 * server refuses (server/routes/adminMobileApp.ts) has to be visible where it
 * was typed: the bounded numbers and the links turn red.
 */
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import type { MobileAppSettings } from '@/hooks/useMobileApp';

vi.mock('@/hooks/useMobileApp', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useMobileApp')>()),
  useAppReviewAccount: () => ({ data: undefined, isLoading: false }),
  useSeedAppReviewAccount: () => ({ mutate: () => {}, isPending: false }),
  useSetAppReviewEnabled: () => ({ mutate: () => {}, isPending: false }),
}));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran' }) }));

const { MobilePromotionsTab } = await import('@/components/admin/mobile/MobilePromotionsTab');
const { IosInAppTab } = await import('@/components/admin/mobile/IosInAppTab');
const { MobileIdentityTab } = await import('@/components/admin/mobile/MobileIdentityTab');
const { MobileReviewTab } = await import('@/components/admin/mobile/MobileReviewTab');
const { MOBILE_APP_DEFAULTS } = await import('../../../server/services/mobileApp/settings');

afterEach(cleanup);

type Tab = (props: { draft: MobileAppSettings; set: () => void }) => ReactNode;

/** Whether the field holding each value is red. */
async function red(Component: Tab, patch: Record<string, unknown>) {
  const draft = { ...(MOBILE_APP_DEFAULTS as unknown as MobileAppSettings), ...patch } as MobileAppSettings;
  render(<I18nProvider initialLocale="en"><Component draft={draft} set={() => {}} /></I18nProvider>);
  await waitFor(() => expect(document.querySelector('input')).not.toBeNull());
  const answer = Object.fromEntries(Object.entries(patch).map(([key, value]) => {
    const field = screen.getByDisplayValue(String(value));
    return [key, field.className.includes('border-destructive')];
  }));
  cleanup();
  return answer;
}

describe('a value the server would refuse is red where it was typed', () => {
  it('the pacing of promotions', async () => {
    expect(await red(MobilePromotionsTab, { ads_min_interval_minutes: 10_081, ads_max_per_day: 21, ads_start_after_launches: 51 }))
      .toEqual({ ads_min_interval_minutes: true, ads_max_per_day: true, ads_start_after_launches: true });
    expect(await red(MobilePromotionsTab, { ads_min_interval_minutes: 10_080, ads_max_per_day: 20, ads_start_after_launches: 50 }))
      .toEqual({ ads_min_interval_minutes: false, ads_max_per_day: false, ads_start_after_launches: false });
    expect(await red(MobilePromotionsTab, { ads_min_interval_minutes: -1, ads_max_per_day: 2.5 }))
      .toEqual({ ads_min_interval_minutes: true, ads_max_per_day: true });
  }, 15_000);

  it('the in-app support link: a page, an e-mail or a phone number', async () => {
    expect(await red(IosInAppTab, { ios_app_support_url: 't.me/support' })).toEqual({ ios_app_support_url: true });
    for (const link of ['https://t.me/support', 'mailto:help@example.com', 'tel:+15550100']) {
      expect(await red(IosInAppTab, { ios_app_support_url: link })).toEqual({ ios_app_support_url: false });
    }
  }, 15_000);

  it('the store links and the account deletion page: https only', async () => {
    const links = ['support_url', 'marketing_url', 'privacy_policy_url', 'terms_url'];
    const all = (scheme: string) => Object.fromEntries(links.map((key) => [key, `${scheme}example.com/${key}`]));
    expect(await red(MobileIdentityTab, all('http://'))).toEqual(Object.fromEntries(links.map((key) => [key, true])));
    expect(await red(MobileIdentityTab, all('https://'))).toEqual(Object.fromEntries(links.map((key) => [key, false])));
    expect(await red(MobileReviewTab, { account_deletion_url: 'example.com/delete' })).toEqual({ account_deletion_url: true });
    expect(await red(MobileReviewTab, { account_deletion_url: 'https://example.com/delete' })).toEqual({ account_deletion_url: false });
  }, 15_000);

  it('the link and the picture of a promotion: https, and a bare domain is completed when it is left', async () => {
    const show = (cta_url: string) => {
      const set = vi.fn();
      const draft = { ...(MOBILE_APP_DEFAULTS as unknown as MobileAppSettings), ads_banner: { cta_url } } as MobileAppSettings;
      render(<I18nProvider initialLocale="en"><MobilePromotionsTab draft={draft} set={set} /></I18nProvider>);
      return set;
    };
    show('http://example.com/pricing');
    expect((await screen.findByDisplayValue('http://example.com/pricing')).className).toContain('border-destructive');
    cleanup();
    const set = show('example.com/pricing');
    const field = await screen.findByDisplayValue('example.com/pricing');
    expect(field.className).not.toContain('border-destructive');
    fireEvent.blur(field);
    expect(set).toHaveBeenCalledWith({ ads_banner: { cta_url: 'https://example.com/pricing' } });
  }, 15_000);
});

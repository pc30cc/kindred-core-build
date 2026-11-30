/**
 * Super Admin → Plans (migration 305): each plan card shows the pricing-page
 * tab its plan is in (Human support / Human + AI) and a star that puts the
 * «پیشنهادی» / Most popular badge on or off at once (PUT is_popular); the
 * plan editor has the tab and the badge too, and saves both.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const base = {
  description: '',
  is_free: false,
  is_active: true,
  is_hidden: false,
  trial_days: 0,
  default_currency: 'USD',
  prices: { USD: { monthly: 2900, yearly: 29000 } },
  entitlements: {},
  limits: {},
  localized: {},
};
const PLANS = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const updatePlan = vi.hoisted(() => vi.fn());

vi.mock('@/hooks/usePlans', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useAdminPlans: () => ({ data: PLANS, isLoading: false }),
    useAdminSubscriptions: () => ({ data: [] }),
    useCreatePlan: mutation,
    useUpdatePlan: () => ({ mutateAsync: updatePlan, isPending: false }),
    useDeletePlan: mutation,
    useAssignPlan: mutation,
    useRevokePlan: mutation,
  };
});
vi.mock('@/hooks/useAdmin', () => ({ useAdminWorkspaces: () => ({ data: [] }) }));
vi.mock('@/hooks/useEntitlements', () => {
  const idle = () => ({ data: null, loading: false, error: null, reload: () => {} });
  return {
    useCapabilityCatalog: () => ({ capabilities: [], loading: false, error: null }),
    useWorkspaceEffectiveEntitlements: idle,
    useEntitlementDiagnostics: idle,
  };
});
vi.mock('@/lib/entitlements-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/entitlements-api')>()),
  validatePlanPayload: async () => ({ issues: [] }),
}));
vi.mock('@/lib/platformPublicConfig', () => ({
  usePlatformPublicConfig: () => ({ data: undefined }),
  fetchPlatformPublicConfig: async () => ({
    branding: null,
    localized: [],
    region: { region_mode: 'multi', active_locales: ['en'], default_locale: 'en' },
    realtime: null,
  }),
}));

import AdminPlansPage from '@/pages/admin/PlansPage';
import { __resetEditionForTests } from '@/lib/edition';

function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter>
          <AdminPlansPage />
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

describe('Super Admin plan cards: pricing-page tab and badge', () => {
  beforeAll(() => {
    globalThis.ResizeObserver ??= class {
      observe() {}
      unobserve() {}
      disconnect() {}
    } as unknown as typeof ResizeObserver;
  });
  beforeEach(() => {
    updatePlan.mockReset().mockResolvedValue({});
    localStorage.clear();
    __resetEditionForTests();
    PLANS.length = 0;
    PLANS.push(
      { ...base, id: 'plan-basic', name: 'Basic', slug: 'basic', sort_order: 1 },
      { ...base, id: 'plan-ai', name: 'AI', slug: 'ai', sort_order: 2, pricing_group: 'human_ai', is_popular: true },
    );
  });

  it('shows each plan\'s tab (none stored: Human support) and the badge on the popular one', async () => {
    renderPage();
    await screen.findByText(en.admin.plans.title);
    expect(screen.getByTestId('plan-group-basic').textContent).toBe(en.admin.plans.pricingGroup.human);
    expect(screen.getByTestId('plan-group-ai').textContent).toBe(en.admin.plans.pricingGroup.human_ai);
    expect(screen.getAllByText(en.admin.plans.popular.on)).toHaveLength(1);
    expect(screen.getByTestId('plan-popular-toggle-ai').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('plan-popular-toggle-basic').getAttribute('aria-pressed')).toBe('false');
  });

  it('the star saves the badge alone, on and off', async () => {
    renderPage();
    await screen.findByText(en.admin.plans.title);
    // A toggle button keeps one name; aria-pressed alone carries on/off.
    const basic = screen.getByRole('button', { name: `${en.admin.plans.popular.label}: Basic` });
    const ai = screen.getByRole('button', { name: `${en.admin.plans.popular.label}: AI` });
    expect(basic.getAttribute('aria-pressed')).toBe('false');
    expect(ai.getAttribute('aria-pressed')).toBe('true');
    expect(basic.getAttribute('title')).toBe(en.admin.plans.popular.mark);
    expect(ai.getAttribute('title')).toBe(en.admin.plans.popular.unmark);
    fireEvent.click(basic);
    await waitFor(() => expect(updatePlan).toHaveBeenCalledWith({ planId: 'plan-basic', is_popular: true }));
    fireEvent.click(ai);
    await waitFor(() => expect(updatePlan).toHaveBeenCalledWith({ planId: 'plan-ai', is_popular: false }));
  });

  it('the editor keeps the stored tab and saves the badge switch', async () => {
    renderPage();
    await screen.findByText(en.admin.plans.title);
    const edits = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].filter(
      (b) => !b.textContent?.trim(),
    );
    fireEvent.click(edits[1]);
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText(en.admin.plans.pricingGroup.label)).toBeTruthy();
    expect(within(dialog).getByTestId('plan-pricing-group').textContent).toContain(en.admin.plans.pricingGroup.human_ai);
    const popular = within(dialog).getByTestId('plan-is-popular');
    expect(popular.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(popular);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.updatePlan }));
    await waitFor(() => expect(updatePlan).toHaveBeenCalledTimes(1));
    expect(updatePlan.mock.calls[0][0]).toMatchObject({ planId: 'plan-ai', pricing_group: 'human_ai', is_popular: false });
  });

  it('the labels exist in Persian and Turkish', () => {
    expect(fa.admin.plans.pricingGroup).toMatchObject({ label: 'تب صفحهٔ قیمت', human: 'پشتیبانی انسانی', human_ai: 'انسان + هوش مصنوعی' });
    expect(fa.admin.plans.popular.on).toBe('پیشنهادی');
    expect(tr.admin.plans.pricingGroup).toMatchObject({ human: 'İnsan desteği', human_ai: 'İnsan + Yapay Zekâ' });
    for (const messages of [fa, tr]) {
      expect(Object.keys(messages.admin.plans.pricingGroup).sort()).toEqual(Object.keys(en.admin.plans.pricingGroup).sort());
      expect(Object.keys(messages.admin.plans.popular).sort()).toEqual(Object.keys(en.admin.plans.popular).sort());
      expect(Object.keys(messages.billing.account.picker.groups).sort()).toEqual(Object.keys(en.billing.account.picker.groups).sort());
    }
  });
});

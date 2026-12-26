/**
 * The home cards are a plan feature (`widget_home_cards`), turned on by hand
 * for the plans that have them (docs/visitor-widget/P2C.md §7): off unless a
 * plan says so, a switch of the plan editor like any other, and one that
 * changes nothing else of the plan's features.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import { capabilityGroupLabel, capabilityLabel } from '@/lib/capability-i18n';
import { listCapabilities, getCapability } from '../../../server/services/billing/capabilityRegistry';
import { resolveEffectiveEntitlements } from '../../../server/services/billing/effectiveEntitlements';

const KEY = 'widget_home_cards';
const PLANS = vi.hoisted(() => [] as Array<Record<string, unknown>>);
const updatePlan = vi.hoisted(() => vi.fn());
const catalog = vi.hoisted(() => ({ capabilities: [] as unknown[] }));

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
    useCapabilityCatalog: () => ({ capabilities: catalog.capabilities, loading: false, error: null }),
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

const { default: AdminPlansPage } = await import('@/pages/admin/PlansPage');
const { __resetEditionForTests } = await import('@/lib/edition');

const SECTION = capabilityGroupLabel('visitor_widget', 'en');
// A plan saved by the editor names every switch; this one has two on.
const stored: Record<string, boolean> = Object.fromEntries(
  listCapabilities().filter((cap) => cap.type !== 'limit' && cap.key !== KEY).map((cap) => [cap.key, cap.key === 'chat' || cap.key === 'widget_appearance']),
);

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  updatePlan.mockReset().mockResolvedValue({});
  localStorage.clear();
  __resetEditionForTests();
  catalog.capabilities = listCapabilities();
  PLANS.length = 0;
  PLANS.push({
    id: 'plan-one', name: 'One', slug: 'one', sort_order: 1, description: '', is_free: false, is_active: true, is_hidden: false,
    trial_days: 0, default_currency: 'USD', prices: { USD: { monthly: 2900, yearly: 29000 } }, entitlements: stored, limits: {}, localized: {},
  });
});
afterEach(cleanup);

describe('widget_home_cards', () => {
  it('is a plan feature, off for a plan that does not carry it', () => {
    expect(getCapability(KEY)).toMatchObject({ type: 'feature', defaultValue: false, planConfigurable: true });
    const of = (entitlements: Record<string, boolean>) =>
      resolveEffectiveEntitlements({ entitlements, planLimits: {}, limitOverrides: null } as never, [], []).features[KEY];
    expect(of(stored)).toEqual({ value: false, source: 'default' });
    expect(of({ [KEY]: true })).toEqual({ value: true, source: 'plan' });
  });

  it('turned on in the plan editor, it is saved and the plan\'s other features stay as they were', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminPlansPage /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    await screen.findByText(en.admin.plans.title);
    const edit = [...document.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')].filter((b) => !b.textContent?.trim())[0];
    fireEvent.click(edit);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getAllByRole('button').find((b) => b.textContent?.startsWith(SECTION))!);
    let at: HTMLElement | null = within(dialog).getByText(capabilityLabel(KEY, 'en'));
    while (at && !at.querySelector('[role="switch"]')) at = at.parentElement;
    const toggle = at!.querySelector<HTMLButtonElement>('[role="switch"]')!;
    expect(toggle.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(toggle);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.plans.form.updatePlan }));
    await waitFor(() => expect(updatePlan).toHaveBeenCalledTimes(1));
    expect(updatePlan.mock.calls[0][0].entitlements).toEqual({ ...stored, [KEY]: true });
  });
});

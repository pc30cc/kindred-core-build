/**
 * The billing page's plan picker (migration 305): the plans come in two tabs,
 * Human support and Human + AI, only while both have a plan sold here (else
 * one list, as before); it opens on the tab of the workspace's plan (else
 * Human support), and the plans the Super Admin marked wear the Most popular
 * badge.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';

const i18n = vi.hoisted(() => ({
  t: (k: string, vars?: Record<string, string>) => (vars ? `${k} ${JSON.stringify(vars)}` : k),
}));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: i18n.t, locale: 'en', dir: 'ltr' }),
}));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const openPaddle = vi.fn();
vi.mock('@/lib/paddleCheckout', () => ({ openPaddleCheckout: (...a: unknown[]) => openPaddle(...a) }));
vi.mock('@/lib/edition', async (orig) => ({ ...(await orig<object>()), currentEdition: () => 'international' }));

const api = {
  view: vi.fn(),
  ledger: vi.fn(),
  receipt: vi.fn(),
  saveProfile: vi.fn(),
  topup: vi.fn(),
  verify: vi.fn(),
  payment: vi.fn(),
  plans: vi.fn(),
  quote: vi.fn(),
  buyPlan: vi.fn(),
  renew: vi.fn(),
  upgrade: vi.fn(),
  change: vi.fn(),
  setAutoRenew: vi.fn(),
  checkout: vi.fn(),
  chargeCardUpgrade: vi.fn(),
  ai: vi.fn(),
  updateCard: vi.fn(),
  removeCard: vi.fn(),
};
vi.mock('@/lib/accountBillingApi', async (orig) => ({
  ...(await orig<typeof import('@/lib/accountBillingApi')>()),
  accountBillingApi: api,
}));

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const AccountBillingPage = (await import('@/pages/app/billing/account/AccountBillingPage')).default;
const { defaultPlanGroup, planGroupsShown } = await import('@/pages/app/billing/account/accountUi');

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const PERIOD_END = inDays(20);

const CARD = {
  id: 'card-1', provider: 'paddle', status: 'active' as 'active' | 'past_due',
  brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2031,
  auto_renew: true, next_charge_at: inDays(19), next_charge_minor: 2900,
  next_charge_plan: { plan_id: 'pro', name: 'Pro', localized: {} }, next_charge_interval: 'monthly',
  scheduled_cancel_at: null, last_failure: null as null | { at: string; code: string | null },
  frozen_until: null as string | null, expires_before_next_charge: false, chargeable: true,
};

const VIEW = {
  edition: 'international',
  currency: 'USD',
  balance_minor: 1000,
  auto_renew: true,
  billing_profile: {},
  vat_percent: null as number | null,
  plan: {
    plan_id: 'pro', slug: 'pro', name: 'Pro', localized: {}, is_free: false, status: 'active',
    billing_interval: 'monthly', current_period_start: inDays(-10), current_period_end: PERIOD_END, trial_end: null,
  },
  has_account: true,
  can_manage: true,
  gateways: [{ provider_name: 'paddle', display_name: { en: 'Card (Paddle)' }, is_test: false }],
  paid_period: { plan_id: 'pro', billing_interval: 'monthly', current_period_start: inDays(-10), current_period_end: PERIOD_END },
  scheduled_plan: null,
  scheduled_interval: null,
  next_period_prepaid_minor: null,
  renewal: { plan_id: 'pro', name: 'Pro', localized: {}, billing_interval: 'monthly', price_minor: 2900 },
  lapsed: null,
  days_left: 20,
  card: CARD as typeof CARD | null,
  card_available: true,
  card_providers: ['paddle'],
};

const PLANS = [
  { id: 'free', slug: 'free', name: 'Free', description: null, localized: {}, is_free: true, sort_order: 0, limits: {}, entitlements: {}, price_monthly_minor: 0, price_yearly_minor: 0 },
  { id: 'pro', slug: 'pro', name: 'Pro', description: null, localized: {}, is_free: false, sort_order: 1, limits: {}, entitlements: {}, price_monthly_minor: 2900, price_yearly_minor: 29000 },
  { id: 'biz', slug: 'biz', name: 'Business', description: null, localized: {}, is_free: false, sort_order: 2, limits: {}, entitlements: {}, price_monthly_minor: 9900, price_yearly_minor: null },
];


function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/acme/billing']}>
      <Routes>
        <Route path="/:slug/billing" element={<AccountBillingPage workspaceId="ws-1" slug="acme" />} />
      </Routes>
    </MemoryRouter>,
  );
}

async function openPicker() {
  renderPage();
  fireEvent.click(await screen.findByText('billing.account.plan.change'));
  return screen.findByRole('dialog');
}

const shown = (dialog: HTMLElement) =>
  [...dialog.querySelectorAll('[data-testid^="plan-option-"]')]
    .filter((n) => !n.closest('[hidden]'))
    .map((n) => n.getAttribute('data-testid')!.replace('plan-option-', ''));

beforeEach(() => {
  window.sessionStorage.clear();
  for (const fn of Object.values(api)) fn.mockReset();
  api.view.mockResolvedValue(VIEW);
  api.ledger.mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 });
  api.quote.mockReturnValue(new Promise(() => {}));
});

describe('the plan picker\'s tabs', () => {
  it('one list with no tabs while every plan is in one tab (or the server sends none)', async () => {
    api.plans.mockResolvedValue({ currency: 'USD', plans: PLANS });
    const dialog = await openPicker();
    await within(dialog).findByTestId('plan-option-biz');
    expect(within(dialog).queryByRole('tablist')).toBeNull();
    expect(shown(dialog)).toEqual(['free', 'pro', 'biz']);
  });

  it('two tabs once both have a plan; it opens on the tab of the workspace\'s plan', async () => {
    api.plans.mockResolvedValue({
      currency: 'USD',
      plans: PLANS.map((p) => (p.id === 'pro' ? { ...p, pricing_group: 'human_ai' } : { ...p, pricing_group: 'human' })),
    });
    const dialog = await openPicker();
    const tabs = await within(dialog).findAllByRole('tab');
    expect(tabs.map((t) => t.textContent)).toEqual(['billing.account.picker.groups.human', 'billing.account.picker.groups.human_ai']);
    expect(within(dialog).getByRole('tablist').getAttribute('aria-label')).toBe('billing.account.picker.groups.label');
    expect(tabs[1].getAttribute('aria-selected')).toBe('true');
    expect(shown(dialog)).toEqual(['pro']);

    fireEvent.mouseDown(tabs[0], { button: 0 });
    expect(within(dialog).getByTestId('plan-group-tab-human').getAttribute('aria-selected')).toBe('true');
    expect(shown(dialog)).toEqual(['free', 'biz']);
  });

  it('brings the amount of a chosen plan into view, and only then', async () => {
    const seen: Array<string | undefined> = [];
    const before = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (this: HTMLElement) { seen.push(this.dataset.testid); };
    try {
      api.quote.mockResolvedValue({
        kind: 'scheduled', plan_id: 'free', billing_interval: 'monthly', price_minor: 0, period_price_minor: 0, credit_minor: 0,
        balance_minor: 1000, net_minor: 0, lock_report: null,
      });
      api.plans.mockResolvedValue({ currency: 'USD', plans: PLANS });
      const dialog = await openPicker();
      await waitFor(() => expect(shown(dialog)).toContain('free'));
      expect(seen).not.toContain('plan-quote');
      fireEvent.click(within(within(dialog).getByTestId('plan-option-free')).getByRole('button', { name: /picker.select/ }));
      await waitFor(() => expect(seen).toContain('plan-quote'));
    } finally {
      Element.prototype.scrollIntoView = before;
    }
  });

  it('from the AI card of a plan without AI, opens on the Human + AI tab', async () => {
    api.ai.mockResolvedValue({
      mode: 'ENFORCED', currency: 'USD', rate_available: true, plan_has_ai: false, packs: [], sellable: false, reason: 'plan',
      wallet: { available: 0, reserved: 0, plan_remaining: 0, purchased_remaining: 0 },
      display: { available_minor: 0, plan_remaining_minor: 0, purchased_remaining_minor: 0 }, plan_expires_at: null,
    });
    api.plans.mockResolvedValue({
      currency: 'USD',
      plans: PLANS.map((p) => (p.id === 'biz' ? { ...p, pricing_group: 'human_ai' } : p)),
    });
    renderPage();
    fireEvent.click(await screen.findByTestId('ai-see-plans'));
    const dialog = await screen.findByRole('dialog');
    await waitFor(() => expect(within(dialog).getByTestId('plan-group-tab-human_ai')).toHaveAttribute('data-state', 'active'));
    expect(within(dialog).getByTestId('plan-option-biz')).toBeInTheDocument();
    // The page's own button opens where it did before.
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('billing.account.plan.change'));
    const again = await screen.findByRole('dialog');
    await waitFor(() => expect(within(again).getByTestId('plan-group-tab-human')).toHaveAttribute('data-state', 'active'));
  });

  it('shows the Most popular badge on the plans the Super Admin marked', async () => {
    api.plans.mockResolvedValue({
      currency: 'USD',
      plans: PLANS.map((p) => (p.id === 'biz' ? { ...p, is_popular: true } : p)),
    });
    const dialog = await openPicker();
    await within(dialog).findByTestId('plan-option-biz');
    expect(within(dialog).getByTestId('plan-popular-biz').textContent).toBe('billing.account.picker.popular');
    expect(within(dialog).queryByTestId('plan-popular-pro')).toBeNull();
  });
});

describe('defaultPlanGroup and planGroupsShown', () => {
  const plans = [
    { id: 'a', pricing_group: 'human' },
    { id: 'b', pricing_group: 'human_ai' },
    { id: 'c' },
  ];
  it('the preselected plan first, then the current plan, else Human support', () => {
    expect(defaultPlanGroup(plans, ['b', 'a'])).toBe('human_ai');
    expect(defaultPlanGroup(plans, [null, 'b'])).toBe('human_ai');
    expect(defaultPlanGroup(plans, ['gone', 'c'])).toBe('human');
    expect(defaultPlanGroup(plans, [null, null])).toBe('human');
  });
  it('tabs only while both have a plan', () => {
    expect(planGroupsShown(plans)).toBe(true);
    expect(planGroupsShown([{ pricing_group: 'human_ai' }])).toBe(false);
    expect(planGroupsShown([{}, { pricing_group: 'other' }])).toBe(false);
    expect(planGroupsShown([])).toBe(false);
  });
});

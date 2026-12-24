/**
 * Super Admin → Plans → Assign plan: the form shows what the workspace runs
 * now and when the new period ends, takes a length and an end date of its
 * own, and asks before it cuts a running period or replaces a paid one. It
 * sends what it asked about, and asks again when another plan runs by then.
 */
import type { ReactNode } from 'react';
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const WS = '11111111-1111-4111-8111-111111111111';
const DAY = 86_400_000;
const inDays = (n: number) => new Date(Date.now() + n * DAY).toISOString();

const m = vi.hoisted(() => ({
  assign: vi.fn(),
  revoke: vi.fn(),
  refetch: vi.fn(),
  subscriptions: { data: [] as unknown[] | undefined, isError: false },
}));

const plan = (id: string, name: string, is_free = false) => ({
  id, name, slug: id, description: '', is_free, is_active: true, is_hidden: false, sort_order: 1, trial_days: 0,
  default_currency: 'USD', prices: {}, entitlements: {}, limits: {}, localized: { en: { name, description: '' } },
});

vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));
vi.mock('@/hooks/usePlans', () => {
  const mutation = () => ({ mutateAsync: vi.fn(), isPending: false });
  return {
    useAdminPlans: () => ({ data: [plan('p-free', 'Free', true), plan('p-pro', 'Pro'), plan('p-biz', 'Business')], isLoading: false }),
    isSubscriptionChanged: (e: unknown) => e instanceof Error && e.message === 'SUBSCRIPTION_CHANGED',
    useAdminSubscriptions: () => ({ ...m.subscriptions, refetch: m.refetch }),
    useCreatePlan: mutation,
    useUpdatePlan: mutation,
    useDeletePlan: mutation,
    useAssignPlan: () => ({ mutateAsync: m.assign, isPending: false }),
    useRevokePlan: () => ({ mutateAsync: m.revoke, isPending: false }),
  };
});
vi.mock('@/hooks/useAdmin', () => ({ useAdminWorkspaces: () => ({ data: [{ id: WS, name: 'Aa', slug: 'aa' }], isLoading: false }) }));
vi.mock('@/hooks/useEntitlements', () => {
  const idle = { data: null, loading: false, error: null, reload: () => {} };
  return {
    useCapabilityCatalog: () => ({ capabilities: [], loading: false, error: null }),
    useWorkspaceEffectiveEntitlements: () => idle,
    useEntitlementDiagnostics: () => idle,
  };
});
vi.mock('@/lib/platformPublicConfig', () => ({
  usePlatformPublicConfig: () => ({ data: undefined }),
  fetchPlatformPublicConfig: async () => ({ branding: null, localized: [], region: { region_mode: 'multi', active_locales: ['en'], default_locale: 'en' }, realtime: null }),
}));
// Native <select>s in place of Radix's, which jsdom cannot open.
vi.mock('@/components/ui/select', () => ({
  Select: ({ value, onValueChange, children }: { value: string; onValueChange: (v: string) => void; children: ReactNode }) => (
    <select data-testid="select" value={value} onChange={(e) => onValueChange(e.target.value)}>
      <option value="" />
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ value, children }: { value: string; children: ReactNode }) => <option value={value}>{children}</option>,
}));

import AdminPlansPage from '@/pages/admin/PlansPage';
import { endsEarlier, runningPeriod } from '@/pages/admin/assignPlanExpiry';
import type { SubscriptionRow } from '@/hooks/usePlans';
import { subscriptionMark } from '../../../shared/planAssignment';
import { __resetEditionForTests } from '@/lib/edition';

const a = en.admin.plans.assign;
const shown = (iso: string) => new Date(iso).toLocaleDateString('en');
const fill = (text: string, vars: Record<string, string>) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k]);
const subscription = (over: Partial<SubscriptionRow>): SubscriptionRow => ({
  id: 's1', workspace_id: WS, plan_id: 'p-pro', status: 'active', current_period_end: inDays(200),
  metadata: { source: 'simple_billing', change: 'admin_assign' }, billing_plans: null, ...over,
});

function openForm() {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[`/?tab=assign&workspace=${WS}`]}><AdminPlansPage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  const [, planSelect, intervalSelect] = screen.getAllByTestId('select') as HTMLSelectElement[];
  fireEvent.change(planSelect, { target: { value: 'p-biz' } });
  return { intervalSelect, endsOn: screen.getByLabelText(a.endsOn) };
}
const press = () => fireEvent.click(screen.getByRole('button', { name: a.button }));

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  m.assign.mockReset().mockResolvedValue({});
  m.revoke.mockReset().mockResolvedValue({});
  m.refetch.mockReset();
  m.subscriptions = { data: [], isError: false };
  localStorage.clear();
  __resetEditionForTests();
});

describe('assign plan form', () => {
  it('assigns at once when nothing is cut, for the chosen length', async () => {
    const { intervalSelect } = openForm();
    expect(screen.getByText(a.noneRunning)).toBeInTheDocument();
    fireEvent.change(intervalSelect, { target: { value: 'yearly' } });
    press();
    await waitFor(() => expect(m.assign).toHaveBeenCalledTimes(1));
    expect(m.assign.mock.calls[0][0]).toEqual({ workspaceId: WS, planId: 'p-biz', interval: 'yearly', expiresAt: undefined, seen: 'none' });
  });

  it('shows the running plan and the new end, and sends the end date chosen', async () => {
    const end = inDays(20);
    m.subscriptions.data = [subscription({ current_period_end: end })];
    const { endsOn } = openForm();
    expect(screen.getByText(fill(a.running, { plan: 'Pro', end: shown(end) }))).toBeInTheDocument();
    const day = inDays(90).slice(0, 10);
    fireEvent.change(endsOn, { target: { value: day } });
    expect(screen.getByText(fill(a.newEnd, { end: shown(`${day}T00:00:00.000Z`) }))).toBeInTheDocument();
    press();
    await waitFor(() => expect(m.assign).toHaveBeenCalledTimes(1));
    expect(m.assign.mock.calls[0][0].expiresAt).toBe(`${day}T00:00:00.000Z`);
  });

  it('asks when the new period ends before the running one, and sends nothing until the answer', async () => {
    m.subscriptions.data = [subscription({})];
    openForm();
    press();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(a.confirmTitle);
    expect(dialog).toHaveTextContent(a.confirmEarlier);
    expect(dialog).not.toHaveTextContent(a.confirmPaid);
    expect(m.assign).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(m.assign).toHaveBeenCalledTimes(1));
  });

  it('asks when the running period was paid for, however late the new one ends', async () => {
    m.subscriptions.data = [subscription({ current_period_end: inDays(3), metadata: { source: 'simple_billing', change: 'renewal' } })];
    openForm();
    press();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(a.confirmPaid);
    expect(dialog).not.toHaveTextContent(a.confirmEarlier);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.cancelAction }));
    expect(m.assign).not.toHaveBeenCalled();
  });

  it('asks when the running plan could not be read', async () => {
    m.subscriptions = { data: undefined, isError: true };
    openForm();
    expect(screen.getByText(a.unknown)).toBeInTheDocument();
    press();
    expect(await screen.findByRole('alertdialog')).toHaveTextContent(a.unknown);
    expect(m.assign).not.toHaveBeenCalled();
  });

  it('a plan bought after the page was read: the list is read again and the question asked with it', async () => {
    const bought = subscription({ current_period_end: inDays(30), metadata: { source: 'simple_billing', change: 'purchase' } });
    m.assign.mockRejectedValueOnce(new Error('SUBSCRIPTION_CHANGED'));
    m.refetch.mockResolvedValue({ isSuccess: true, data: [bought] });
    openForm();
    press();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(a.changed);
    expect(dialog).toHaveTextContent(a.confirmPaid);
    expect(m.assign).toHaveBeenCalledTimes(1);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(m.assign).toHaveBeenCalledTimes(2));
    expect(m.assign.mock.calls.map(([sent]) => sent.seen)).toEqual(['none', subscriptionMark(bought)]);
  });

  it('a list that cannot be read again is said, and the answer then names no subscription', async () => {
    m.assign.mockRejectedValueOnce(new Error('SUBSCRIPTION_CHANGED'));
    m.refetch.mockResolvedValue({ isSuccess: false, data: [] });
    openForm();
    press();
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog).toHaveTextContent(a.unknown);
    fireEvent.click(within(dialog).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(m.assign).toHaveBeenCalledTimes(2));
    expect(m.assign.mock.calls[1][0].seen).toBeUndefined();
  });

  it('a revoke names what it asked about, and asks again about another one', async () => {
    const shownSub = subscription({});
    const bought = subscription({ plan_id: 'p-biz', metadata: { source: 'simple_billing', change: 'upgrade' } });
    m.subscriptions.data = [shownSub];
    m.revoke.mockRejectedValueOnce(new Error('SUBSCRIPTION_CHANGED'));
    m.refetch.mockResolvedValue({ isSuccess: true, data: [bought] });
    openForm();
    fireEvent.mouseDown(screen.getByRole('tab', { name: /Subscriptions/ }));
    fireEvent.click(await screen.findByRole('button', { name: en.admin.plans.revoke }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(screen.getByRole('alertdialog')).toHaveTextContent(a.changed));
    expect(screen.getByRole('alertdialog')).toHaveTextContent(a.confirmPaid);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: en.admin.users.confirmAction }));
    await waitFor(() => expect(m.revoke).toHaveBeenCalledTimes(2));
    expect(m.revoke.mock.calls.map(([sent]) => sent)).toEqual([shownSub, bought].map((s) => ({ workspaceId: WS, seen: subscriptionMark(s) })));
  });

  it('takes no end that has passed', () => {
    const { endsOn } = openForm();
    fireEvent.change(endsOn, { target: { value: inDays(-2).slice(0, 10) } });
    expect(screen.getByText(a.endPassed)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: a.button })).toBeDisabled();
  });
});

describe('the period an assignment replaces', () => {
  const NOW = Date.parse('2026-12-01T00:00:00.000Z');
  const sub = (over: Partial<SubscriptionRow>) => subscription({ current_period_end: '2026-12-31T00:00:00.000Z', ...over });

  it('a running trial counts to its own end and is never paid', () => {
    const running = runningPeriod(sub({ status: 'trialing', trial_end: '2026-12-10T00:00:00.000Z', metadata: { source: 'simple_billing', change: 'purchase' } }), false, NOW);
    expect(running).toEqual({ end: new Date('2026-12-10T00:00:00.000Z'), paid: false });
  });

  it('an ended or closed subscription is no running period', () => {
    expect(runningPeriod(sub({ status: 'expired' }), false, NOW)).toBeNull();
    expect(runningPeriod(sub({ current_period_end: '2026-11-30T00:00:00.000Z' }), false, NOW)).toBeNull();
    expect(runningPeriod(undefined, false, NOW)).toBeNull();
  });

  it('any end cuts a paid plan with none, but not the free one', () => {
    const running = runningPeriod(sub({ current_period_end: null }), false, NOW);
    expect(endsEarlier(running, false, new Date('2027-12-01T00:00:00.000Z'))).toBe(true);
    expect(endsEarlier(running, true, new Date('2027-12-01T00:00:00.000Z'))).toBe(false);
  });
});

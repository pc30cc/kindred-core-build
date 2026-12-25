/**
 * Workspace → Billing (simple billing): the balance, the plan, the history
 * with receipts, the top-up dialog's VAT line (only when VAT is set), and the
 * return from a gateway — confirmed with the server, shown, address cleaned.
 * A payment that saved a card waits for the card to show; the return from
 * changing the card in Paddle waits for Paddle's confirmation.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { act, render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom';

// One `t`, as the provider's: it changes only with the language.
const i18n = vi.hoisted(() => ({
  t: (k: string, vars?: Record<string, string>) => (vars ? `${k} ${JSON.stringify(vars)}` : k),
}));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({
    t: i18n.t,
    locale: 'en',
    dir: 'ltr',
  }),
}));
const admin = { current: false };
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: admin.current }) }));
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
};
vi.mock('@/lib/accountBillingApi', () => ({ accountBillingApi: api }));
const workspace = { current: { id: 'ws-1', slug: 'acme' } };
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: workspace.current, isLoading: false }) }));

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
});

const AccountBillingPage = (await import('@/pages/app/billing/account/AccountBillingPage')).default;
const BillingPage = (await import('@/pages/app/BillingPage')).default;

const VIEW = {
  edition: 'international',
  currency: 'USD',
  balance_minor: 2500,
  auto_renew: false,
  billing_profile: {},
  vat_percent: null as number | null,
  plan: {
    plan_id: 'p1', slug: 'pro', name: 'Pro', localized: {}, is_free: false, status: 'active',
    billing_interval: 'monthly', current_period_start: '2026-10-01T00:00:00Z', current_period_end: '2026-11-01T00:00:00Z', trial_end: null,
  },
  has_account: true,
  can_manage: true,
  gateways: [{ provider_name: 'paddle', display_name: { en: 'Card (Paddle)' }, is_test: false }],
};

const LEDGER = {
  items: [{
    id: 'l1', kind: 'topup', amount_minor: 2500, balance_after: 2500, currency: 'USD', plan_id: null, billing_interval: null,
    period_start: null, period_end: null, payment_id: 'p1', receipt_number: 'RS2026-000001', net_minor: 2500, tax_minor: 0,
    tax_percent: null, buyer: null, seller: null, description: {}, created_at: '2026-10-10T08:00:00Z',
  }],
  total: 1, page: 1, pageSize: 20,
};

function Where() {
  const loc = useLocation();
  return <div data-testid="where">{loc.pathname}{loc.search}</div>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        <Route path="/:slug/billing" element={<><AccountBillingPage workspaceId="ws-1" slug="acme" /><Where /></>} />
      </Routes>
    </MemoryRouter>,
  );
}

beforeEach(() => {
  window.sessionStorage.clear();
  for (const fn of Object.values(api)) fn.mockReset();
  openPaddle.mockReset();
  admin.current = false;
  api.view.mockResolvedValue(VIEW);
  api.ledger.mockResolvedValue(LEDGER);
});

describe('AccountBillingPage', () => {
  it('shows the balance, the plan and the history with its receipt', async () => {
    renderAt('/acme/billing');
    await waitFor(() => expect(screen.getByTestId('account-balance')).toHaveTextContent('$25.00'));
    expect(screen.getByText('Pro')).toBeInTheDocument();
    expect(screen.getByText('billing.account.plan.interval.monthly')).toBeInTheDocument();
    expect(screen.getByText('billing.account.history.kinds.topup')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /RS2026-000001/ });
    expect(link).toHaveAttribute('href', '/acme/billing/receipts/l1');
  });

  it('on a phone each history row is a card whose lines carry the columns\' names', async () => {
    api.ledger.mockResolvedValue({ ...LEDGER, items: [LEDGER.items[0], { ...LEDGER.items[0], id: 'l2', receipt_number: null }], total: 2 });
    renderAt('/acme/billing');
    const table = (await screen.findByRole('link', { name: /RS2026-000001/ })).closest('table')!;
    expect(table).toHaveClass('admin-table-cards');
    expect(table.closest('.table-cards')).not.toBeNull();
    const heads = within(table).getAllByRole('columnheader').map((h) => h.textContent);
    const [, first, second] = within(table).getAllByRole('row');
    const cells = within(first).getAllByRole('cell');
    // The description heads the card; the rest is named as its column is.
    expect(cells.map((c) => (c.hasAttribute('data-primary') ? null : c.dataset.label))).toEqual(heads.map((h, i) => (i === 1 ? null : h)));
    expect(cells[4]).not.toHaveAttribute('data-card-hidden');
    expect(within(second).getAllByRole('cell')[4]).toHaveAttribute('data-card-hidden');
  });

  it('has no VAT line when the edition has none, and opens Paddle with the server checkout', async () => {
    api.topup.mockResolvedValue({
      success: true, paymentId: 'pay1', provider: 'paddle', currency: 'USD', net_minor: 5000, tax_minor: 0, amount_minor: 5000,
      clientCheckout: { provider: 'paddle', transactionId: 'txn_1', clientToken: 'tok', successUrl: 'x' },
    });
    renderAt('/acme/billing');
    fireEvent.click(await screen.findByText('billing.account.balance.topup'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('billing.account.topup.amount'), { target: { value: '50' } });
    expect(within(dialog).queryByText(/billing\.account\.topup\.vat/)).not.toBeInTheDocument();
    expect(within(dialog).getAllByText('$50.00').length).toBeGreaterThan(0);
    // Paddle adds the buyer's own tax on top: said before paying.
    expect(within(dialog).getByText('billing.account.topup.taxAtCheckout')).toBeInTheDocument();
    fireEvent.click(within(dialog).getByText('billing.account.topup.pay'));
    await waitFor(() => expect(api.topup).toHaveBeenCalledWith('ws-1', expect.objectContaining({ amountMinor: 5000, currency: 'USD', providerName: 'paddle' })));
    await waitFor(() => expect(openPaddle).toHaveBeenCalled());
    // The dialog is closed before Paddle's own overlay opens.
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('shows the VAT line and the total when the edition has VAT', async () => {
    api.view.mockResolvedValue({ ...VIEW, vat_percent: 10 });
    renderAt('/acme/billing');
    fireEvent.click(await screen.findByText('billing.account.balance.topup'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('billing.account.topup.amount'), { target: { value: '100' } });
    const vatLabel = within(dialog).getByText(/billing\.account\.topup\.vat/);
    expect(vatLabel.nextElementSibling).toHaveTextContent('$10.00');
    const totalLabel = within(dialog).getByText('billing.account.topup.total');
    expect(totalLabel.nextElementSibling).toHaveTextContent('$110.00');
  });

  it('offers the $1 test top-up to a Super Admin only, and sends it', async () => {
    renderAt('/acme/billing');
    fireEvent.click(await screen.findByText('billing.account.balance.topup'));
    let dialog = await screen.findByRole('dialog');
    expect(dialog.querySelector('[data-admin-test-topup]')).toBeNull();
    fireEvent.change(within(dialog).getByLabelText('billing.account.topup.amount'), { target: { value: '1' } });
    expect(within(dialog).getByText('billing.account.errors.TOPUP_AMOUNT_TOO_SMALL')).toBeInTheDocument();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    admin.current = true;
    api.topup.mockResolvedValue({
      success: true, paymentId: 'pay1', provider: 'paddle', currency: 'USD', net_minor: 100, tax_minor: 0, amount_minor: 100,
      clientCheckout: { provider: 'paddle', transactionId: 'txn_1', clientToken: 'tok', successUrl: 'x' },
    });
    fireEvent.click(screen.getByText('billing.account.balance.topup'));
    dialog = await screen.findByRole('dialog');
    const test = dialog.querySelector('[data-admin-test-topup]') as HTMLElement;
    expect(test).not.toBeNull();
    fireEvent.click(test);
    expect(within(dialog).queryByText(/TOPUP_AMOUNT_TOO_SMALL/)).not.toBeInTheDocument();
    fireEvent.click(within(dialog).getByText('billing.account.topup.pay'));
    await waitFor(() => expect(api.topup).toHaveBeenCalledWith('ws-1', expect.objectContaining({ amountMinor: 100, currency: 'USD' })));
  });

  it('refuses an amount below the minimum before calling the server', async () => {
    renderAt('/acme/billing');
    fireEvent.click(await screen.findByText('billing.account.balance.topup'));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('billing.account.topup.amount'), { target: { value: '1' } });
    expect(within(dialog).getByText('billing.account.errors.TOPUP_AMOUNT_TOO_SMALL')).toBeInTheDocument();
    expect(within(dialog).getByText('billing.account.topup.pay').closest('button')).toBeDisabled();
  });

  it('confirms a return from the gateway, shows it, and cleans the address bar', async () => {
    api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l1', receiptNumber: 'RS2026-000001', balanceMinor: 2500 });
    api.payment.mockResolvedValue({ id: 'pay1', status: 'succeeded', net_minor: 2500, ledger_id: 'l1' });
    renderAt('/acme/billing?payment=pay1&provider=paddle&_ptxn=txn_1');
    await waitFor(() => expect(api.verify).toHaveBeenCalledWith('ws-1', 'pay1', 'paddle', { _ptxn: 'txn_1' }));
    await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.succeeded'));
    expect(screen.getByTestId('payment-result')).toHaveTextContent('$25.00');
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/acme\/billing$/);
    expect(api.verify).toHaveBeenCalledTimes(1);
  });

  it('a return still pending can be checked again, and a reload resumes the check', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.verify.mockResolvedValue({ status: 'pending' });
      api.payment.mockResolvedValue({ id: 'pay3', status: 'pending', net_minor: 5000, ledger_id: null });
      const first = renderAt('/acme/billing?payment=pay3&provider=zarinpal&Authority=A3&Status=OK');
      await waitFor(() => expect(api.verify).toHaveBeenCalledWith('ws-1', 'pay3', 'zarinpal', { Authority: 'A3', Status: 'OK' }));
      for (let i = 0; i < 25; i += 1) await vi.advanceTimersByTimeAsync(3000);
      await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.pending'));
      // The gateway's parameters survived the cleaned address bar.
      expect(JSON.parse(window.sessionStorage.getItem('billing:account-return:ws-1')!)).toMatchObject({ paymentId: 'pay3', params: { Authority: 'A3' } });

      api.verify.mockReset();
      api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l9' });
      api.payment.mockResolvedValue({ id: 'pay3', status: 'succeeded', net_minor: 5000, ledger_id: 'l9' });
      fireEvent.click(screen.getByText('billing.account.result.checkAgain'));
      await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.succeeded'));
      expect(api.verify).toHaveBeenCalledWith('ws-1', 'pay3', 'zarinpal', { Authority: 'A3', Status: 'OK' });
      expect(window.sessionStorage.getItem('billing:account-return:ws-1')).toBeNull();
      first.unmount();

      // A reload with a check still stored resumes it.
      window.sessionStorage.setItem('billing:account-return:ws-1', JSON.stringify({ paymentId: 'pay4', provider: 'zarinpal', params: { Authority: 'A4' } }));
      api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l10' });
      renderAt('/acme/billing');
      await waitFor(() => expect(api.verify).toHaveBeenCalledWith('ws-1', 'pay4', 'zarinpal', { Authority: 'A4' }));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a failed return says nothing was charged', async () => {
    api.verify.mockResolvedValue({ status: 'failed', reason: 'gateway_canceled' });
    renderAt('/acme/billing?payment=pay2&provider=zarinpal&Authority=A1&Status=NOK');
    await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.failed'));
  });

  it('a payment for a renewal says the plan was renewed; one whose renewal could not be done says the money is in the balance', async () => {
    api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l1', purpose: 'renewal', purposeResult: { action: 'prepaid' } });
    api.payment.mockResolvedValue({ id: 'pay5', status: 'succeeded', net_minor: 2900, ledger_id: 'l1', purpose: 'renewal' });
    const first = renderAt('/acme/billing?payment=pay5&provider=paddle&_ptxn=txn_5');
    await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.purposeDone.renewal'));
    first.unmount();

    api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l1', purpose: 'renewal', purposeResult: { error: 'billing_period_changed' } });
    renderAt('/acme/billing?payment=pay6&provider=paddle&_ptxn=txn_6');
    await waitFor(() => expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.purposeFailed'));
    expect(screen.getByTestId('payment-result')).toHaveTextContent('$29.00');
  });

  it('the history says which plan, interval and period a charge paid for', async () => {
    api.ledger.mockResolvedValue({
      ...LEDGER,
      items: [{
        ...LEDGER.items[0], id: 'l2', kind: 'renewal', amount_minor: -2900, plan_id: 'p1', billing_interval: 'monthly',
        period_start: '2026-11-01T00:00:00Z', period_end: '2026-12-01T00:00:00Z', receipt_number: null,
        plan_name: 'Pro', plan_localized: { en: { name: 'Pro (EN)' } },
      }],
    });
    renderAt('/acme/billing');
    const detail = await screen.findByTestId('ledger-detail');
    expect(detail).toHaveTextContent('Pro (EN)');
    expect(detail).toHaveTextContent('billing.account.plan.interval.monthly');
    expect(detail).toHaveTextContent('billing.account.history.period');
  });

  it('a payment that saved a card is confirmed without the card marker, then waits for the card to show', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l7', purpose: 'renewal', purposeResult: { action: 'prepaid' } });
      api.payment.mockResolvedValue({ id: 'pay7', status: 'succeeded', net_minor: 2900, ledger_id: 'l7', purpose: 'renewal' });
      renderAt('/acme/billing?card=setup&payment=pay7&provider=paddle&_ptxn=txn_7');
      await waitFor(() => expect(api.verify).toHaveBeenCalledWith('ws-1', 'pay7', 'paddle', { _ptxn: 'txn_7' }));
      expect(await screen.findByTestId('payment-result-card')).toHaveTextContent('billing.account.card.return.setupChecking');
      expect(screen.getByTestId('payment-result')).toHaveTextContent('billing.account.result.purposeDone.renewal');
      expect(screen.getByTestId('where')).toHaveTextContent(/^\/acme\/billing$/);

      // Paddle's subscription.created arrives: the card shows.
      api.view.mockResolvedValue({ ...VIEW, card: { id: 'card-1', status: 'active', brand: 'visa', last4: '4242' } });
      await vi.advanceTimersByTimeAsync(3000);
      await waitFor(() => expect(screen.getByTestId('payment-result-card')).toHaveTextContent('billing.account.card.return.setupDone'));
      // Asked once only: the gateway parameters never carried the card marker.
      expect(api.verify).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a card that takes longer than a minute to show is said to be on its way', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.verify.mockResolvedValue({ status: 'succeeded', ledgerId: 'l8', purpose: 'plan', purposeResult: { action: 'purchase' } });
      api.payment.mockResolvedValue({ id: 'pay8', status: 'succeeded', net_minor: 2900, ledger_id: 'l8', purpose: 'plan' });
      api.view.mockResolvedValue({ ...VIEW, card: null });
      renderAt('/acme/billing?card=setup&payment=pay8&provider=paddle&_ptxn=txn_8');
      await screen.findByTestId('payment-result-card');
      for (let i = 0; i < 21; i += 1) await vi.advanceTimersByTimeAsync(3000);
      await waitFor(() => expect(screen.getByTestId('payment-result-card')).toHaveTextContent('billing.account.card.return.setupPending'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('back from changing the card: waits until the new card shows, without a payment to verify', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const old = { id: 'card-1', status: 'active', brand: 'visa', last4: '4242', exp_month: 8, exp_year: 2031 };
      window.sessionStorage.setItem('billing:card-return:ws-1', JSON.stringify(old));
      api.view.mockResolvedValue({ ...VIEW, card: old });
      renderAt('/acme/billing?card=updated');
      expect(await screen.findByTestId('card-result')).toHaveTextContent('billing.account.card.return.updatedChecking');
      await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/acme\/billing$/));
      await vi.advanceTimersByTimeAsync(3000);
      expect(screen.getByTestId('card-result')).toHaveTextContent('billing.account.card.return.updatedChecking');

      api.view.mockResolvedValue({ ...VIEW, card: { ...old, brand: 'mastercard', last4: '4444' } });
      await vi.advanceTimersByTimeAsync(3000);
      await waitFor(() => expect(screen.getByTestId('card-result')).toHaveTextContent('billing.account.card.return.updatedDone'));
      expect(api.verify).not.toHaveBeenCalled();
      expect(window.sessionStorage.getItem('billing:card-return:ws-1')).toBeNull();
      fireEvent.click(screen.getByText('billing.account.result.dismiss'));
      expect(screen.queryByTestId('card-result')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('back from paying a failed renewal with the card: done once the card is active again, else still being confirmed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.view.mockResolvedValue({ ...VIEW, card: { id: 'card-1', status: 'past_due', brand: 'visa', last4: '4242' } });
      renderAt('/acme/billing?card=paid');
      expect(await screen.findByTestId('card-result')).toHaveTextContent('billing.account.card.return.paidChecking');
      for (let i = 0; i < 21; i += 1) await vi.advanceTimersByTimeAsync(3000);
      await waitFor(() => expect(screen.getByTestId('card-result')).toHaveTextContent('billing.account.card.return.paidPending'));
    } finally {
      vi.useRealTimers();
    }
  });

  it('a member who cannot manage billing sees no top-up button', async () => {
    api.view.mockResolvedValue({ ...VIEW, can_manage: false, gateways: [] });
    renderAt('/acme/billing');
    await screen.findByTestId('account-balance');
    expect(screen.queryByText('billing.account.balance.topup')).not.toBeInTheDocument();
  });

  it('never shows one workspace the account of the one opened before it', async () => {
    const page = () => <MemoryRouter><BillingPage /></MemoryRouter>;
    workspace.current = { id: 'ws-1', slug: 'acme' };
    const { rerender } = render(page());
    await waitFor(() => expect(screen.getByTestId('account-balance')).toHaveTextContent('$25.00'));
    api.view.mockRejectedValue(new Error('offline'));
    workspace.current = { id: 'ws-2', slug: 'other' };
    rerender(page());
    expect(await screen.findByText('billing.account.errors.generic')).toBeInTheDocument();
    expect(screen.queryByTestId('account-balance')).toBeNull();
  });

  describe('the pages of the history', () => {
    const pageOf = (n: number) => ({ ...LEDGER, total: 60, page: n });
    const label = () => screen.getByText(/^\d \/ 3$/).textContent;
    const next = () => fireEvent.click(screen.getByText('›'));

    it('stay on the one the customer opened when a payment is confirmed meanwhile', async () => {
      api.ledger.mockImplementation(async (_ws: string, n: number) => pageOf(n));
      api.payment.mockResolvedValue({ id: 'pay1', status: 'succeeded', net_minor: 2500, ledger_id: 'l1' });
      let confirm: (v: unknown) => void = () => undefined;
      api.verify.mockReturnValue(new Promise((resolve) => { confirm = resolve; }));
      renderAt('/acme/billing?payment=pay1&provider=paddle&_ptxn=txn_1');
      await screen.findByText('1 / 3');
      next();
      await screen.findByText('2 / 3');
      const reads = api.ledger.mock.calls.length;
      confirm({ status: 'succeeded', ledgerId: 'l1' });
      await screen.findByText('billing.account.result.succeeded', { exact: false });
      await waitFor(() => expect(api.ledger.mock.calls.length).toBeGreaterThan(reads));
      expect(api.ledger.mock.lastCall?.[1]).toBe(2);
      expect(label()).toBe('2 / 3');
      next();
      await screen.findByText('3 / 3');
    });

    it('show the last one asked for, whichever answer comes last', async () => {
      const answers: Record<number, () => void> = {};
      api.ledger.mockImplementation((_ws: string, n: number) => (n === 1
        ? Promise.resolve(pageOf(1))
        : new Promise((resolve) => { answers[n] = () => resolve(pageOf(n)); })));
      renderAt('/acme/billing');
      await screen.findByText('1 / 3');
      next();
      await waitFor(() => expect(answers[2]).toBeTruthy());
      answers[2]();
      await screen.findByText('2 / 3');
      next();
      await waitFor(() => expect(answers[3]).toBeTruthy());
      fireEvent.click(screen.getByText('‹'));
      await screen.findByText('1 / 3');
      await act(async () => { answers[3](); });
      expect(label()).toBe('1 / 3');
    });

    it('a page that cannot be read is said, and asked for again by the same button', async () => {
      const { toast } = await import('@/lib/toast');
      vi.mocked(toast.error).mockClear();
      api.ledger.mockResolvedValueOnce(pageOf(1)).mockRejectedValueOnce(new Error('offline')).mockResolvedValue(pageOf(2));
      renderAt('/acme/billing');
      await screen.findByText('1 / 3');
      next();
      await waitFor(() => expect(toast.error).toHaveBeenCalledWith('billing.account.errors.generic'));
      expect(label()).toBe('1 / 3');
      next();
      await screen.findByText('2 / 3');
    });
  });
});

/**
 * Super Admin → Finance → Card to card: what is shown is what was read. A
 * receipt belongs to the open request, the rows to the chosen filter, and a
 * failed read is said, never drawn as an empty form or an empty queue.
 */
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en';
import type { AdminCardTransfer } from '@/lib/adminSimpleBillingApi';

vi.mock('@/i18n', () => {
  const t = (key: string) => {
    const value = key.split('.').reduce<unknown>((n, p) => (n as Record<string, unknown> | undefined)?.[p], en);
    return typeof value === 'string' ? value : key;
  };
  return { useTranslation: () => ({ t, locale: 'en', dir: 'ltr' }) };
});
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ isIran: true }) }));
vi.mock('@/lib/toast', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
const api = vi.hoisted(() => ({
  getCardTransferSettings: vi.fn(), putCardTransferSettings: vi.fn(), listCardTransfers: vi.fn(), cardTransferReceipt: vi.fn(),
}));
vi.mock('@/lib/adminSimpleBillingApi', () => ({ adminSimpleBillingApi: api }));

// The Finance page's other tabs are not what is looked at here.
vi.mock('@/pages/admin/AiBillingPage', () => ({ default: () => null }));
vi.mock('@/pages/admin/AuditLogsPage', () => ({ default: () => null }));
vi.mock('@/pages/admin/finance/RevenueTab', () => ({ default: () => null }));
vi.mock('@/pages/admin/finance/AccountsTab', () => ({ default: () => null }));
vi.mock('@/pages/admin/finance/FinanceConfigTabs', () => ({ GatewaysTab: () => null }));

import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CardTransfersTab from '@/pages/admin/finance/CardTransfersTab';
import AdminFinancePage from '@/pages/admin/FinancePage';

const text = en.admin.simpleBilling;
const row = (id: string, status = 'pending') => ({
  id, status, workspace_id: `ws-${id}`, workspace_name: `Shop ${id}`, workspace_slug: null, amount_minor: 1_000_000, net_minor: 1_000_000,
  currency: 'IRR', reference: null, paid_at: null, payer_card_last4: null, requester_email: null, note: null, review_note: null,
  created_at: '2026-12-01T00:00:00Z', reviewed_at: null, receipt_mime: 'image/png',
}) as unknown as AdminCardTransfer;
const later = <T,>() => {
  let resolve!: (v: T) => void;
  let reject!: (e: Error) => void;
  const promise = new Promise<T>((a, b) => { resolve = a; reject = b; });
  return { promise, resolve, reject };
};
const stored = { enabled: true, holder_name: 'Sample Shop', card_number: '6037991234567893', iban: 'IR000000000000000000000000', bank: 'Sample' };

beforeEach(() => {
  vi.clearAllMocks();
  api.getCardTransferSettings.mockResolvedValue({ settings: stored });
  api.listCardTransfers.mockResolvedValue({ items: [row('a'), row('b')], pending: 2 });
  URL.createObjectURL = vi.fn((blob: Blob) => `blob:${blob.type}`);
  URL.revokeObjectURL = vi.fn();
});

const openReceipt = async (id: string) => fireEvent.click(within(await screen.findByTestId(`ct-row-${id}`)).getByTestId('ct-view-receipt'));
const picture = () => screen.getByRole('dialog').querySelector('img')?.getAttribute('src') ?? null;

describe('card transfers: the receipt of the open request', () => {
  it('drops an answer that comes after the dialog moved to another request', async () => {
    const reads: Record<string, ReturnType<typeof later<Blob>>> = { a: later<Blob>(), b: later<Blob>() };
    api.cardTransferReceipt.mockImplementation((id: string) => reads[id].promise);
    render(<CardTransfersTab />);
    await openReceipt('a');
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await openReceipt('b');
    await act(async () => reads.b.resolve(new Blob(['b'], { type: 'image/b' })));
    expect(picture()).toBe('blob:image/b');
    await act(async () => reads.a.resolve(new Blob(['a'], { type: 'image/a' })));
    expect(picture()).toBe('blob:image/b');
    expect(URL.createObjectURL).toHaveBeenCalledTimes(1);
  });

  it('says that a receipt could not be read, and reads it again', async () => {
    api.cardTransferReceipt.mockRejectedValueOnce(new Error('HTTP_500')).mockResolvedValue(new Blob(['a'], { type: 'image/a' }));
    render(<CardTransfersTab />);
    await openReceipt('a');
    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByText(text.common.loadFailed)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: text.common.retry }));
    await waitFor(() => expect(picture()).toBe('blob:image/a'));
  });
});

describe('card transfers: the queue', () => {
  it('keeps the rows of the chosen filter when an earlier answer comes last', async () => {
    const pending = later<unknown>();
    api.listCardTransfers.mockImplementation((f: string) => (f === 'pending' ? pending.promise : Promise.resolve({ items: [row('ok', 'approved')], pending: 1 })));
    render(<CardTransfersTab />);
    fireEvent.click(screen.getByRole('button', { name: text.cardTransfer.f_approved }));
    expect(await screen.findByTestId('ct-row-ok')).toBeTruthy();
    await act(async () => pending.resolve({ items: [row('old')], pending: 1 }));
    expect(screen.queryByTestId('ct-row-old')).toBeNull();
    expect(screen.getByTestId('ct-row-ok')).toBeTruthy();
  });

  it('says that the list could not be read instead of "nothing here", and reads it again', async () => {
    api.listCardTransfers.mockRejectedValueOnce(new Error('HTTP_500'));
    render(<CardTransfersTab />);
    expect(await screen.findByText(text.common.loadFailed)).toBeTruthy();
    expect(screen.queryByText(text.cardTransfer.empty)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: text.common.retry }));
    expect(await screen.findByTestId('ct-row-a')).toBeTruthy();
  });
});

describe('card transfers: the bank account', () => {
  it('offers no form and no save until the stored account was read', async () => {
    api.getCardTransferSettings.mockRejectedValueOnce(new Error('HTTP_502'));
    render(<CardTransfersTab />);
    expect(await screen.findByText(text.common.loadFailed)).toBeTruthy();
    expect(screen.queryByTestId('ct-admin-save')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: text.common.retry }));
    await waitFor(() => expect((screen.getByTestId('ct-admin-holder') as HTMLInputElement).value).toBe('Sample Shop'));
    expect((screen.getByTestId('ct-admin-save') as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('card transfers: how many wait, on the Finance page\'s tab', () => {
  const page = (at: string) => render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[at]}><AdminFinancePage /></MemoryRouter>
    </QueryClientProvider>,
  );

  it('shows on every tab of the page, and nothing when none waits', async () => {
    const { unmount } = page('/admin/finance?tab=revenue');
    expect(await screen.findByTestId('finance-pending-transfers')).toHaveTextContent('2');
    unmount();
    api.listCardTransfers.mockResolvedValue({ items: [], pending: 0 });
    page('/admin/finance?tab=revenue');
    await waitFor(() => expect(api.listCardTransfers).toHaveBeenCalledTimes(2));
    expect(screen.queryByTestId('finance-pending-transfers')).toBeNull();
  });

  it('follows what the open list reads', async () => {
    page('/admin/finance?tab=cardTransfers');
    expect(await screen.findByTestId('finance-pending-transfers')).toHaveTextContent('2');
    api.listCardTransfers.mockResolvedValue({ items: [row('ok', 'approved')], pending: 1 });
    fireEvent.click(screen.getByRole('button', { name: text.cardTransfer.f_approved }));
    await waitFor(() => expect(screen.getByTestId('finance-pending-transfers')).toHaveTextContent('1'));
  });
});

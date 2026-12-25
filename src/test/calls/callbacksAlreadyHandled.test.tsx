/**
 * The Callbacks page when a colleague handled a callback first (the server's
 * 409 `callback_already_handled`): the operator reads why in their own
 * words, the list is read again, and a note being written is kept. A cancel is
 * asked about first; the phone is dialled in Latin digits, and the reference
 * code reads as the visitor sees it.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const h = vi.hoisted(() => ({ toast: null as unknown as ReturnType<typeof vi.fn>, error: new Error('x') as Error }));
vi.mock('@/hooks/use-toast', () => ({ toast: (...a: unknown[]) => h.toast(...a) }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCapabilities: () => ({ data: undefined }),
  useCallCenterCallbacks: () => ({
    data: { callbacks: [{
      id: '3fa85f64-5717-4562-b3fc-000000000001', workspace_id: 'ws-1', status: 'requested', channel: 'audio',
      metadata: { name: 'Sara Ahmadi' }, contact_phone: '۰۹۱۲۳۴۵۶۷۸۹', created_at: '2026-12-20T10:00:00Z',
    }] },
    isFetching: false, refetch: vi.fn(), dataUpdatedAt: 0,
  }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined, isPending: false }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/lib/call-center-api', async (importOriginal) => {
  const real = await importOriginal<typeof import('@/lib/call-center-api')>();
  const refuse = async () => { throw h.error; };
  return { ...real, callCenterApi: { ...real.callCenterApi, assignCallback: refuse, completeCallback: refuse, cancelCallback: refuse } };
});

const CallbacksPage = (await import('@/pages/app/call-center/CallbacksPage')).default;
const words = en.callCenter.callbacks;
let read: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.toast = vi.fn();
  h.error = Object.assign(new Error('callback_already_handled'), { code: 'callback_already_handled', status: 409 });
  const client = new QueryClient();
  read = vi.spyOn(client, 'invalidateQueries');
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <I18nProvider initialLocale="en" initialTranslations={en}><CallbacksPage /></I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
});
afterEach(cleanup);

describe('a callback in the list', () => {
  it('is cancelled only once the question is answered', async () => {
    fireEvent.click(screen.getByRole('button', { name: words.cancel }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: words.cancelKeep }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect(h.toast).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: words.cancel }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: words.cancelConfirm }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
  });

  it('dials in Latin digits, and shows the visitor\'s own code', () => {
    const links = [...document.querySelectorAll('a[href^="tel:"]')].map((a) => a.getAttribute('href'));
    expect(links).toEqual(['tel:09123456789', 'tel:09123456789']);
    expect(screen.getByText('#3FA85F64').hasAttribute('data-latin-digits')).toBe(true);
  });
});

describe('a callback a colleague handled first', () => {
  it('assign to me: the reason, and the list is read again', async () => {
    fireEvent.click(screen.getByRole('button', { name: words.assignMe }));
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith({
      title: words.actionFailed, description: words.alreadyHandled, variant: 'destructive',
    }));
    expect(read).toHaveBeenCalledWith({ queryKey: ['call-center', 'callbacks'] });
  });

  it('complete: the note being written is kept', async () => {
    fireEvent.click(screen.getByRole('button', { name: words.complete }));
    const dialog = await screen.findByRole('dialog');
    const note = within(dialog).getByRole('textbox') as HTMLTextAreaElement;
    fireEvent.change(note, { target: { value: 'Sold the plan' } });
    const buttons = within(dialog).getAllByRole('button');
    fireEvent.click(buttons.find((b) => /complete/i.test(b.textContent || ''))!);
    await waitFor(() => expect(h.toast).toHaveBeenCalledTimes(1));
    expect(h.toast.mock.calls[0][0].description).toBe(words.alreadyHandled);
    expect((within(screen.getByRole('dialog')).getByRole('textbox') as HTMLTextAreaElement).value).toBe('Sold the plan');
  });
});

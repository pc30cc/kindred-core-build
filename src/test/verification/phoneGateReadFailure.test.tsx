/**
 * The phone verification gate when its status cannot be read: a status never
 * read keeps the page closed and can be asked again; one read before stands,
 * so a short outage does not take an open page (and its drafts) away.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ features: { smsVerification: true } }) }));
const status = vi.hoisted(() => vi.fn());
vi.mock('@/lib/api', async (orig) => ({ ...(await orig<typeof import('@/lib/api')>()), getPhoneVerificationStatus: status }));

const { PhoneVerificationGate } = await import('@/features/phone-verification/PhoneVerificationGate');

let client: QueryClient;
beforeEach(() => {
  status.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(cleanup);

const mount = () => render(
  <QueryClientProvider client={client}>
    <PhoneVerificationGate purpose="widget_access" workspaceId="ws-1"><input aria-label="draft" /></PhoneVerificationGate>
  </QueryClientProvider>,
);
const UNAVAILABLE = 'phoneVerification.errors.phone_verification_unavailable';

describe('the phone verification gate', () => {
  it('keeps an open page while a later read fails', async () => {
    status.mockResolvedValueOnce({ satisfied: true, canVerify: true });
    mount();
    fireEvent.change(await screen.findByLabelText('draft'), { target: { value: 'typed' } });
    status.mockRejectedValue(new Error('unavailable'));
    await act(async () => { await client.refetchQueries(); });
    await waitFor(() => expect(client.getQueryCache().getAll()[0].state.status).toBe('error'));
    expect(screen.queryByText(UNAVAILABLE)).toBeNull();
    expect(screen.getByLabelText('draft')).toHaveValue('typed');
  });

  it('stays closed when nothing was ever read, and asks again on request', async () => {
    status.mockRejectedValueOnce(new Error('unavailable'));
    mount();
    expect(await screen.findByText(UNAVAILABLE)).toBeInTheDocument();
    expect(screen.queryByLabelText('draft')).toBeNull();
    status.mockResolvedValue({ satisfied: true, canVerify: true });
    fireEvent.click(screen.getByText('common.retry'));
    expect(await screen.findByLabelText('draft')).toBeInTheDocument();
  });
});

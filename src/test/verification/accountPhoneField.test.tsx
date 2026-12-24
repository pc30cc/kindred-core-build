/**
 * The account page's phone field, over the server's answers to
 * GET /api/phone-verification/status:
 *
 *   - the owner's verified number reads as verified, with nothing to press;
 *   - a member keeps their own plain phone field, whatever the owner's state:
 *     only the owner is asked to verify;
 *   - a code being entered stays as it is when the status is read again, in
 *     the dialog here and on the locked page (PhoneVerificationGate).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const api = { status: vi.fn(), start: vi.fn(), resend: vi.fn(), delivery: vi.fn(), check: vi.fn(), cancel: vi.fn() };
vi.mock('@/lib/api', () => ({
  getPhoneVerificationStatus: () => api.status(),
  startPhoneVerification: (input: unknown) => api.start(input),
  resendPhoneVerification: (_ctx: unknown, channel?: string) => api.resend(channel),
  getPhoneVerificationDelivery: () => api.delivery(),
  checkPhoneVerification: (input: unknown) => api.check(input),
  cancelPhoneVerification: (input: unknown) => api.cancel(input),
}));
vi.mock('@/i18n', () => {
  const t = (k: string) => k;
  return { useI18n: () => ({ locale: 'en', dir: 'ltr', t }), useTranslation: () => ({ locale: 'en', dir: 'ltr', t }) };
});
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ isInternational: false, edition: 'iran', features: { smsVerification: true } }),
}));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }) }));

const { AccountPhoneField } = await import('@/features/phone-verification/AccountPhoneField');
const { PhoneVerificationGate } = await import('@/features/phone-verification/PhoneVerificationGate');

const A = '22222222-2222-2222-2222-222222222222';
const B = '33333333-3333-3333-3333-333333333333';
const open = {
  workspaceId: 'ws-1', required: true, satisfied: false, canVerify: true, phoneSet: true, phoneMasked: '+98912*****67',
  resendAfterSeconds: 0, hasActiveChallenge: false, activeChallengeId: null, challengeExpiresInSeconds: null, remainingAttempts: null,
  delivery: { voiceCall: true, defaultChannel: 'sms' },
};
const live = (id: string) => ({ ...open, hasActiveChallenge: true, activeChallengeId: id, challengeExpiresInSeconds: 250, remainingAttempts: 5 });
const sent = (id: string, channel: string) => ({
  success: true, challengeId: id, phoneMasked: '+98912*****67', expiresInSeconds: 300, resendAfterSeconds: 60, channel,
});

let qc: QueryClient;
beforeEach(() => {
  for (const fn of Object.values(api)) fn.mockReset();
  api.delivery.mockResolvedValue({ state: 'pending' });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(cleanup);

const show = (node: React.ReactNode) => render(<QueryClientProvider client={qc}>{node}</QueryClientProvider>);
const field = () => show(<AccountPhoneField fallback={<p>plain field</p>} />);
const gate = () => show(<PhoneVerificationGate purpose="widget_access" workspaceSlug="acme"><p>unlocked</p></PhoneVerificationGate>);
const reread = () => act(async () => {
  await qc.refetchQueries({ queryKey: ['phone-verification-status'] });
  // React Query tells its observers in the next task.
  await new Promise((done) => setTimeout(done, 20));
});
const codeInput = () => screen.getByPlaceholderText('––––––') as HTMLInputElement;

describe('whose verification the field shows', () => {
  for (const [what, extra] of [['with the number', { phoneSet: true, phoneMasked: '+98912*****67' }], ['from an older backend', {}]] as const) {
    it(`the owner, verified (${what})`, async () => {
      api.status.mockResolvedValue({ required: true, satisfied: true, canVerify: false, verifiedAt: '2026-11-01T00:00:00Z', ...extra });
      field();
      expect(await screen.findByText('phoneVerification.statusVerified')).toBeInTheDocument();
      expect(screen.queryByRole('button')).toBeNull();
      expect(screen.queryByText('plain field')).toBeNull();
    });
  }

  it('the owner, not verified yet: the button', async () => {
    api.status.mockResolvedValue(open);
    field();
    expect(await screen.findByText('phoneVerification.accountVerifyCta')).toBeInTheDocument();
  });

  for (const satisfied of [true, false]) {
    it(`a member keeps the plain field (owner ${satisfied ? '' : 'not '}verified)`, async () => {
      api.status.mockResolvedValue({ required: true, satisfied, canVerify: false, phoneSet: false });
      field();
      expect(await screen.findByText('plain field')).toBeInTheDocument();
      expect(screen.queryByText('phoneVerification.accountVerifyCta')).toBeNull();
    });
  }
});

describe('a code being entered', () => {
  async function sendCode() {
    fireEvent.change(await screen.findByPlaceholderText('09121234567'), { target: { value: '09121234567' } });
    await act(async () => { fireEvent.click(screen.getByText('phoneVerification.sendCode')); });
    await waitFor(() => expect(codeInput()).toBeInTheDocument());
  }

  for (const [where, show_] of [
    ['on the locked page', async () => { gate(); }],
    ['in the account dialog', async () => { field(); fireEvent.click(await screen.findByText('phoneVerification.accountVerifyCta')); }],
  ] as const) {
    it(`${where}: the digits and "by call" stay when the status is read again`, async () => {
      api.status.mockResolvedValue(open);
      api.start.mockResolvedValue(sent(A, 'call'));
      await show_();
      await sendCode();
      expect(screen.getByText('phoneVerification.sentByCall')).toBeInTheDocument();
      fireEvent.change(codeInput(), { target: { value: '123' } });

      api.status.mockResolvedValue(live(A));
      await reread();
      expect(codeInput().value).toBe('123');
      expect(screen.getByText('phoneVerification.sentByCall')).toBeInTheDocument();
    });
  }

  it('a failed re-read of the status keeps the dialog and its code', async () => {
    api.status.mockResolvedValue(live(A));
    field();
    fireEvent.click(await screen.findByText('phoneVerification.accountVerifyCta'));
    fireEvent.change(codeInput(), { target: { value: '123' } });
    api.status.mockRejectedValue(new Error('offline'));
    await reread();
    expect(codeInput().value).toBe('123');
  });

  it('a wrong code: the attempts left are the server\'s', async () => {
    api.status.mockResolvedValue(live(A));
    api.check.mockRejectedValue(new Error('phone_code_invalid'));
    gate();
    await waitFor(() => expect(codeInput()).toBeInTheDocument());
    fireEvent.change(codeInput(), { target: { value: '123456' } });
    const reads = api.status.mock.calls.length;
    await act(async () => { fireEvent.click(screen.getByText('phoneVerification.verify')); });
    await waitFor(() => expect(api.status.mock.calls.length).toBeGreaterThan(reads));
    expect(codeInput().value).toBe('123456');
  });

  it('a code sent from somewhere else takes over', async () => {
    api.status.mockResolvedValue(live(A));
    gate();
    await waitFor(() => expect(codeInput()).toBeInTheDocument());
    fireEvent.change(codeInput(), { target: { value: '123' } });
    api.status.mockResolvedValue(live(B));
    await reread();
    await waitFor(() => expect(codeInput().value).toBe(''));
    api.check.mockResolvedValue({ success: true, verified: true, phoneMasked: null, verifiedAt: null });
    fireEvent.change(codeInput(), { target: { value: '123456' } });
    await act(async () => { fireEvent.click(screen.getByText('phoneVerification.verify')); });
    expect(api.check).toHaveBeenCalledWith(expect.objectContaining({ challengeId: B }));
  });

  it('"Change number" goes back to the number, and a late status does not bring the old code back', async () => {
    api.status.mockResolvedValue(live(A));
    api.cancel.mockResolvedValue({ success: true });
    gate();
    await waitFor(() => expect(codeInput()).toBeInTheDocument());
    await act(async () => { fireEvent.click(screen.getByText('phoneVerification.changeNumber')); });
    expect(await screen.findByPlaceholderText('09121234567')).toBeInTheDocument();
    api.status.mockResolvedValue({ ...live(A), challengeExpiresInSeconds: 200 });
    await reread();
    expect(screen.getByPlaceholderText('09121234567')).toBeInTheDocument();
  });

  it('closing the dialog keeps the code that was sent', async () => {
    api.status.mockResolvedValue(open);
    api.start.mockImplementation(async () => { api.status.mockResolvedValue(live(A)); return sent(A, 'sms'); });
    field();
    fireEvent.click(await screen.findByText('phoneVerification.accountVerifyCta'));
    await sendCode();
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    fireEvent.click(screen.getByText('phoneVerification.accountVerifyCta'));
    await waitFor(() => expect(codeInput()).toBeInTheDocument());
  });
});

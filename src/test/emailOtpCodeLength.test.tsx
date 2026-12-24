/**
 * The sign-up code's field takes as many digits as the code has: the Super
 * Admin may ask for more than the shipped six (Verification & OTP), and a
 * server that does not say sends six.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const api = vi.hoisted(() => ({ start: vi.fn(), verify: vi.fn() }));
vi.mock('@/lib/emailOtp', async (orig) => ({
  ...(await orig<typeof import('@/lib/emailOtp')>()),
  startEmailOtp: api.start,
  verifyEmailOtp: api.verify,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { email: 'someone@example.test' } }) }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));

import VerifyOtpPage from '@/pages/auth/VerifyOtpPage';
import { EmailOtpDialog } from '@/components/auth/EmailOtpDialog';

const challenge = (codeLength?: number) => ({ handle: 'h', expiresAt: '', resendAvailableAt: '', delivered: true, ...(codeLength && { codeLength }) });
const screens = {
  page: () => render(<MemoryRouter><VerifyOtpPage /></MemoryRouter>),
  dialog: () => render(<EmailOtpDialog open onOpenChange={() => {}} />),
};

beforeEach(() => {
  api.start.mockReset();
  api.verify.mockReset().mockRejectedValue(new Error('stay here'));
});

describe.each(Object.keys(screens) as Array<keyof typeof screens>)('the %s', (name) => {
  it.each([
    ['a code of eight digits is sent whole', 8, '12345678'],
    ['a server that names no length: six digits', undefined, '123456'],
  ] as const)('%s', async (_title, codeLength, code) => {
    api.start.mockResolvedValue(challenge(codeLength));
    screens[name]();
    const field = await screen.findByRole('textbox');
    await waitFor(() => expect(field).toHaveAttribute('placeholder', '-'.repeat(code.length)));
    fireEvent.change(field, { target: { value: `${code}999` } });
    fireEvent.click(screen.getByRole('button', { name: 'auth.otpVerifyButton' }));
    await waitFor(() => expect(api.verify).toHaveBeenCalledWith('h', code, expect.any(String)));
  });
});

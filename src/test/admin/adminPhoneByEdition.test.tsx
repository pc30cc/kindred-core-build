/**
 * Super Admin → a user's phone, by edition: International takes the whole
 * number of any country in one field; the Iranian edition keeps its country
 * and national number. A refused number is said in words.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const state = vi.hoisted(() => ({ international: true, save: vi.fn(), toast: vi.fn() }));
vi.mock('@/hooks/use-toast', () => ({ toast: state.toast }));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({
    edition: state.international ? 'international' : 'iran',
    isInternational: state.international,
    features: { smsVerification: true },
  }),
}));
vi.mock('@/lib/api', async (orig) => ({
  ...(await orig<typeof import('@/lib/api')>()),
  adminGetUserPhoneVerification: async () => ({ phone: null, phoneMasked: null, country: null, verified: false, hasActiveChallenge: false }),
  adminSetUserPhone: state.save,
}));
const { AdminPhoneVerificationCard } = await import('@/features/phone-verification/AdminPhoneVerificationCard');

afterEach(() => { cleanup(); vi.clearAllMocks(); });

async function type(number: string) {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="en" initialTranslations={en}><AdminPhoneVerificationCard userId="u1" /></I18nProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  fireEvent.click(await screen.findByText(en.admin.users.phoneAdd));
  const pickers = screen.queryAllByRole('combobox').length;
  fireEvent.change(screen.getByLabelText(en.admin.users.phoneNumber), { target: { value: number } });
  fireEvent.click(screen.getByText(en.admin.users.phoneSave));
  await waitFor(() => expect(state.toast).toHaveBeenCalled());
  return pickers;
}

describe('the phone a Super Admin types', () => {
  it('International: the whole number, with no list of countries to pick from', async () => {
    state.international = true;
    state.save.mockResolvedValue({ success: true });
    expect(await type('+1 202 555 0143')).toBe(0);
    expect(state.save).toHaveBeenCalledWith('u1', '+1 202 555 0143', 'ZZ');
    expect(state.toast).toHaveBeenCalledWith({ title: en.admin.users.phoneSaved });
  });

  it('the Iranian edition: Iran and the national number', async () => {
    state.international = false;
    state.save.mockResolvedValue({ success: true });
    expect(await type('09121234567')).toBe(1);
    expect(state.save).toHaveBeenCalledWith('u1', '09121234567', 'IR');
  });

  it('a refused number is said in words', async () => {
    state.international = true;
    state.save.mockRejectedValue(new Error('phone_invalid'));
    await type('2025550143');
    expect(state.toast).toHaveBeenCalledWith({ title: en.phoneVerification.errors.phone_invalid, variant: 'destructive' });
  });
});

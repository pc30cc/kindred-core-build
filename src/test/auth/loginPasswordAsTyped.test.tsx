/**
 * The web sign-in sends the password as typed, without invisible marks: the
 * server also reads it by the Latin keys (matchTypedPassword), so a password
 * with ş, ü or a Persian letter set in an app or in Profile signs in here.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const h = vi.hoisted(() => ({ signIn: vi.fn() }));

vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ user: null, isLoading: false, signIn: h.signIn }),
}));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => null }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => false }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandWordmark: () => null }));

import LoginPage from '@/pages/auth/LoginPage';

beforeEach(() => {
  h.signIn.mockReset();
  h.signIn.mockResolvedValue({ error: new Error('no') });
});

describe('the web sign-in password', () => {
  it.each([
    ['şifre1234', 'şifre1234'],
    ['گذر۱۲۳۴۵', 'گذر۱۲۳۴۵'],
    ['Pass\u200Fword\u00A01', 'Password 1'],
  ])('is sent as typed: %s', async (typed, sent) => {
    const page = render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <MemoryRouter><LoginPage /></MemoryRouter>
        </I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(page.container.querySelector('#email')!, { target: { value: 'sara@example.com' } });
    fireEvent.change(page.container.querySelector('#password')!, { target: { value: typed } });
    fireEvent.submit(page.container.querySelector('form')!);
    await waitFor(() => expect(h.signIn).toHaveBeenCalledWith({ email: 'sara@example.com', password: sent }));
  });
});

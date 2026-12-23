/**
 * The sign-in pages (web and the native shell) send the password as it was
 * typed: the server knows the forms it may be stored in
 * (shared/latinKeyboard.ts). A page that rewrote it would refuse the person a
 * password another screen or app has stored. The page that sets one sends the
 * form that is stored.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const h = vi.hoisted(() => ({ signIn: vi.fn(), reset: vi.fn() }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: null, isLoading: false, signIn: h.signIn, signOut: vi.fn() }) }));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => null, usePublicBranding: () => ({ data: null }) }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandImage: () => null, BrandLockup: () => null, BrandLogo: () => null }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => false }));
vi.mock('@/hooks/usePlatformRegion', async (orig) => ({
  ...(await orig<typeof import('@/hooks/usePlatformRegion')>()),
  usePanelLanguages: () => ({ locales: ['en'], switcher: false }),
}));
vi.mock('@/lib/auth-email-api', () => ({ resetPasswordWithToken: h.reset }));

import LoginPage from '@/pages/auth/LoginPage';
import ResetPasswordPage from '@/pages/auth/ResetPasswordPage';
import MobileLoginPage from '@/mobile/MobileLoginPage';

function open(page: ReactElement, at = '/auth/login') {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[at]}>{page}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  ).container;
}
const type = (el: Element, value: string) => fireEvent.change(el, { target: { value } });

describe('the password a page sends', () => {
  beforeEach(() => {
    h.signIn.mockReset().mockResolvedValue({ error: null });
    h.reset.mockReset().mockResolvedValue(undefined);
  });

  it.each([['the web', <LoginPage key="w" />], ['the native shell', <MobileLoginPage key="m" />]])('signing in on %s: as typed', async (_name, page) => {
    for (const password of ['Şifre2026!', 'رمز۱۲۳۴۵۶']) {
      const view = open(page);
      type(view.querySelector('input[inputmode="email"]')!, 'ali@example.com');
      type(view.querySelector('input[type="password"]')!, password);
      fireEvent.submit(view.querySelector('form')!);
      await waitFor(() => expect(h.signIn).toHaveBeenLastCalledWith({ email: 'ali@example.com', password }));
    }
  });

  it('setting a new one: Latin keys for Persian ones, every other character kept', async () => {
    const view = open(<ResetPasswordPage />, '/auth/reset-password?token=t1');
    type(view.querySelector('#password')!, 'Şifre۲۰۲۶!');
    type(view.querySelector('#confirm')!, 'Şifre2026!');
    fireEvent.submit(view.querySelector('form')!);
    await waitFor(() => expect(h.reset).toHaveBeenCalledWith('t1', 'Şifre2026!'));
  });
});

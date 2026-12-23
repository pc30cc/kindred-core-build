/**
 * Every refusal of the sign-in pages is said in the panel's language: the
 * server's English sentence never reaches the screen. The same goes for the
 * page of a workspace address that leads nowhere.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { TranslationKeys } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => null }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => true }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null, BrandLogo: () => null }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandLoaderScreen: () => null, BrandWordmark: () => null }));

const { AuthContextProvider } = await import('@/features/auth/AuthContext');
const { default: LoginPage } = await import('@/pages/auth/LoginPage');
const { default: ResetPasswordPage } = await import('@/pages/auth/ResetPasswordPage');
const { WorkspaceNotFound } = await import('@/features/workspace/WorkspaceNotFound');

const LOCALES = { en, fa, tr } as unknown as Record<'en' | 'fa' | 'tr', TranslationKeys>;
type L = keyof typeof LOCALES;

afterEach(() => { cleanup(); toastError.mockClear(); vi.unstubAllGlobals(); });

function show(locale: L, page: React.ReactNode, path = '/') {
  return render(
    <I18nProvider initialLocale={locale} initialTranslations={LOCALES[locale]}>
      <AuthContextProvider>
        <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{page}</MemoryRouter>
      </AuthContextProvider>
    </I18nProvider>,
  );
}
function answers(path: string, status: number, body: unknown) {
  vi.stubGlobal('fetch', vi.fn(async (url: unknown) => {
    if (!String(url).endsWith(path)) return { ok: true, status: 200, json: async () => ({ user: null }) };
    if (status === 0) throw new TypeError('Failed to fetch');
    return { ok: false, status, statusText: '', json: async () => body };
  }));
}

describe('a refused sign-in', () => {
  const cases: Array<[string, number, unknown, (l: TranslationKeys) => string]> = [
    ['a wrong password', 401, { error: 'Invalid email or password' }, (l) => l.auth.errWrongCredentials],
    ['a locked account', 429, { error: 'Account temporarily locked due to too many failed attempts.', retryAfter: 900 }, (l) => l.auth.errTooManyAttempts],
    ['a disabled account', 403, { error: 'This account has been disabled.' }, (l) => l.auth.errAccountDisabled],
    ['a refused network', 403, { error: 'IP blocked', code: 'IP_BLOCKED' }, (l) => l.auth.errNotAllowed],
    ['a failure of the server', 500, { error: 'Internal error' }, (l) => l.auth.errGeneric],
    ['no answer', 0, null, (l) => l.workspaceRedirect.connectionFailed],
  ];
  for (const locale of Object.keys(LOCALES) as L[]) {
    it.each(cases)(`names the reason in "${locale}": %s`, async (_what, status, body, text) => {
      const l = LOCALES[locale];
      answers('/api/auth/login', status, body);
      show(locale, <LoginPage />);
      fireEvent.change(screen.getByLabelText(l.auth.email), { target: { value: 'owner@example.test' } });
      fireEvent.change(screen.getByLabelText(l.auth.password), { target: { value: 'secret-1' } });
      fireEvent.click(screen.getByRole('button', { name: l.auth.login }));
      await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
      expect(toastError).toHaveBeenCalledWith(l.auth.loginFailed, { description: text(l) });
    });
  }
});

describe('a reset link that no longer works', () => {
  it.each(Object.keys(LOCALES) as L[])('says so in "%s"', async (locale) => {
    const l = LOCALES[locale];
    answers('/api/auth-email/reset-password', 400, { error: 'Invalid or expired token' });
    show(locale, <ResetPasswordPage />, '/?token=t1');
    for (const label of [l.auth.newPassword, l.auth.confirmPassword]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'a-new-password' } });
    }
    fireEvent.click(screen.getByRole('button', { name: l.auth.saveNewPassword }));
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(l.auth.error, { description: l.auth.resetLinkExpired }));
  });
});

describe('a workspace address that leads nowhere', () => {
  it.each(Object.keys(LOCALES) as L[])('is explained in "%s"', (locale) => {
    const l = LOCALES[locale];
    show(locale, <WorkspaceNotFound />);
    expect(screen.getByRole('heading').textContent).toBe(l.workspaceNotFound.title);
    expect(screen.getByRole('button', { name: l.workspaceNotFound.action })).toBeTruthy();
  });
});

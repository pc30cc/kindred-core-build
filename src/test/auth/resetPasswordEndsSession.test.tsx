/**
 * A password reset ends the account's sessions. In a browser that was signed
 * in, the panel lets go of the old one and shows the sign-in page; and a
 * workspace list that could not be read is a failure to load, never "your
 * account has no workspace".
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import type { AuthProvider, AuthSession } from '@/types/providers';

vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => null }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => true }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null, BrandLogo: () => null }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandLoaderScreen: () => null, BrandWordmark: () => null }));
vi.mock('@/lib/auth-email-api', () => ({ resetPasswordWithToken: vi.fn(async () => { server.session = null; }) }));

const server = vi.hoisted(() => ({ session: null as unknown }));
const { AuthContextProvider } = await import('@/features/auth/AuthContext');
const { RequireAuth } = await import('@/features/auth/RequireAuth');
const { WorkspaceRedirect } = await import('@/features/workspace/WorkspaceRedirect');
const { default: LoginPage } = await import('@/pages/auth/LoginPage');
const { default: ResetPasswordPage } = await import('@/pages/auth/ResetPasswordPage');

const provider = {
  getSession: async () => server.session as AuthSession | null,
  onAuthStateChange: () => () => {},
  signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), resetPasswordRequest: vi.fn(), updatePassword: vi.fn(),
} as unknown as AuthProvider;

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const Where = () => <output data-testid="where">{useLocation().pathname}</output>;

async function open(path: string) {
  server.session = { user: { id: 'u1', email: 'owner@example.test' }, accessToken: 'cookie' };
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status: 401, statusText: '', json: async () => ({ error: 'Not signed in' }) })));
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <AuthContextProvider provider={provider}>
          <MemoryRouter initialEntries={[path]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Where />
            <Routes>
              <Route path="/auth/reset-password" element={<ResetPasswordPage />} />
              <Route path="/auth/login" element={<LoginPage />} />
              <Route path="/app" element={<RequireAuth><WorkspaceRedirect /></RequireAuth>} />
            </Routes>
          </MemoryRouter>
        </AuthContextProvider>
      </I18nProvider>
    </QueryClientProvider>,
  );
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
}

describe('a password reset in a signed-in browser', () => {
  it('ends on the sign-in page', async () => {
    await open('/auth/reset-password?token=t1');
    for (const label of [en.auth.newPassword, en.auth.confirmPassword]) {
      fireEvent.change(screen.getByLabelText(label), { target: { value: 'a-new-password' } });
    }
    fireEvent.click(screen.getByRole('button', { name: en.auth.saveNewPassword }));
    await screen.findByText(en.auth.loginTitle);
    await act(async () => { await new Promise((r) => setTimeout(r, 30)); });
    expect(screen.getByTestId('where').textContent).toBe('/auth/login');
  });
});

describe('a workspace list that could not be read', () => {
  it('is said to have failed to load', async () => {
    await open('/app');
    await screen.findByText(en.workspaceRedirect.loadFailedTitle);
    expect(screen.queryByText(en.workspaceRedirect.title)).toBeNull();
    expect(screen.queryByText(en.workspaceRedirect.description)).toBeNull();
  });
});

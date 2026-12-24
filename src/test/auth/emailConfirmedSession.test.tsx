/**
 * The confirmation link opened in a signed-in browser: the panel it goes on to
 * knows the address is confirmed, however late the answer came.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import type { AuthProvider, AuthSession } from '@/types/providers';

const server = vi.hoisted(() => ({ verified: false }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/lib/auth-email-api', () => ({
  verifyEmailToken: async () => {
    await new Promise((r) => setTimeout(r, 30));
    server.verified = true;
    return { success: true };
  },
}));
const { AuthContextProvider, useAuth } = await import('@/features/auth/AuthContext');
const { default: EmailConfirmedPage } = await import('@/pages/auth/EmailConfirmedPage');

const provider = {
  getSession: async () => ({ user: { id: 'u1', email: 'owner@example.test', emailVerified: server.verified }, accessToken: 'cookie' }) as AuthSession,
  onAuthStateChange: () => () => {},
  signUp: vi.fn(), signIn: vi.fn(), signOut: vi.fn(), resetPasswordRequest: vi.fn(), updatePassword: vi.fn(),
} as unknown as AuthProvider;
const Next = () => <output>{String(useAuth().user?.emailVerified)}</output>;

afterEach(cleanup);

describe('after the address was confirmed', () => {
  it('the session is read again before going on', async () => {
    render(
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <AuthContextProvider provider={provider}>
          <MemoryRouter initialEntries={['/auth/email-confirmed?token=t1']} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
            <Routes>
              <Route path="/auth/email-confirmed" element={<EmailConfirmedPage />} />
              <Route path="/auth/login" element={<Next />} />
            </Routes>
          </MemoryRouter>
        </AuthContextProvider>
      </I18nProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: en.auth.login }));
    expect((await screen.findByRole('status')).textContent).toBe('true');
  });
});

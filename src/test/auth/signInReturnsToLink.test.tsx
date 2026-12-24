/**
 * A link opened while signed out is where the sign-in ends (a shop's pairing
 * screen, a conversation from an e-mail). A sign-out is no such link: the next
 * person to sign in starts at their own panel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const auth = vi.hoisted(() => ({ user: null as { id: string } | null, isLoading: false }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ ...auth, signIn: vi.fn() }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: auth.user ? true : undefined, isLoading: false }) }));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => null }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => true }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandLoaderScreen: () => null, BrandWordmark: () => null }));

const { RequireAuth } = await import('@/features/auth/RequireAuth');
const { RequireAdmin } = await import('@/features/admin/RequireAdmin');
const { default: LoginPage } = await import('@/pages/auth/LoginPage');

afterEach(() => { cleanup(); auth.user = null; });

function Where() {
  const { pathname, search, hash } = useLocation();
  return <output data-testid="where">{pathname + search + hash}</output>;
}
const app = (from: string) => (
  <I18nProvider initialLocale="en" initialTranslations={en}>
    <MemoryRouter initialEntries={[from]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <Where />
      <Routes>
        <Route path="/auth/login" element={<LoginPage />} />
        <Route path="/admin/*" element={<RequireAdmin><p>admin</p></RequireAdmin>} />
        <Route path="*" element={<RequireAuth><p>panel</p></RequireAuth>} />
      </Routes>
    </MemoryRouter>
  </I18nProvider>
);
const where = () => screen.getByTestId('where').textContent;

describe('a link opened while signed out', () => {
  it.each([
    '/commerce/authorize?state=abc&shop=https%3A%2F%2Fshop.example',
    '/acme/inbox?conversation=c1#last',
    '/admin/plans',
  ])('is where the sign-in ends: %s', async (link) => {
    const view = render(app(link));
    expect(where()).toBe(`/auth/login?redirect=${encodeURIComponent(link)}`);
    auth.user = { id: 'u1' };
    await act(async () => { view.rerender(app(link)); });
    expect(where()).toBe(link);
  });

  it('a sign-out goes to the plain sign-in page', async () => {
    for (const page of ['/acme/settings/general', '/admin/plans']) {
      auth.user = { id: 'u1' };
      const view = render(app(page));
      expect(where()).toBe(page);
      auth.user = null;
      await act(async () => { view.rerender(app(page)); });
      expect(where()).toBe('/auth/login');
      view.unmount();
    }
  });

  it('the panel itself adds nothing to the address', () => {
    render(app('/app'));
    expect(where()).toBe('/auth/login');
  });
});

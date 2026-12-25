/**
 * The sign-up form asks for the password length the server takes (8): a
 * shorter one does not reach the second step, and is never more than weak.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ signUp: vi.fn(), signIn: vi.fn() }) }));
vi.mock('@/lib/toast', () => ({ toast: { error: toastError, success: vi.fn() } }));
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => ({ platform_name: 'Platform' }) }));
vi.mock('@/hooks/useSignupEnabled', () => ({ useSignupEnabled: () => true }));
vi.mock('@/components/AdsMeasurementConsent', () => ({ AdsMeasurementConsent: () => null }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/auth/AuthLegalLinks', () => ({ AuthLegalLinks: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandWordmark: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null }));

vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { default: SignupPage } = await import('@/pages/auth/SignupPage');
afterEach(() => { cleanup(); vi.clearAllMocks(); });

function firstStepWith(password: string) {
  const { container } = render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <I18nProvider initialLocale="en" initialTranslations={en}><SignupPage /></I18nProvider>
    </MemoryRouter>,
  );
  fireEvent.change(container.querySelector('#email')!, { target: { value: 'sara@example.com' } });
  fireEvent.change(container.querySelector('#password')!, { target: { value: password } });
  const strength = screen.getByText(new RegExp(en.auth.passwordStrength)).textContent;
  fireEvent.submit(container.querySelector('form')!);
  return strength;
}

describe('the password of a new account', () => {
  it('shorter than 8 stays on the first step', () => {
    expect(firstStepWith('Ab1!xyz')).toContain(en.auth.pwWeak);
    expect(toastError).toHaveBeenCalledWith(en.auth.passwordMinLength);
    expect(screen.queryByText(en.auth.signupStep2Title)).toBeNull();
  });

  it('of 8 goes on', () => {
    firstStepWith('Ab1!xyzw');
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByText(en.auth.signupStep2Title)).toBeTruthy();
  });

  it('is asked for with the same number in every language', () => {
    for (const [words, eight] of [[en, '8'], [fa, '۸'], [tr, '8']] as const) {
      expect(words.auth.passwordPlaceholder).toContain(eight);
      expect(words.auth.passwordMinLength).toContain(eight);
    }
  });
});

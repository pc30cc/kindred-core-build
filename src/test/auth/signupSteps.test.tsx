/**
 * The two steps of the sign-up: an address the server would refuse does not
 * leave the first one, and "Back" on the second keeps everything typed.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { z } from 'zod';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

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
const { isSignupEmail } = await import('@/lib/signupEmail');
afterEach(() => { cleanup(); vi.clearAllMocks(); });

const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
function firstStep(email: string) {
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <I18nProvider initialLocale="en" initialTranslations={en}><SignupPage /></I18nProvider>
    </MemoryRouter>,
  );
  type('firstName', 'Sara');
  type('email', email);
  type('password', 'Ab1!xyzw');
  fireEvent.submit(document.querySelector('form')!);
}

describe('sign-up', () => {
  it.each(['sara@', 'sara', 'sara@example', 'sara..x@example.com', ''])('"%s" stays on the first step', (email) => {
    firstStep(email);
    expect(toastError).toHaveBeenCalledWith(en.auth.emailInvalid);
    expect(screen.queryByText(en.auth.signupStep2Title)).toBeNull();
  });

  it('takes the addresses the server takes', () => {
    const server = z.string().email();
    for (const email of ['sara@example.com', 'a.b+c@sub.example.co', "o'x@example.com", 'sara@', 'a@b.c', 'سارا@example.com', '.a@example.com', 'a b@example.com', 'a@-x.com']) {
      expect(isSignupEmail(email), email).toBe(server.safeParse(email).success);
    }
  });

  it('Back keeps what was typed, on both steps', () => {
    firstStep(' sara@example.com ');
    type('companyName', 'Acme');
    type('websiteDomain', 'shop.example');
    fireEvent.click(screen.getByRole('button', { name: en.common.back }));
    expect([field('firstName').value, field('email').value.trim(), field('password').value]).toEqual(['Sara', 'sara@example.com', 'Ab1!xyzw']);
    fireEvent.submit(document.querySelector('form')!);
    expect([field('companyName').value, field('websiteDomain').value]).toEqual(['Acme', 'shop.example']);
  });

  it('counts its steps with spaces, and offers no other way to continue', () => {
    firstStep('sara@');
    expect(screen.getByText(`${en.auth.signupStep} 1 ${en.auth.signupStepOf} 2`)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/continue with/i);
  });
});

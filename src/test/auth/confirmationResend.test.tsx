/**
 * Asking for the confirmation mail again says what became of it: on the gate
 * and on "check your e-mail" with the account's own session, the wait the
 * server names; without a session, a sentence that is true for every address.
 * Where addresses are confirmed with a code, the gate asks for the code.
 * An expired link leads to signing in, never to another sign-up.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
const auth = vi.hoisted(() => ({ user: null as null | { id: string; email: string }, signOut: () => undefined, refreshSession: async () => undefined }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandLoaderScreen: () => null, BrandWordmark: () => null }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => auth }));
const workspaces = { data: [] as unknown[], isLoading: false, refetch: vi.fn() };
vi.mock('@/hooks/usePublicBranding', () => ({ usePlatformBrandingForLocale: () => ({ platform_name: 'Platform' }) }));
vi.mock('@/components/auth/AuthHeroPanel', () => ({ AuthHeroPanel: () => null }));
vi.mock('@/components/brand/BrandLogo', () => ({ BrandLockup: () => null }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspaces: () => workspaces }));

const { WorkspaceRedirect } = await import('@/features/workspace/WorkspaceRedirect');
const { default: CheckEmailPage } = await import('@/pages/auth/CheckEmailPage');
const { default: EmailConfirmedPage } = await import('@/pages/auth/EmailConfirmedPage');
const { default: ForgotPasswordPage } = await import('@/pages/auth/ForgotPasswordPage');

let method: 'link' | 'otp';
let resend: { status: number; body: unknown };
let asked: string[];
const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  method = 'link';
  resend = { status: 200, body: { success: true, sent: true } };
  asked = [];
  auth.user = { id: 'u1', email: 'sara@example.test' };
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'https://panel.example').pathname;
    asked.push(path);
    if (path === '/api/workspaces/provision-account') return answer(403, { error: 'email_verification_required' });
    if (path === '/api/auth/signup-policy') return answer(200, { enabled: true, method, gate: 'before' });
    if (path === '/api/account/resend-verification') return answer(resend.status, resend.body);
    if (path === '/api/auth-email/otp/start') return answer(200, { handle: 'h1', expiresAt: new Date(Date.now() + 6e5).toISOString(), resendAvailableAt: new Date(Date.now() + 6e4).toISOString(), codeLength: 6, delivered: true });
    if (path === '/api/auth-email/verify-email') return answer(400, { error: 'Invalid or expired token' });
    return answer(200, { success: true });
  }));
});
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.clearAllMocks(); });

const mount = (page: React.ReactNode, at = '/app') => render(
  <MemoryRouter initialEntries={[at]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
    <I18nProvider initialLocale="en" initialTranslations={en}>{page}</I18nProvider>
  </MemoryRouter>,
);
async function press(name: string) {
  const button = await screen.findByRole('button', { name });
  await act(async () => { fireEvent.click(button); });
}
const wait = (seconds: string) => en.auth.resendCooldownSeconds.replace('{seconds}', seconds);

describe('the gate', () => {
  it('names the wait', async () => {
    resend = { status: 429, body: { error: 'too_many_requests', retry_after_seconds: 42 } };
    mount(<WorkspaceRedirect />);
    await press(en.auth.resendEmail);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(wait('42')));
  });

  it('goes on when the address is confirmed already', async () => {
    resend = { status: 200, body: { success: true, already_verified: true } };
    mount(<WorkspaceRedirect />);
    await press(en.auth.resendEmail);
    await waitFor(() => expect(asked.filter((p) => p.endsWith('/provision-account'))).toHaveLength(2));
  });

  it('asks for the code where codes are used, and mails no link', async () => {
    method = 'otp';
    mount(<WorkspaceRedirect />);
    await screen.findByText(en.workspaceRedirect.emailCodeRequired);
    expect(screen.queryByRole('button', { name: en.auth.resendEmail })).toBeNull();
    await press(en.auth.otpVerifyNow);
    expect(await screen.findByRole('dialog', { name: en.auth.otpTitle })).toBeTruthy();
    expect(asked).not.toContain('/api/account/resend-verification');
  });
});

describe('"check your e-mail"', () => {
  const page = '/auth/check-email?email=Sara%40example.test';

  it('names the wait to the account itself', async () => {
    resend = { status: 429, body: { error: 'too_many_requests', retry_after_seconds: 42 } };
    mount(<CheckEmailPage />, page);
    await press(en.auth.resendEmail);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(wait('42')));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('promises nothing without a session, and asks once a minute', async () => {
    auth.user = null;
    mount(<CheckEmailPage />, page);
    await press(en.auth.resendEmail);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.auth.resendAsked));
    await press(en.auth.resendEmail);
    expect(toast.warning).toHaveBeenCalledTimes(1);
    expect(asked).toEqual(['/api/auth-email/resend-verification']);
  });
});

describe('an expired link', () => {
  it('sends to signing in, not to another sign-up', async () => {
    mount(<EmailConfirmedPage />, '/auth/email-confirmed?token=old');
    expect(await screen.findByText(en.auth.emailConfirmErrorRetry)).toBeTruthy();
    expect(en.auth.emailConfirmErrorRetry).toContain(en.auth.resendEmail);
    expect(screen.queryByRole('button', { name: en.auth.signup })).toBeNull();
    expect(screen.getByRole('button', { name: en.auth.login })).toBeTruthy();
  });
});

describe('a forgotten password', () => {
  it('asks for an address before it says a link was sent', async () => {
    mount(<ForgotPasswordPage />, '/auth/forgot-password');
    const send = async (email: string) => {
      fireEvent.change(document.getElementById('email')!, { target: { value: email } });
      await act(async () => { fireEvent.submit(document.querySelector('form')!); });
    };
    await send('not-mail');
    expect(toast.error).toHaveBeenCalledWith(en.auth.emailInvalid);
    expect(asked).not.toContain('/api/auth-email/send-reset');
    await send('sara@example.test');
    await waitFor(() => expect(asked).toContain('/api/auth-email/send-reset'));
  });
});

/**
 * The two screens of the sign-up code (the page and the in-app dialog) go on
 * with the code that was sent: after a reload, and from one to the other. What
 * they say is what happened: a mail that was not sent, a request that failed
 * and a wrong code are three different things.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

// A loaded machine renders the dialog slowly.
configure({ asyncUtilTimeout: 10_000 });
vi.setConfig({ testTimeout: 40_000 });

const toastMock = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: toastMock }));
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
const auth = vi.hoisted(() => ({ user: { id: 'u1', email: 'owner@example.test' } }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: auth.user, isLoading: false }) }));

const { default: VerifyOtpPage } = await import('@/pages/auth/VerifyOtpPage');
const { EmailOtpDialog } = await import('@/components/auth/EmailOtpDialog');

type Answer = { status: number; body: unknown } | 'no answer';
const calls: Array<{ path: string; body: Record<string, string> }> = [];
let answer: (path: string, nth: number) => Answer;
const asked = (path: string) => calls.filter((c) => c.path === path);

const challenge = (handle: string, over: Record<string, unknown> = {}) => ({
  status: 200,
  body: {
    handle, delivered: true,
    expiresAt: new Date(Date.now() + 600_000).toISOString(),
    resendAvailableAt: new Date(Date.now() - 1).toISOString(),
    ...over,
  },
});

beforeEach(() => {
  calls.length = 0;
  localStorage.clear();
  auth.user = { id: 'u1', email: 'owner@example.test' };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
    const path = String(url).split('/otp/')[1];
    calls.push({ path, body: JSON.parse(String(init.body)) });
    const a = answer(path, asked(path).length);
    if (a === 'no answer') throw new TypeError('Failed to fetch');
    return { ok: a.status < 400, status: a.status, json: async () => a.body };
  }));
});
afterEach(() => { cleanup(); vi.clearAllMocks(); vi.unstubAllGlobals(); });

const page = () => <VerifyOtpPage />;
const dialog = () => <EmailOtpDialog open onOpenChange={() => undefined} />;
/** The answers here come at once: let them in. */
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 5)); });
async function show(ui: React.ReactNode) {
  const view = render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>{ui}</MemoryRouter>
    </I18nProvider>,
  );
  await settle();
  await screen.findByPlaceholderText('------');
  return view;
}
async function enter(code: string) {
  fireEvent.change(screen.getByPlaceholderText('------'), { target: { value: code } });
  const before = asked('verify').length;
  fireEvent.click(screen.getByRole('button', { name: en.auth.otpVerifyButton }));
  await settle();
  expect(asked('verify')).toHaveLength(before + 1);
}
const said = () => screen.queryByRole('alert')?.textContent ?? null;

describe.each([['the page', page], ['the dialog', dialog]])('%s', (_name, ui) => {
  it('goes on with the code that was sent after a reload', async () => {
    answer = (path) => (path === 'verify' ? { status: 400, body: { reason: 'invalid_code' } } : challenge('h1'));
    (await show(ui())).unmount();
    await show(ui());
    expect(asked('start')).toHaveLength(1);
    await enter('123456');
    expect(asked('verify')[0].body.handle).toBe('h1');
  });

  it.each(['۱۲۳۴۵۶', '١٢٣٤٥٦', '123 456'])('takes the code as the keyboard types it (%s)', async (typed) => {
    answer = (path) => (path === 'verify' ? { status: 400, body: { reason: 'invalid_code' } } : challenge('h1'));
    await show(ui());
    await enter(typed);
    expect(asked('verify')[0].body.code).toBe('123456');
  });

  it('shows how long to wait for the next code after a reload', async () => {
    // Within the cooldown the server refuses a second request.
    answer = (_path, nth) => (nth > 1
      ? { status: 429, body: { error: 'too_many_requests' } }
      : challenge('h1', { resendAvailableAt: new Date(Date.now() + 45_000).toISOString() }));
    (await show(ui())).unmount();
    await show(ui());
    const wait = screen.getByRole('button', { name: /Resend in \d+s/ });
    expect(wait).toHaveProperty('disabled', true);
    expect(said()).toBeNull();
  });

  it('asks for a new code once the kept one expired, is spent, or is another account\'s', async () => {
    answer = (path) => (path === 'verify' ? { status: 400, body: { reason: 'locked' } } : challenge('h1', { expiresAt: new Date(Date.now() - 1).toISOString() }));
    (await show(ui())).unmount();
    answer = (path) => (path === 'verify' ? { status: 400, body: { reason: 'locked' } } : challenge('h2'));
    const second = await show(ui());
    expect(asked('start')).toHaveLength(2);
    await enter('123456');
    await waitFor(() => expect(said()).toBe(en.auth.otpLocked));
    second.unmount();
    (await show(ui())).unmount();
    expect(asked('start')).toHaveLength(3);
    auth.user = { id: 'u2', email: 'someone@example.test' };
    await show(ui());
    expect(asked('start')).toHaveLength(4);
  });

  it('says when the mail could not be sent, on the first request and on a resend', async () => {
    answer = (path) => challenge(path, { delivered: false });
    await show(ui());
    expect(said()).toBe(en.auth.otpNotSent);
    fireEvent.click(screen.getByRole('button', { name: en.auth.otpResend }));
    await settle();
    await waitFor(() => expect(asked('resend')).toHaveLength(1));
    expect(said()).toBe(en.auth.otpNotSent);
    expect(toastMock.success).not.toHaveBeenCalled();
  });

  it('calls a code wrong only when it was', async () => {
    answer = () => ({ status: 500, body: { error: 'internal_error' } });
    const failed = await show(ui());
    expect(said()).toBe(en.auth.errGeneric);
    failed.unmount();
    answer = () => 'no answer';
    const offline = await show(ui());
    expect(said()).toBe(en.workspaceRedirect.connectionFailed);
    offline.unmount();
    answer = (path) => (path === 'verify' ? { status: 400, body: { ok: false, reason: 'invalid_code' } } : challenge('h1'));
    await show(ui());
    await enter('111111');
    await waitFor(() => expect(said()).toBe(en.auth.otpInvalidCode));
  });

  it('sends the same code again under the same id when the answer was lost', async () => {
    answer = (path, nth) => (path !== 'verify' ? challenge('h1') : nth === 1 ? 'no answer' : { status: 400, body: { reason: 'invalid_code' } });
    await show(ui());
    await enter('123456');
    await waitFor(() => expect(said()).toBe(en.workspaceRedirect.connectionFailed));
    expect(screen.getByPlaceholderText('------')).toHaveProperty('value', '123456');
    await enter('123456');
    await waitFor(() => expect(said()).toBe(en.auth.otpInvalidCode));
    await enter('123456');
    const ids = asked('verify').map((c) => c.body.requestId);
    expect(ids[1]).toBe(ids[0]);
    expect(ids[2]).not.toBe(ids[0]);
  });

  it.each([
    ['too many requests', 429, { error: 'too_many_requests' }, en.auth.otpTooManyRequests],
    ['too many from this address', 429, { error: 'Email rate limit exceeded.' }, en.auth.otpTooManyRequests],
    ['signed out meanwhile', 401, { error: 'Not authenticated' }, en.auth.errGeneric],
  ])('keeps the typed code when it was not judged (%s)', async (_why, status, body, words) => {
    answer = (path, nth) => (path !== 'verify' ? challenge('h1') : nth === 1 ? { status, body } : { status: 400, body: { reason: 'expired' } });
    await show(ui());
    await enter('123456');
    await waitFor(() => expect(said()).toBe(words));
    const field = screen.getByPlaceholderText('------');
    expect(field).toHaveProperty('value', '123456');
    // Sent again as it stands; judged, it goes.
    fireEvent.click(screen.getByRole('button', { name: en.auth.otpVerifyButton }));
    await waitFor(() => expect(said()).toBe(en.auth.otpExpired));
    expect(asked('verify').map((c) => c.body.code)).toEqual(['123456', '123456']);
    expect(field).toHaveProperty('value', '');
  });

  it('asks for a new code when the one it shows was replaced elsewhere', async () => {
    answer = (path, nth) => (path === 'resend' ? { status: 409, body: { error: 'not_found' } } : challenge(`h${nth}`));
    await show(ui());
    fireEvent.click(screen.getByRole('button', { name: en.auth.otpResend }));
    await settle();
    await waitFor(() => expect(asked('start')).toHaveLength(2));
    await waitFor(() => expect(toastMock.success).toHaveBeenCalledWith(en.auth.otpResent));
    expect(said()).toBeNull();
    answer = () => ({ status: 400, body: { reason: 'invalid_code' } });
    await enter('123456');
    expect(asked('verify')[0].body.handle).toBe('h2');
  });

  it('enters the code another device asked for, counts down to the next and says nothing was sent', async () => {
    answer = (path) => (path === 'resend' ? { status: 409, body: { error: 'not_found' } } : path === 'verify'
      ? { status: 400, body: { reason: 'invalid_code' } }
      : challenge('other', { alreadySent: true, resendAvailableAt: new Date(Date.now() + 40_000).toISOString() }));
    localStorage.setItem('email-otp-challenge', JSON.stringify({ account: 'u1:owner@example.test', challenge: challenge('mine').body }));
    await show(ui());
    fireEvent.click(screen.getByRole('button', { name: en.auth.otpResend }));
    await settle();
    const wait = new RegExp(en.auth.otpResendIn.replace('{seconds}', '\\d+'));
    expect(await screen.findByRole('button', { name: wait })).toHaveProperty('disabled', true);
    expect(said()).toBeNull();
    expect(toastMock.success).not.toHaveBeenCalled();
    await enter('123456');
    expect(asked('verify')[0].body.handle).toBe('other');
  });
});

it('a code asked for on the page can be entered in the dialog', async () => {
  answer = () => challenge('h1');
  (await show(page())).unmount();
  await show(dialog());
  expect(asked('start')).toHaveLength(1);
});

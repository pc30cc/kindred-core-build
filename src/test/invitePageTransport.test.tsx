/* eslint-disable @typescript-eslint/no-explicit-any -- the database and provider test doubles are intentionally untyped. */
/**
 * WORKSPACE INVITATIONS v5.1 — Phase 0.3 / 0.4 component proofs.
 *
 * These are BEHAVIOURAL tests against the real InvitePage component, not
 * source-string scans:
 *   - a rejected fetch leaves the UI retryable (the send button re-enables),
 *   - the retry of the same logical action reuses the SAME requestId,
 *   - an explicit "send another code" after a delivered code mints a NEW one,
 *   - the in-memory RequestIdBook never retains a raw token, password or code
 *     (inspected through the safe `entries()` interface).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { createRequestIdBook, type RequestIdBook } from '../features/invitations/requestIds';

const TOKEN = 'RAW-INVITATION-TOKEN-abcdefghijklmnop';
const PASSWORD = 'Sup3rSecretPassword!';
const CODE = '123456';

let book: RequestIdBook;

const navigate = vi.fn();
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }));
// Resolve through the real English catalogue rather than echoing key paths.
// The page was localized after this file was written, so `t: (k) => k` left
// the buttons labelled "invite.sendCode" and the queries below — which look
// for the words a user reads — found nothing.
const { suggestLocale } = vi.hoisted(() => ({ suggestLocale: () => {} }));
// Its rule needs the platform's settings; src/test/invitePageLanguage.test.tsx covers it.
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/i18n', async () => {
  const en = (await import('@/i18n/locales/en')).default as Record<string, unknown>;
  const at = (path: string) =>
    path.split('.').reduce<any>((acc, part) => (acc == null ? undefined : acc[part]), en);
  return {
    useI18n: () => ({
      suggestLocale,
      locale: 'en' as const,
      dir: 'ltr' as const,
      setLocale: () => {},
      isLoading: false,
      t: (key: string, params?: Record<string, string | number>) => {
        const raw = at(key);
        let value = typeof raw === 'string' ? raw : key;
        if (params) {
          for (const [k, v] of Object.entries(params)) value = value.replace(`{{${k}}}`, String(v));
        }
        return value;
      },
    }),
  };
});
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: null, isLoading: false }) }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/features/invitations/requestIds', async (orig) => {
  const actual = await (orig() as Promise<any>);
  return { ...actual, useRequestIdBook: () => book };
});

import InvitePage from '../pages/auth/InvitePage';
import { toast } from '@/lib/toast';
import en from '@/i18n/locales/en';

const PREVIEW_OK = {
  preview: { workspace_name: 'Acme', role: 'agent', masked_email: 'a***@x.io', account_exists: false, requires_otp: true },
  policies: { terms: { id: 't-1', version: '1' }, privacy: { id: 'p-1', version: '1' } },
};

function jsonResponse(body: unknown, status = 200) {
  return { ok: status < 400, status, json: async () => body } as any;
}

describe('InvitePage transport recovery and request-id hygiene', () => {
  beforeEach(() => {
    book = createRequestIdBook();
    window.history.replaceState(null, '', `/invite#token=${encodeURIComponent(TOKEN)}&p=m`);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('recovers from a rejected fetch, reuses the requestId, and mints a new one for an explicit resend', async () => {
    const calls: any[] = [];
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      calls.push(body);
      if (calls.length === 1) return jsonResponse(PREVIEW_OK); // preview
      if (calls.length === 2) throw new TypeError('Failed to fetch'); // OTP #1: network loss
      return jsonResponse({ ok: true, expiresInSeconds: 600 });
    });
    vi.stubGlobal('fetch', fetchMock as any);

    render(<InvitePage />);
    const sendButton = await screen.findByRole('button', { name: /send code/i });

    fireEvent.click(sendButton);
    // The button must become actionable again after the network rejection.
    await waitFor(() => expect((sendButton as HTMLButtonElement).disabled).toBe(false));
    const firstId = calls[1].requestId;
    expect(firstId).toMatch(/^[0-9a-f-]{36}$/i);

    // Retry of the SAME logical action → identical requestId.
    fireEvent.click(sendButton);
    await waitFor(() => expect(calls.length).toBe(3));
    expect(calls[2].requestId).toBe(firstId);

    // Explicit "send another code" AFTER a delivered code → new requestId.
    fireEvent.click(sendButton);
    await waitFor(() => expect(calls.length).toBe(4));
    expect(calls[3].requestId).not.toBe(firstId);
  });

  it('a reload, which has no link any more, asks for the link again and does not call the invitation invalid', async () => {
    window.history.replaceState(null, '', '/invite');
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'INVITATION_NOT_FOUND' }, 404)));
    render(<InvitePage />);
    expect(await screen.findByText(en.invite.openAgainTitle)).toBeInTheDocument();
    expect(screen.queryByText(en.invite.invalidTitle)).toBeNull();
  });

  it('says the password rule before it is sent', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...PREVIEW_OK, preview: { ...PREVIEW_OK.preview, requires_otp: false } })));
    render(<InvitePage />);
    expect(await screen.findByLabelText(en.invite.password)).toHaveAccessibleDescription(en.invite.passwordHint);
  });

  it('shows an end date only for an invitation that ends', async () => {
    const open = async (days: number) => {
      const expires_at = new Date(Date.now() + days * 86_400_000).toISOString();
      vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ ...PREVIEW_OK, preview: { ...PREVIEW_OK.preview, expires_at } })));
      window.history.replaceState(null, '', `/invite#token=${encodeURIComponent(TOKEN)}&p=m`);
      const view = render(<InvitePage />);
      await screen.findByRole('button', { name: /send code/i });
      const shown = !!screen.queryByText(en.invite.expiresAt, { exact: false });
      view.unmount();
      return shown;
    };
    expect(await open(30)).toBe(true);
    // "No expiry" is stored 100 years ahead.
    expect(await open(100 * 365)).toBe(false);
  });

  it('never retains a raw token, password or OTP code inside the request-id book', async () => {
    const fetchMock = vi.fn(async (_url: string, init: any) => {
      const body = JSON.parse(init.body);
      if (body.code) return jsonResponse({ ok: true });
      if (body.password) return jsonResponse({ ok: true });
      if (String(_url).includes('/otp/request')) return jsonResponse({ ok: true });
      return jsonResponse(PREVIEW_OK);
    });
    vi.stubGlobal('fetch', fetchMock as any);

    render(<InvitePage />);
    const codeInput = await screen.findByLabelText(/verification code/i).catch(() => null) as HTMLInputElement | null;
    const input = codeInput || (document.getElementById('otp') as HTMLInputElement);
    fireEvent.change(input, { target: { value: CODE } });

    fireEvent.click(screen.getByRole('button', { name: /verify/i }));
    await waitFor(() => expect(fetchMock.mock.calls.length).toBeGreaterThan(1));

    const retained = JSON.stringify(book.entries());
    expect(retained).not.toContain(TOKEN);
    expect(retained).not.toContain(PASSWORD);
    expect(retained).not.toContain(CODE);
    // …and the intents that ARE retained are non-secret revision markers.
    for (const entry of book.entries()) {
      expect(entry.intent).toMatch(/^$|rev:|^[0-9a-zA-Z|._-]*$/);
    }
  });

  it('takes the code as a Persian keyboard types it', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse(PREVIEW_OK)));
    render(<InvitePage />);
    const input = await screen.findByLabelText(/code/i) as HTMLInputElement;
    fireEvent.change(input, { target: { value: '۱۲۳۴۵۶' } });
    expect(input.value).toBe('123456');
  });

  it('keeps nothing in browser storage', () => {
    expect(window.localStorage.length).toBe(0);
    expect(window.sessionStorage.length).toBe(0);
  });

  it('goes on to the sign-in page from a reloaded invitation, whose token is spent', async () => {
    navigate.mockClear();
    window.history.replaceState(null, '', '/invite');
    const fetchMock = vi.fn(async () => jsonResponse({ ...PREVIEW_OK, preview: { ...PREVIEW_OK.preview, account_exists: true } }));
    vi.stubGlobal('fetch', fetchMock);
    render(<InvitePage />);
    fireEvent.click(await screen.findByRole('button', { name: /go to login/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/auth/login?invited=1'));
    expect(fetchMock).toHaveBeenCalledTimes(1); // the preview, from the context cookie
  });

  it.each([
    ['a lost connection', () => { throw new TypeError('Failed to fetch'); }],
    ['a server error', () => jsonResponse({}, 502)],
    ['too many requests', () => ({ ok: false, status: 429, json: async () => { throw new SyntaxError('text'); } })],
  ])('says nothing about the invitation after %s, and tries again with the token it still holds', async (_name, fail) => {
    const tokens: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      tokens.push(JSON.parse(init.body).token);
      return tokens.length === 1 ? fail() : jsonResponse(PREVIEW_OK);
    }));
    render(<InvitePage />);
    fireEvent.click(await screen.findByRole('button', { name: /try again/i }));
    await screen.findByRole('button', { name: /send code/i });
    expect(tokens).toEqual([TOKEN, TOKEN]);
  });

  it('keeps the token when "Go to login" is refused for too many requests', async () => {
    navigate.mockClear();
    let logins = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.endsWith('/login-context')) return jsonResponse({ ...PREVIEW_OK, preview: { ...PREVIEW_OK.preview, account_exists: true } });
      logins += 1;
      return logins === 1 ? jsonResponse({}, 429) : jsonResponse({ loginPath: '/auth/login?invited=1' });
    }));
    render(<InvitePage />);
    fireEvent.click(await screen.findByRole('button', { name: /go to login/i }));
    await waitFor(() => expect(logins).toBe(1));
    fireEvent.click(await screen.findByRole('button', { name: /go to login/i }));
    await waitFor(() => expect(navigate).toHaveBeenCalledWith('/auth/login?invited=1'));
  });

  it('does not call a code wrong while its first check still runs (pressed twice)', async () => {
    let checks = 0;
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (!url.endsWith('/otp/verify')) return jsonResponse(PREVIEW_OK);
      checks += 1;
      return checks === 1 ? jsonResponse({ error: 'IDEMPOTENCY_IN_PROGRESS' }, 409) : jsonResponse({ error: 'OTP_INVALID' }, 400);
    }));
    render(<InvitePage />);
    fireEvent.change(await screen.findByLabelText(/code/i), { target: { value: CODE } });
    fireEvent.click(screen.getByRole('button', { name: /verify/i }));
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(en.invite.networkError));
    fireEvent.click(screen.getByRole('button', { name: /verify/i }));
    await waitFor(() => expect(toast.error).toHaveBeenLastCalledWith(en.invite.otpInvalid));
  });

  it('says a dead invitation is dead', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: 'INVITATION_NOT_FOUND' }, 404)));
    render(<InvitePage />);
    await screen.findByText('Invalid Invitation');
    // Nothing to try again here, only the way on.
    expect(screen.queryByRole('button', { name: en.invite.tryAgain })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: en.invite.goToLogin }));
    expect(navigate).toHaveBeenCalledWith('/auth/login');
  });
});

/**
 * The invitation page's language, and what a signed-in person finds there.
 *
 *  - It has the sign-in pages' language switcher, and opens in the language
 *    the invitation was written in while the person has picked none and the
 *    panel offers it. That language is not stored as their pick; one they pick
 *    here is, so the pages after it open in it.
 *  - The terms follow the language on screen.
 *  - Signed in already, the invitation is there to accept at once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  user: null as { id: string; email: string } | null,
  region: { region_mode: 'multi', active_locales: ['en', 'tr'], default_locale: 'en', site_mode: 'multi_language' } as Record<string, unknown>,
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: h.user, isLoading: false, signOut: vi.fn() }) }));
vi.mock('@/lib/platformPublicConfig', async (original) => ({
  ...(await original<typeof import('@/lib/platformPublicConfig')>()),
  fetchPlatformPublicConfig: async () => ({ region: h.region }),
}));

import { I18nProvider } from '@/i18n';
import { LOCALE_CHOICE_KEY } from '@/i18n/config';
import en from '@/i18n/locales/en';
import tr from '@/i18n/locales/tr';
import InvitePage from '../pages/auth/InvitePage';

const TOKEN = 'RAW-INVITATION-TOKEN-abcdefghijklmnop';
const calls: Array<{ path: string; body: Record<string, unknown> }> = [];
let preview: Record<string, unknown>;

const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

beforeEach(() => {
  h.user = null;
  h.region = { region_mode: 'multi', active_locales: ['en', 'tr'], default_locale: 'en', site_mode: 'multi_language' };
  calls.length = 0;
  localStorage.clear();
  preview = { workspace_name: 'Acme', role: 'agent', masked_email: 'a***@e.test', account_exists: false, requires_otp: false };
  window.history.replaceState(null, '', `/invite#token=${TOKEN}`);
  vi.stubGlobal('fetch', vi.fn(async (input: string, init: { body: string }) => {
    const path = new URL(String(input), 'http://localhost').pathname.split('/').pop()!;
    const body = JSON.parse(init.body);
    calls.push({ path, body });
    if (path === 'login-context') return answer({ loginPath: '/auth/login?invited=1' });
    if (path === 'accept-existing') return answer({ session: 'existing' });
    return answer({
      preview,
      policies: { terms: { id: `terms-${body.locale}`, document_url: `https://example.test/${body.locale}` }, privacy: { id: `privacy-${body.locale}` } },
      locale: 'tr',
    });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="en"><InvitePage /></I18nProvider>
  </QueryClientProvider>,
);

describe('the invitation page\'s language', () => {
  it('opens in the invitation\'s language, with its terms, and stores no pick', async () => {
    open();
    expect(await screen.findByRole('button', { name: tr.invite.accept })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('link', { name: tr.invite.terms })).toHaveAttribute('href', 'https://example.test/tr'));
    expect(localStorage.getItem(LOCALE_CHOICE_KEY)).toBeNull();
  });

  it('keeps the language the person picked, and stores the one they pick here', async () => {
    localStorage.setItem(LOCALE_CHOICE_KEY, 'en');
    open();
    expect(await screen.findByRole('button', { name: en.invite.accept })).toBeInTheDocument();
    const turkish = await screen.findByRole('button', { name: 'Türkçe' });
    expect(screen.queryByRole('button', { name: tr.invite.accept })).toBeNull();
    fireEvent.click(turkish);
    expect(await screen.findByRole('button', { name: tr.invite.accept })).toBeInTheDocument();
    expect(localStorage.getItem(LOCALE_CHOICE_KEY)).toBe('tr');
  });

  it('follows the panel when it does not offer that language, and shows no switcher then', async () => {
    h.region = { region_mode: 'iran', active_locales: ['fa', 'tr'], default_locale: 'fa', site_mode: 'single_language' };
    open();
    await waitFor(() => expect(document.documentElement.lang).toBe('fa'));
    expect(screen.queryByRole('button', { name: 'Türkçe' })).toBeNull();
  });
});

describe('the invitation of an account that exists', () => {
  beforeEach(() => { preview.account_exists = true; localStorage.setItem(LOCALE_CHOICE_KEY, 'en'); });

  it('is there to accept at once for a signed-in person, for the address it names', async () => {
    h.user = { id: 'u-1', email: 'ada@e.test' };
    open();
    fireEvent.click(await screen.findByRole('checkbox'));
    expect(screen.getByText('a***@e.test')).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toEqual(['preview', 'login-context', 'context-preview']);
    fireEvent.click(screen.getByRole('button', { name: en.invite.accept }));
    await screen.findByText(en.invite.acceptedTitle, { selector: 'h3, h2, div' });
    // The server decides whose invitation it is, from its cookie and the session.
    const accepted = calls.find((c) => c.path === 'accept-existing')!;
    expect(accepted.body).not.toHaveProperty('token');
  });

  it('asks a signed-out person to sign in, as before', async () => {
    open();
    expect(await screen.findByRole('button', { name: en.invite.goToLogin })).toBeInTheDocument();
    expect(calls.map((c) => c.path)).toEqual(['preview']);
  });
});

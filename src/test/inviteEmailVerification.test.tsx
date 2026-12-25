/**
 * An existing account whose e-mail address is not verified opens an invitation
 * link that was handed over by hand: the page asks for the verification, sends
 * it, and accepts the same invitation once it is done.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
const { suggestLocale } = vi.hoisted(() => ({ suggestLocale: () => {} }));
// Its rule needs the platform's settings; src/test/invitePageLanguage.test.tsx covers it.
vi.mock('@/components/auth/LanguageSelector', () => ({ LanguageSelector: () => null }));
vi.mock('@/i18n', async () => {
  const en = (await import('@/i18n/locales/en')).default as Record<string, unknown>;
  const at = (path: string) => path.split('.').reduce<unknown>(
    (acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined), en);
  const i18n = {
    suggestLocale,
    locale: 'en' as const,
    dir: 'ltr' as const,
    setLocale: () => {},
    isLoading: false,
    t: (key: string) => { const text = at(key); return typeof text === 'string' ? text : key; },
  };
  return { useI18n: () => i18n, useTranslation: () => i18n };
});
vi.mock('@/features/auth/AuthContext', () => ({
  useAuth: () => ({ user: { id: 'u-1', email: 'ada@example.test' }, isLoading: false, signOut: vi.fn() }),
}));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import InvitePage from '../pages/auth/InvitePage';

const PREVIEW = {
  preview: { workspace_name: 'Acme', role: 'viewer', masked_email: 'a***@e.test', account_exists: true, requires_otp: false },
  policies: { terms: { id: 't-1', version: '1' }, privacy: { id: 'p-1', version: '1' } },
};
const answer = (body: unknown, status = 200) => ({ ok: status < 400, status, json: async () => body }) as unknown as Response;

let verified = false;
let method: 'link' | 'otp' = 'link';
const calls: string[] = [];

beforeEach(() => {
  verified = false;
  method = 'link';
  calls.length = 0;
  window.history.replaceState(null, '', '/invite');
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    calls.push(path);
    if (path.endsWith('/context-preview')) return answer(PREVIEW);
    if (path.endsWith('/signup-policy')) return answer({ enabled: true, method, gate: 'before' });
    if (path.endsWith('/resend-verification')) return answer({ success: true, sent: true, email: 'ada@example.test' });
    if (path.endsWith('/accept-existing')) {
      return verified ? answer({ session: 'existing' }) : answer({ error: 'email_verification_required' }, 403);
    }
    return answer({}, 404);
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

async function accept() {
  fireEvent.click(await screen.findByRole('checkbox'));
  fireEvent.click(screen.getByRole('button', { name: /accept invitation/i }));
}

describe('InvitePage, an account that is not verified yet', () => {
  it('asks for the verification, mails it, and accepts the same invitation after it', async () => {
    render(<InvitePage />);
    await accept();

    expect(await screen.findByText('Verify your email first')).toBeTruthy();
    expect(screen.queryByText(/invalid, expired, revoked/i)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Send verification email' }));
    expect((await screen.findByRole('status')).textContent).toContain('ada@example.test');
    expect(calls.some((p) => p.endsWith('/api/account/resend-verification'))).toBe(true);

    verified = true;
    fireEvent.click(screen.getByRole('button', { name: 'I verified it, continue' }));
    fireEvent.click(await screen.findByRole('button', { name: /accept invitation/i }));
    expect(await screen.findByText('Welcome aboard')).toBeTruthy();
  });

  it('offers the code instead of the link when the platform verifies by code', async () => {
    method = 'otp';
    render(<InvitePage />);
    await accept();
    expect(await screen.findByRole('button', { name: 'Verify with code' })).toBeTruthy();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Send verification email' })).toBeNull());
  });
});

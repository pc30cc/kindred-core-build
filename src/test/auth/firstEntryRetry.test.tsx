/**
 * First entry: "Try again" on the verify-your-email screen runs the
 * provisioning again (the workspace list it re-reads is still the same empty
 * list, which alone changes nothing).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const list = vi.hoisted(() => ({ data: [] as unknown[] }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
vi.mock('@/components/brand/BrandLoader', () => ({ BrandLoaderScreen: () => null }));
const user = { id: 'u1', email: 'owner@example.test' };
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user, signOut: vi.fn() }) }));
const refetch = vi.fn();
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspaces: () => ({ data: list.data, isLoading: false, refetch }) }));

const { WorkspaceRedirect } = await import('@/features/workspace/WorkspaceRedirect');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });

describe('the verify-your-email screen of the first entry', () => {
  it('provisions the workspace on "Try again", once the e-mail is verified', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 403, json: async () => ({ error: 'email_verification_required' }) })
      .mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    vi.stubGlobal('fetch', fetchMock);
    const provisions = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/workspaces/provision-account')).length;
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <I18nProvider initialLocale="en" initialTranslations={en}><WorkspaceRedirect /></I18nProvider>
      </MemoryRouter>,
    );
    await screen.findByText(en.auth.checkEmailTitle);
    expect(provisions()).toBe(1);
    fireEvent.click(screen.getByRole('button', { name: en.workspaceRedirect.tryAgain }));
    await settle();
    expect(provisions()).toBe(2);
  });
});

describe('/app for somebody with several workspaces', () => {
  const Where = () => { const { pathname, search } = useLocation(); return <output>{pathname + search}</output>; };
  const goes = (from: string) => {
    list.data = [{ id: 'w1', slug: 'own' }, { id: 'w2', slug: 'joined' }];
    render(
      <MemoryRouter initialEntries={[from]} future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <I18nProvider initialLocale="en" initialTranslations={en}><Once /><Where /></I18nProvider>
      </MemoryRouter>,
    );
    const at = screen.getByRole('status').textContent;
    list.data = [];
    cleanup();
    return at;
  };
  /** The redirect stands on /app only, as its route has it. */
  const Once = () => (useLocation().pathname.startsWith('/app') ? <WorkspaceRedirect /> : null);

  it('opens the workspace named after an invitation, else the usual one', () => {
    expect(goes('/app?workspace=w2')).toBe('/joined');
    expect(goes('/app?workspace=somebody-elses')).toBe('/own');
    expect(goes('/app/billing?callback=true')).toBe('/own/billing?callback=true');
  });
});

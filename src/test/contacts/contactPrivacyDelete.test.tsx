/**
 * Deleting a contact's data from the panel: the password, then the typed
 * confirmation, then the request with the token the password gave. Closing
 * the password step after it succeeded must not drop that token, and a
 * password typed before Cancel is gone when the dialog opens again.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toastSpy = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({
  useWorkspaceRole: () => ({ data: 'owner' }),
  isWorkspaceAdmin: () => true,
}));

const { ContactPrivacyActions } = await import('@/components/privacy/ContactPrivacyActions');

let posts: Array<{ path: string; body: Record<string, unknown> }> = [];

beforeEach(() => {
  posts = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = new URL(url, 'http://localhost').pathname;
    if (init?.method === 'POST') posts.push({ path, body: JSON.parse(String(init.body)) });
    const body = path === '/api/privacy/reauth'
      ? { token: 'tok-1', expiresAt: 1 }
      : init?.method === 'POST' ? { job: { id: 'j1' } } : { jobs: [] };
    return new Response(JSON.stringify(body), { status: 200 });
  }));
});
afterEach(() => { cleanup(); toastSpy.mockReset(); vi.unstubAllGlobals(); });

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <ContactPrivacyActions contactId="c-1" contactLabel="Sam" />
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const P = en.privacy;
const openReauth = () => fireEvent.click(screen.getByRole('button', { name: P.contact.deleteButton }));
const password = () => screen.getByLabelText(en.auth.password) as HTMLInputElement;

async function toConfirmation() {
  openReauth();
  fireEvent.change(password(), { target: { value: 'secret-1' } });
  fireEvent.click(screen.getByRole('button', { name: P.reauth.confirm }));
  return screen.findByPlaceholderText('DELETE');
}

describe('contact deletion', () => {
  it('sends the delete job with the token of the password step', async () => {
    mount();
    fireEvent.change(await toConfirmation(), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: P.confirm.delete }));
    await waitFor(() => expect(posts.map((p) => p.path)).toEqual(['/api/privacy/reauth', '/api/privacy/jobs']));
    expect(posts[1].body).toEqual({
      subject_type: 'contact', subject_id: 'c-1', action: 'delete', workspace_id: 'ws-1', reauth_token: 'tok-1',
    });
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ title: P.toast.deleteQueued })));
  });

  it('a confirmation called off sends nothing, and the next one asks for the password again', async () => {
    mount();
    await toConfirmation();
    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByPlaceholderText('DELETE')).toBeNull());
    openReauth();
    expect(password().value).toBe('');
    expect(posts.map((p) => p.path)).toEqual(['/api/privacy/reauth']);
  });

  it('Cancel on the password step keeps no typed password', async () => {
    mount();
    openReauth();
    fireEvent.change(password(), { target: { value: 'secret-1' } });
    fireEvent.click(screen.getByRole('button', { name: en.common.cancel }));
    await waitFor(() => expect(screen.queryByLabelText(en.auth.password)).toBeNull());
    openReauth();
    expect(password().value).toBe('');
  });
});

describe('contact export', () => {
  it('with nowhere to put the file, a sentence sends the person to support', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => (init?.method === 'POST'
      ? new Response(JSON.stringify({ error: 'Exports are not available right now', code: 'EXPORT_UNAVAILABLE' }), { status: 409 })
      : new Response(JSON.stringify({ jobs: [] }), { status: 200 }))));
    mount();
    fireEvent.click(screen.getByRole('button', { name: P.contact.exportButton }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(expect.objectContaining({ description: P.toast.exportUnavailable })));
  });
});

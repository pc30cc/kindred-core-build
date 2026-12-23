/**
 * The shell keeps the "new workspace" dialog mounted on every page. It asks
 * for the account only while it is open, and "no account" (404) is an answer:
 * asked once, never retried.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
const { CreateWorkspaceDialog } = await import('@/features/workspace/CreateWorkspaceDialog');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('the closed "new workspace" dialog', () => {
  it('asks nothing until it is opened, and takes a 404 for an answer', async () => {
    const fetchMock = vi.fn(async (_url: string) => ({ ok: false, status: 404, statusText: '', json: async () => ({ error: 'No account found' }) }));
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: 2, retryDelay: 1 } } });
    const dialog = (open: boolean) => (
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <QueryClientProvider client={client}>
          <I18nProvider initialLocale="en" initialTranslations={en}>
            <CreateWorkspaceDialog open={open} onOpenChange={() => undefined} />
          </I18nProvider>
        </QueryClientProvider>
      </MemoryRouter>
    );
    const asked = () => fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/api/workspaces/account')).length;
    const view = render(dialog(false));
    await new Promise((r) => setTimeout(r, 30));
    expect(fetchMock).not.toHaveBeenCalled();
    view.rerender(dialog(true));
    await waitFor(() => expect(client.getQueryData(['account', 'u1'])).toBeNull());
    await new Promise((r) => setTimeout(r, 30));
    expect(asked()).toBe(1);
  });
});

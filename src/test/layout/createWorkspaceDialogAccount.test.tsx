/**
 * The shell keeps the "new workspace" dialog mounted on every page. It asks
 * for the account only while it is open, and "no account" (404) is an answer:
 * asked once, never retried.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toastError = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: { error: toastError, success: vi.fn() } }));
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

describe('the open "new workspace" dialog', () => {
  function open(status: number) {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: false, status, statusText: '', json: async () => ({ error: 'x' }) })));
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <I18nProvider initialLocale="en" initialTranslations={en}>
            <CreateWorkspaceDialog open onOpenChange={() => undefined} />
          </I18nProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
  }

  it('tells a member without an account who creates workspaces, instead of a form that does nothing', async () => {
    open(404);
    await screen.findByText(en.workspaceCreate.ownerOnlyTitle);
    expect(screen.queryByLabelText(en.workspaceCreate.nameLabel)).toBeNull();
    expect(screen.queryByText(en.common.loadFailed)).toBeNull();
  });

  it('says so when the account could not be read', async () => {
    open(500);
    fireEvent.change(await screen.findByLabelText(en.workspaceCreate.nameLabel), { target: { value: 'Acme' } });
    const submit = screen.getByRole('button', { name: en.workspaceCreate.submit }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    // The plan's usage beside it was not read either: said, with its own retry.
    expect(screen.getByText(en.common.loadFailed)).toBeTruthy();
    expect(screen.getByRole('button', { name: en.common.retry })).toBeTruthy();
    fireEvent.click(submit);
    await waitFor(() => expect(toastError).toHaveBeenCalledWith(en.workspaceCreate.failed));
  });

  it('creates one workspace, however fast the button is pressed again', async () => {
    const created: unknown[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const answer = (body: unknown) => ({ ok: true, status: 200, statusText: '', json: async () => body });
      if (init?.method === 'POST') { created.push(init.body); return answer({ id: 'ws-2', workspaceId: 'ws-2' }); }
      if (String(url).endsWith('/api/workspaces/account')) return answer({ account: { id: 'acc-1' } });
      if (String(url).endsWith('/api/workspaces/capacity')) return answer({ used: 1, limit: 3, canCreate: true, plan: null });
      return answer({});
    }));
    render(
      <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <I18nProvider initialLocale="en" initialTranslations={en}>
            <CreateWorkspaceDialog open onOpenChange={() => undefined} />
          </I18nProvider>
        </QueryClientProvider>
      </MemoryRouter>,
    );
    fireEvent.change(await screen.findByLabelText(en.workspaceCreate.nameLabel), { target: { value: 'Second' } });
    const submit = screen.getByRole('button', { name: en.workspaceCreate.submit }) as HTMLButtonElement;
    await waitFor(() => expect(submit.disabled).toBe(false));
    fireEvent.click(submit);
    fireEvent.click(submit);
    await waitFor(() => expect(created.length).toBeGreaterThan(0));
    await new Promise((r) => setTimeout(r, 30));
    expect(created).toHaveLength(1);
  });
});

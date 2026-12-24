/**
 * The "new workspace" dialog shows the server's count: read again after a
 * workspace was created and after the server refused one at the plan's limit,
 * and never kept locked by an earlier refusal once the plan has room.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' } }) }));
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));
const { CreateWorkspaceDialog } = await import('@/features/workspace/CreateWorkspaceDialog');

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

/** The account's workspaces and its plan's limit, as the server holds them. */
const plan = { used: 1, limit: 2 };
const answer = (status: number, body: unknown) => ({ ok: status < 400, status, statusText: '', json: async () => body });
const server = async (url: string, init?: RequestInit) => {
  if (url.endsWith('/capacity')) return answer(200, { ...plan, canCreate: plan.used < plan.limit, plan: 'startup' });
  if (url.endsWith('/account')) return answer(200, { account: { id: 'acc1' } });
  if (init?.method === 'POST') {
    if (plan.used >= plan.limit) return answer(403, { error: 'workspace_limit_reached' });
    plan.used += 1;
    return answer(200, { workspaceId: 'w2' });
  }
  return answer(200, { slug: 'second' });
};

function open(client: QueryClient) {
  vi.stubGlobal('fetch', vi.fn(server));
  const onOpenChange = vi.fn();
  render(
    <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}>
      <QueryClientProvider client={client}>
        <I18nProvider initialLocale="en" initialTranslations={en}>
          <CreateWorkspaceDialog open onOpenChange={onOpenChange} />
        </I18nProvider>
      </QueryClientProvider>
    </MemoryRouter>,
  );
  return onOpenChange;
}
async function submit() {
  fireEvent.change(await screen.findByLabelText(en.workspaceCreate.nameLabel), { target: { value: 'Second' } });
  const button = screen.getByRole('button', { name: en.workspaceCreate.submit });
  await waitFor(() => expect(button).toHaveProperty('disabled', false));
  fireEvent.click(button);
}

describe('the "new workspace" dialog', () => {
  it('locks at the limit and unlocks when the plan has room again', async () => {
    Object.assign(plan, { used: 1, limit: 2 });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    open(client);
    await screen.findByText('1 / 2');
    plan.used = 2; // Another tab created one meanwhile.
    await submit();
    await screen.findByText('2 / 2');
    expect(screen.getByRole('button', { name: en.workspaceCreate.upgrade })).toBeTruthy();

    plan.limit = 5; // The owner upgraded.
    await client.invalidateQueries({ queryKey: ['workspace-capacity'] });
    await screen.findByText('2 / 5');
    expect(screen.getByLabelText(en.workspaceCreate.nameLabel)).toBeTruthy();
  });

  it('counts the workspace it has just created', async () => {
    Object.assign(plan, { used: 1, limit: 2 });
    const onOpenChange = open(new QueryClient({ defaultOptions: { queries: { retry: false } } }));
    await screen.findByText('1 / 2');
    await submit();
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    await screen.findByText('2 / 2');
  });
});

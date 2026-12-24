/**
 * Super Admin → Workspaces: a deletion is a server job, so
 *   - asking for one says it started, never that the workspace is deleted;
 *   - the workspace's page says "deleted" once the job completed, and goes
 *     back to the list;
 *   - a failed one shows its reason and can be started again, also when the
 *     admin meets it by deleting from the list.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/admin/WorkspaceBillingSummary', () => ({ default: () => null }));
vi.mock('@/features/phone-verification/AdminPhoneVerificationCard', () => ({ AdminPhoneVerificationCard: () => null }));

import AdminWorkspacesPage from '@/pages/admin/WorkspacesPage';

const ID = '11111111-1111-4111-8111-111111111111';
const ui = en.admin.workspacesPage.ui;
const page = en.admin.workspacesPage;

let status = 'active';
let job: { id: string; status: string; error_message: string | null } | null = null;
let deleteAnswer: { status: number; body: unknown } = { status: 202, body: { started: true } };
let calls: string[] = [];

const json = (body: unknown, code = 200) => new Response(JSON.stringify(body), { status: code, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  status = 'active'; job = null; calls = [];
  deleteAnswer = { status: 202, body: { started: true } };
  for (const f of Object.values(toast)) f.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const path = String(url).replace(/^.*\/api\/admin\/management/, '').replace(/\?.*$/, '');
    if (method !== 'GET') calls.push(`${method} ${path}`);
    if (method === 'DELETE') {
      if (deleteAnswer.status === 202) { status = 'deleting'; job = { id: 'j', status: 'pending', error_message: null }; }
      return json(deleteAnswer.body, deleteAnswer.status);
    }
    if (path.endsWith('/deletion-retry')) { job = { id: 'j', status: 'storage_cleanup', error_message: null }; return json({ retried: true }); }
    if (path.endsWith('/deletion-status')) return json({ job });
    if (path === '/workspaces/count') return json({ count: 1 });
    if (path === '/workspaces') return json({ workspaces: [{ id: ID, name: 'Acme', slug: 'acme', owner_id: 'o', owner_email: 'o@test.local', status, created_at: '2026-12-01T00:00:00Z' }] });
    if (path === `/workspaces/${ID}`) {
      return json({ workspace: { id: ID, name: 'Acme', slug: 'acme', owner_id: null, status, created_at: '2026-12-01T00:00:00Z' }, members: [], branding: null, widget_settings: null });
    }
    return json({});
  }));
});
afterEach(() => vi.unstubAllGlobals());

const Where = () => <output data-testid="where">{useLocation().search}</output>;
function open(path: string) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={[path]}><AdminWorkspacesPage /><Where /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
async function askToDelete() {
  const more = await screen.findByRole('button', { name: ui.moreActions });
  fireEvent.keyDown(more, { key: 'Enter' });
  fireEvent.click(await screen.findByRole('menuitem', { name: page.delete }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByRole('textbox'), { target: { value: 'acme' } });
  fireEvent.click(within(dialog).getByRole('button', { name: page.deleteDialog.confirm }));
}

describe('a workspace deletion in Super Admin', () => {
  it('says it started, and "deleted" only when the job completed', async () => {
    open(`/?id=${ID}`);
    await askToDelete();
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(ui.deletionStarted));
    expect(await screen.findByText(ui.deletingBanner)).toBeInTheDocument();
    expect(toast.success).not.toHaveBeenCalledWith(page.deleted);

    job = { id: 'j', status: 'completed', error_message: null };
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(page.deleted), { timeout: 8_000 });
    expect(screen.getByTestId('where').textContent).toBe('');
  }, 20_000);

  it('a failed one shows its reason and can be started again', async () => {
    status = 'deleting';
    job = { id: 'j', status: 'failed', error_message: 'storage list failed: 403' };
    open(`/?id=${ID}`);
    expect(await screen.findByText('storage list failed: 403')).toBeInTheDocument();
    expect(screen.queryByText(ui.deletingBanner)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: ui.retryDeletion }));
    expect(await screen.findByText(ui.deletingBanner)).toBeInTheDocument();
    expect(calls).toEqual([`POST /workspaces/${ID}/deletion-retry`]);
  });

  it('deleting from the list a workspace whose deletion failed opens its page', async () => {
    status = 'deleting';
    job = { id: 'j', status: 'failed', error_message: 'storage list failed: 403' };
    deleteAnswer = { status: 409, body: { error: 'stuck', retry_endpoint: '/x' } };
    open('/');
    await askToDelete();
    expect(await screen.findByRole('button', { name: ui.retryDeletion })).toBeInTheDocument();
    expect(toast.error).toHaveBeenCalledWith(ui.deletionFailed);
  });

  it('the list marks a workspace that is being deleted', async () => {
    status = 'deleting';
    open('/');
    expect(await screen.findByText(ui.deleting)).toBeInTheDocument();
  });
});

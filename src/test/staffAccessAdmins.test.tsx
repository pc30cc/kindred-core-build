/**
 * Admins are the owner's to manage (server/routes/workspaceMembers.ts). The
 * Staff access page offers an admin neither the admin role nor a menu on
 * another admin, and a refusal that arrives anyway is told in the panel's
 * words.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
const auth = vi.hoisted(() => ({ user: { id: 'u-admin' } }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
  useWorkspacePath: () => (p: string) => p,
  useWorkspaces: () => ({ data: [] }),
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));

import StaffAccessPage from '@/pages/app/settings/StaffAccessPage';
import { InvitationFormDialog } from '@/features/invitations/InvitationManagement';

const member = (user_id: string, role: string) => ({ id: `m-${user_id}`, user_id, role, profile: { full_name: user_id } });
const MEMBERS = [member('u-owner', 'owner'), member('u-admin', 'admin'), member('u-admin-2', 'admin'), member('u-viewer', 'viewer')];
let changed: { status: number; body: unknown };

beforeEach(() => {
  auth.user = { id: 'u-admin' };
  changed = { status: 200, body: { ok: true } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method && init.method !== 'GET') return new Response(JSON.stringify(changed.body), { status: changed.status });
    const path = String(input);
    if (path.includes('/api/workspace-members')) return new Response(JSON.stringify({ members: MEMBERS }), { status: 200 });
    if (path.includes('/api/workspace-invitations')) return new Response(JSON.stringify({ invitations: [] }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

function show(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<MemoryRouter><QueryClientProvider client={client}>{node}</QueryClientProvider></MemoryRouter>);
}

/** The menu button on a member's line, or null. */
async function menuOf(name: string): Promise<HTMLElement | null> {
  const line = (await screen.findByText(name)).closest('div.px-4') as HTMLElement;
  return within(line).queryByRole('button');
}

async function openMenu(name: string): Promise<string[]> {
  fireEvent.keyDown((await menuOf(name))!, { key: 'Enter' });
  return (await screen.findAllByRole('menuitem')).map((i) => i.textContent ?? '');
}

describe('Staff access: who manages admins', () => {
  it('an admin has no menu on another admin and no admin role to give', async () => {
    show(<StaffAccessPage />);
    expect(await menuOf('u-admin-2')).toBeNull();
    expect(await menuOf('u-owner')).toBeNull();
    // Seven staff roles, less "admin", then ban and remove.
    expect(await openMenu('u-viewer')).toHaveLength(8);
  });

  it('the owner manages admins and may make one', async () => {
    auth.user = { id: 'u-owner' };
    show(<StaffAccessPage />);
    expect(await menuOf('u-admin-2')).not.toBeNull();
    expect(await openMenu('u-viewer')).toHaveLength(9);
  });

  it('says who may, when the server refuses it', async () => {
    changed = { status: 403, body: { error: 'FORBIDDEN_ROLE_ESCALATION' } };
    show(<StaffAccessPage />);
    await openMenu('u-viewer');
    fireEvent.click(screen.getByText('staffAccess.removeMember'));
    // The question comes first; nothing was sent before the yes.
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
    fireEvent.click(await screen.findByRole('button', { name: 'memberRemove.confirm' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('staffAccess.adminsByOwner'));
    for (const words of [en, fa, tr]) expect(words.staffAccess.adminsByOwner).toBeTruthy();
  });

  it('the invitation form starts an admin on a role they may give', () => {
    const form = (grantsAdmin: boolean) => show(
      <InvitationFormDialog workspaceId="ws-1" mode="staff" invitation={null} grantsAdmin={grantsAdmin}
        onClose={() => {}} onCreated={() => {}} onEdited={() => {}} />);
    form(false);
    expect(screen.getAllByText('invitations.roles.marketing_manager').length).toBeGreaterThan(0);
    expect(screen.queryByText('invitations.roles.admin')).toBeNull();
    cleanup();
    form(true);
    expect(screen.getAllByText('invitations.roles.admin').length).toBeGreaterThan(0);
  });
});

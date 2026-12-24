/**
 * Team & departments: a member's line shows the departments the server has
 * after every change to them (an assignment from either dialog, a deletion),
 * and so does every other list of departments on the page.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-owner' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
  useWorkspacePath: () => (p: string) => p,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/features/invitations/InvitationManagement', () => ({ InvitationManagement: () => null }));
vi.mock('@/components/members/MemberChatRouting', () => ({ ChatReceiversNote: () => null, MemberChatRoutingControls: () => null }));
vi.mock('@/components/members/SeatLocked', () => ({ SeatLockedBadge: () => null, SeatLockedSummary: () => null }));
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCapabilities: () => ({}), useCallCenterSettings: () => ({}), useUpdateCallCenterSettings: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/hooks/useEntitlements', () => ({ useWorkspaceEffectiveEntitlements: () => ({}) }));
vi.mock('@/hooks/useWidgetSettings', () => ({ useWidgetSettings: () => ({}) }));
vi.mock('@/hooks/useChatRouting', () => ({ useChatRoutingPolicy: () => ({}) }));
vi.mock('@/hooks/useTeamPresence', () => ({ useTeamPresence: () => ({}), presenceMap: () => new Map() }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({
  useWorkspaceMembers: () => ({ data: [{ user_id: 'u-sara', role: 'agent', full_name: 'Sara in the picker' }] }),
}));

const { default: TeamDepartmentsPage } = await import('@/pages/app/settings/TeamDepartmentsPage');

let inSales: boolean;
let sales: boolean;

beforeEach(() => {
  inSales = false;
  sales = true;
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const method = init?.method ?? 'GET';
    if (url.includes('/user/u-sara/departments')) {
      if (method === 'PUT') { inSales = JSON.parse(String(init?.body)).department_ids.length > 0; return answer({ ok: true }); }
      return answer({ department_ids: inSales ? ['d-1'] : [] });
    }
    if (url.includes('/d-1/members')) {
      if (method !== 'GET') { inSales = String(init?.body).includes('u-sara'); return answer({ ok: true }); }
      return answer({ user_ids: inSales ? ['u-sara'] : [] });
    }
    if (url.includes('/workspace-departments/ws-1/d-1') && method === 'DELETE') { sales = false; return answer({ ok: true }); }
    if (url.includes('/workspace-departments/ws-1')) {
      return answer({ departments: sales ? [{ id: 'd-1', name: 'Sales', enabled: true, sort_order: 0 }] : [] });
    }
    if (url.includes('/workspace-members')) {
      return answer({ members: [
        { id: 'm-1', user_id: 'u-sara', role: 'agent', department_names: inSales && sales ? ['Sales'] : [], profile: { full_name: 'Sara' } },
      ] });
    }
    return answer({});
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

/** The department pill on Sara's line. */
const pill = () => screen.getByTitle(/^(teamDept\.noDeptTooltip|Sales)$/);

async function mount() {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><TeamDepartmentsPage /></QueryClientProvider>
    </MemoryRouter>,
  );
  await screen.findByText('Sara');
  await screen.findByText('Sales', { selector: '*' });
}

describe("a member's departments on the team list", () => {
  it('follow an assignment from the member\'s dialog', async () => {
    await mount();
    expect(pill()).toHaveTextContent('teamDept.generalPool');
    fireEvent.click(pill());
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByText('teamDept.save'));
    await waitFor(() => expect(pill()).toHaveTextContent('Sales'));
  });

  it('follow an assignment from the department\'s dialog, and its deletion', async () => {
    await mount();
    fireEvent.click(screen.getByText('teamDept.membersBtn'));
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByText('teamDept.save'));
    await waitFor(() => expect(pill()).toHaveTextContent('Sales'));

    vi.stubGlobal('confirm', () => true);
    fireEvent.click(screen.getByText('teamDept.editBtn').nextElementSibling!);
    await waitFor(() => expect(pill()).toHaveTextContent('teamDept.generalPool'));
  });
});

/**
 * Team & departments: a member's line shows the departments the server has
 * after every change to them (an assignment from either dialog, a deletion),
 * and so does every other list of departments on the page. A dialog's save
 * replaces the whole set, so it waits until the set is read. A refusal is said
 * in words, never as the server's code or body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

// Its own test: src/test/contentTranslation/translateLink.test.tsx.
vi.mock('@/features/contentTranslation/TranslateLink', () => ({ TranslateLink: () => null }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string, v?: { name?: string }) => (v?.name ? `${k} ${v.name}` : k), locale: 'en', dir: 'ltr' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-owner' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
  useWorkspacePath: () => (p: string) => p,
}));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/features/invitations/InvitationManagement', () => ({
  InvitationManagement: ({ onCreateDepartment }: { onCreateDepartment?: () => void }) => <button onClick={onCreateDepartment}>first department</button>,
}));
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
/** Answers in place of the usual one, by method and the end of the path. */
let instead: Map<string, () => Promise<Response> | Response>;
const saves = () => vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === 'PUT').map(([, init]) => JSON.parse(String(init?.body)));
const refusal = (status: number, body: unknown) => () =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

beforeEach(() => {
  inSales = false;
  sales = true;
  instead = new Map();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } });
    const method = init?.method ?? 'GET';
    for (const [what, reply] of instead) {
      const [m, path] = what.split(' ');
      if (m === method && url.split('?')[0].endsWith(path)) return reply();
    }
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

async function chooseOnSara(item: string) {
  const menu = (await screen.findAllByRole('button', { hidden: true })).find((b) => b.getAttribute('aria-haspopup') === 'menu')!;
  fireEvent.keyDown(menu, { key: 'Enter' });
  fireEvent.click(await screen.findByText(item));
}

describe('removing and suspending a member', () => {
  const changes = () => vi.mocked(fetch).mock.calls.filter(([, init]) => ['DELETE', 'PATCH'].includes(init?.method ?? ''))
    .map(([url, init]) => `${init?.method} ${String(url).split('?')[0]}`);

  for (const [item, title, confirm, sent] of [
    ['teamDept.removeMember', 'memberRemove.confirmTitle Sara', 'memberRemove.confirm', 'DELETE /api/workspace-members/m-1'],
    ['memberBan.banAction', 'memberBan.confirmTitle Sara', 'memberBan.confirm', 'PATCH /api/workspace-members/m-1/suspension'],
  ]) {
    it(`${item}: asks first, by name, and does nothing without a yes`, async () => {
      await mount();
      await chooseOnSara(item);
      expect(await screen.findByRole('alertdialog', { name: title })).toBeTruthy();
      fireEvent.click(screen.getByRole('button', { name: 'memberBan.cancel' }));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
      expect(changes()).toEqual([]);

      await chooseOnSara(item);
      fireEvent.click(await screen.findByRole('button', { name: confirm }));
      await waitFor(() => expect(changes()).toEqual([sent]));
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
  }
});

describe('an invitation that needs the first department', () => {
  it('opens the form for one', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'first department' }));
    expect(await screen.findByRole('dialog', { name: 'teamDept.dlgNewDept' })).toBeTruthy();
  });
});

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

describe('a dialog whose list could not be read', () => {
  for (const [name, path, open] of [
    ["a department's members", '/d-1/members', () => fireEvent.click(screen.getByText('teamDept.membersBtn'))],
    ["a member's departments", '/user/u-sara/departments', () => fireEvent.click(pill())],
  ] as const) {
    it(`${name}: nothing can be chosen or saved until it is, and it can be asked again`, async () => {
      await mount();
      inSales = true;
      let fail: ((r: Response) => void) | undefined;
      instead.set(`GET ${path}`, () => new Promise<Response>((resolve) => { fail = resolve; }));
      open();
      await screen.findByText('teamDept.save');
      expect(screen.queryByRole('checkbox')).toBeNull();
      expect(screen.getByText('teamDept.save')).toBeDisabled();

      await waitFor(() => expect(fail).toBeTruthy());
      instead.clear();
      fail!(refusal(503, { error: 'unavailable' })());
      fireEvent.click(await screen.findByText('common.retry'));
      expect(await screen.findByRole('checkbox')).toBeChecked();
      fireEvent.click(screen.getByText('teamDept.save'));
      await waitFor(() => expect(saves()).toHaveLength(1));
      expect(Object.values(saves()[0])[0]).toHaveLength(1);
    });
  }
});

describe('a refusal, in words', () => {
  it('someone chosen is no longer a member: said so, and the choice starts again', async () => {
    instead.set('PUT /d-1/members', refusal(400, { error: 'not_workspace_members', invalid: ['u-sara'] }));
    await mount();
    fireEvent.click(screen.getByText('teamDept.membersBtn'));
    fireEvent.click(await screen.findByRole('checkbox'));
    fireEvent.click(screen.getByText('teamDept.save'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('settings.errors.memberGone'));
    await waitFor(() => expect(screen.getByRole('checkbox')).not.toBeChecked());
  });

  it('a validation error or a database text is a plain sentence, and a name has the length the server takes', async () => {
    instead.set('POST /workspace-departments/ws-1', refusal(400, { error: '[{"code":"too_big","maximum":64}]' }));
    await mount();
    fireEvent.click(screen.getAllByText('teamDept.newDepartment')[0]);
    const name = await screen.findByPlaceholderText('teamDept.namePlaceholder');
    expect(name).toHaveAttribute('maxlength', '64');
    fireEvent.change(name, { target: { value: 'Support' } });
    fireEvent.click(screen.getByText('teamDept.save'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('settings.errors.generic'));
  });

  it('a deleted department and a refused member action too', async () => {
    instead.set('PATCH /ws-1/d-1', refusal(404, { error: 'department_not_found' }));
    instead.set('PATCH /m-1/suspension', refusal(403, { error: 'cannot_modify_owner' }));
    await mount();
    fireEvent.click(screen.getByRole('switch'));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('settings.errors.departmentGone'));
    await chooseOnSara('memberBan.banAction');
    fireEvent.click(await screen.findByRole('button', { name: 'memberBan.confirm' }));
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('settings.errors.forbidden'));
  });
});

describe('a department on a phone', () => {
  it('its name and channels take a line of their own, the buttons the next', async () => {
    await mount();
    const row = document.querySelector('[data-department-row]')!;
    expect(row.className).toMatch(/(?:^|\s)flex-wrap(?:\s|$)/);
    expect(row.className).toMatch(/(?:^|\s)sm:flex-nowrap(?:\s|$)/);
    expect(row.firstElementChild!.textContent).toContain('Sales');
    expect(row.firstElementChild!.className).toMatch(/(?:^|\s)basis-full(?:\s|$)/);
    expect(row.firstElementChild!.lastElementChild!.className).toMatch(/(?:^|\s)flex-wrap(?:\s|$)/);
  });
});

describe('the buttons of a row, read out', () => {
  it('each names its department or its member', async () => {
    await mount();
    for (const [role, name] of [
      ['button', 'teamDept.membersBtn: Sales'], ['switch', 'teamDept.deptEnabled: Sales'], ['button', 'teamDept.editBtn: Sales'], ['button', 'common.delete: Sales'],
      ['button', 'teamDept.manageDepartments: Sara, teamDept.generalPool'], ['button', 'common.actions: Sara'],
    ] as const) expect(screen.getByRole(role, { name })).toBeTruthy();
  });

  it('a phone keeps the way to a member\'s departments', async () => {
    await mount();
    expect(pill().className).not.toMatch(/(?:^|\s)hidden(?:\s|$)/);
    expect(pill().parentElement!.className).toMatch(/(?:^|\s)basis-full(?:\s|$)/);
  });
});

describe('a department\'s name', () => {
  const save = () => screen.getByRole('button', { name: 'teamDept.save' });
  const name = () => screen.getByPlaceholderText('teamDept.namePlaceholder');

  it('is not given twice: spaces and letter case make no other name', async () => {
    await mount();
    fireEvent.click(screen.getByRole('button', { name: 'first department' }));
    await screen.findByRole('dialog', { name: 'teamDept.dlgNewDept' });
    for (const taken of ['Sales', '  sales ', 'SA LES']) {
      fireEvent.change(name(), { target: { value: taken } });
      expect(screen.getByRole('alert')).toHaveTextContent('teamDept.nameTaken');
      expect(save()).toBeDisabled();
    }
    fireEvent.change(name(), { target: { value: 'Sales EU' } });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(save()).toBeEnabled();
  });
});

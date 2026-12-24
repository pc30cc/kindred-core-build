/**
 * Editing an invitation starts from the invitation as it is: its own kind of
 * member whichever page lists it, its departments (what is saved replaces all
 * of them, so nothing is saved before they are read) and its end, sent only
 * when changed. One made without an expiry says so.
 */
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/i18n', () => {
  const t = (key: string, params?: Record<string, string>) => (params ? `${key} ${Object.values(params).join(' ')}` : key);
  return { useI18n: () => ({ locale: 'en', dir: 'ltr', t }), useTranslation: () => ({ locale: 'en', dir: 'ltr', t }) };
});
vi.mock('@/lib/toast', () => ({ toast: { error: vi.fn(), success: vi.fn() } }));

import { InvitationManagement } from '@/features/invitations/InvitationManagement';

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();
const base = {
  id: 'inv-1', status: 'pending', role: 'agent', member_type: 'customer_facing', first_name: 'Sara', last_name: 'X',
  invited_email_normalized: 'sara@example.test', created_at: '2026-12-01T00:00:00Z', notification_generation: 1,
  expires_at: inDays(100 * 365),
};

let invitation: typeof base;
let detailAnswers: Array<() => Promise<Response> | Response>;
let saved: Array<Record<string, unknown>>;
const answer = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const detail = () => answer({ invitation, deliveries: [], departmentIds: ['d-2', 'd-1'] });

beforeEach(() => {
  invitation = { ...base };
  detailAnswers = [];
  saved = [];
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('workspace-members')) return answer({ members: [{ user_id: 'me', role: 'owner' }] });
    if (url.includes('workspace-departments')) {
      return answer({ departments: ['d-1', 'd-2', 'd-3'].map((id) => ({ id, name: id, enabled: true })) });
    }
    if (init?.method === 'PATCH') { saved.push(JSON.parse(String(init.body))); return answer({ invitation }); }
    if (url.includes('/workspace-invitations/inv-1')) return (detailAnswers.shift() ?? detail)();
    return answer({ invitations: [invitation] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

async function openEdit(mode: 'staff' | 'customer_facing', first?: () => Promise<void>) {
  render(
    <MemoryRouter>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <InvitationManagement workspaceId="ws-1" mode={mode} />
      </QueryClientProvider>
    </MemoryRouter>,
  );
  await first?.();
  fireEvent.keyDown(await screen.findByTestId('invitation-actions'), { key: 'Enter' });
  fireEvent.click(await screen.findByText('invitations.actionEdit'));
  await screen.findByTestId('invitation-form');
}
const save = async () => {
  await waitFor(() => expect(screen.getByTestId('invitation-submit')).toBeEnabled());
  fireEvent.click(screen.getByTestId('invitation-submit'));
  await waitFor(() => expect(saved).toHaveLength(1));
  return saved[0];
};

describe('the edit form', () => {
  it('saves a corrected name with the departments and the end it had', async () => {
    await openEdit('customer_facing');
    fireEvent.change(screen.getByTestId('invitation-first-name'), { target: { value: 'Sahar' } });
    const body = await save();
    expect(body).toMatchObject({ firstName: 'Sahar', role: 'agent', departmentIds: ['d-1', 'd-2'] });
    expect(body).not.toHaveProperty('expiresInDays');
    expect(body).not.toHaveProperty('neverExpires');
  });

  it('adds to the departments it had', async () => {
    await openEdit('customer_facing');
    await waitFor(() => expect(screen.getByLabelText('d-1')).toBeChecked());
    fireEvent.click(screen.getByLabelText('d-3'));
    expect((await save()).departmentIds).toEqual(['d-1', 'd-2', 'd-3']);
  });

  it('saves nothing before the departments are read, and offers to read them again', async () => {
    detailAnswers = [() => answer({ error: 'INTERNAL_ERROR' }, 500)];
    await openEdit('customer_facing');
    expect(screen.getByTestId('invitation-submit')).toBeDisabled();
    fireEvent.click(await screen.findByText('common.retry'));
    expect((await save()).departmentIds).toEqual(['d-1', 'd-2']);
  });

  it('starts from the departments as they are now, not from what the open row read', async () => {
    let answerNow: ((r: Response) => void) | undefined;
    detailAnswers = [detail, () => new Promise<Response>((resolve) => { answerNow = resolve; })];
    await openEdit('customer_facing', async () => {
      fireEvent.click(await screen.findByTestId('invitation-details-toggle'));
      await screen.findByTestId('invitation-detail');
    });
    await waitFor(() => expect(answerNow).toBeTruthy());
    expect(screen.getByTestId('invitation-submit')).toBeDisabled();
    answerNow!(answer({ invitation, deliveries: [], departmentIds: ['d-3'] }));
    expect((await save()).departmentIds).toEqual(['d-3']);
  });

  it('keeps a team member one on the staff page', async () => {
    await openEdit('staff');
    expect(screen.getByTestId('invitation-role')).toHaveTextContent('invitations.roles.agent');
    expect(await save()).toMatchObject({ memberType: 'customer_facing', role: 'agent', departmentIds: ['d-1', 'd-2'] });
  });

  it('keeps a staff one on the team page', async () => {
    invitation = { ...base, role: 'viewer', member_type: 'staff' };
    await openEdit('customer_facing');
    expect(await save()).toMatchObject({ memberType: 'staff', role: 'viewer', departmentIds: [] });
  });
});

describe('the end shown', () => {
  it('is none for one made without an expiry, in the list, its details and the form', async () => {
    await openEdit('staff');
    expect(screen.getByTestId('invitation-expiry')).toHaveTextContent('invitations.expiryKeep invitations.noExpiry');
    fireEvent.click(screen.getByText('invitations.cancel'));
    fireEvent.click(screen.getByTestId('invitation-details-toggle'));
    expect(await screen.findByTestId('invitation-detail')).toHaveTextContent('invitations.noExpiry');
    expect(screen.getAllByText('invitations.noExpiry')).toHaveLength(2);
  });

  it('is its date for every other', async () => {
    invitation = { ...base, expires_at: inDays(30) };
    await openEdit('customer_facing');
    expect(screen.getByTestId('invitation-expiry')).toHaveTextContent(new Date(invitation.expires_at).toLocaleDateString('en'));
  });
});

describe('a new invitation', () => {
  it('offers to make the department it needs', async () => {
    const usual = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (input, init) =>
      (String(input).includes('workspace-departments') ? answer({ departments: [] }) : usual(input, init)));
    const onCreateDepartment = vi.fn();
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <InvitationManagement workspaceId="ws-1" mode="customer_facing" onCreateDepartment={onCreateDepartment} />
        </QueryClientProvider>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByTestId('invitation-create-button'));
    fireEvent.click(await screen.findByRole('button', { name: 'teamDept.dlgNewDept' }));
    expect(onCreateDepartment).toHaveBeenCalledTimes(1);
  });
});

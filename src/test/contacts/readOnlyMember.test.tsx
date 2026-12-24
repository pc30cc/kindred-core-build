/**
 * A member with the role "viewer" (read-only access, shared/readOnlyRole.ts)
 * sees the contacts and the canned responses without the buttons that change
 * them. Every other role sees the pages as before.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PlanLockedError } from '@/lib/contacts-api';

const h = vi.hoisted(() => ({
  role: 'viewer' as string | undefined,
  contacts: [] as Array<Record<string, unknown>>,
  contactError: null as unknown,
}));

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }),
  useI18n: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({ slug: 'acme', id: 'c-1' }),
  Link: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: 'ws-1' }),
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }),
}));
vi.mock('@/hooks/useWorkspaceRole', async (original) => ({
  ...(await original<typeof import('@/hooks/useWorkspaceRole')>()),
  useWorkspaceRole: () => ({ data: h.role }),
}));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: () => true }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useContactChannels', () => ({ useContactChannels: () => ({ data: {} }), useContactCalls: () => ({ data: [] }) }));
vi.mock('@/hooks/useVisitorNetwork', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useVisitorNetwork')>()),
  useVisitorNetworkBatchByContact: () => ({ data: {}, isPending: false }),
  useVisitorNetwork: () => ({ data: null }),
}));
vi.mock('@/hooks/useContactIp', () => ({ useContactIp: () => ({ data: undefined }) }));
vi.mock('@/hooks/usePrivacyJobs', () => ({ useCreatePrivacyJob: () => ({}), usePrivacyJobs: () => ({ data: undefined }) }));
vi.mock('@/features/contacts/ContactImportWizard', () => ({ ContactImportWizard: () => null }));
vi.mock('@/hooks/useContacts', () => ({
  useContacts: () => ({ data: h.contacts, isLoading: false }),
  useCreateContact: () => ({ mutateAsync: vi.fn() }),
  useBulkDeleteContacts: () => ({ mutateAsync: vi.fn() }),
  useContact: () => ({ data: h.contactError ? undefined : h.contacts[0], isLoading: false, error: h.contactError, refetch: vi.fn() }),
  useContactConversations: () => ({ data: [] }),
  useUpdateContact: () => ({ mutateAsync: vi.fn() }),
  useDeleteContact: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock('@/hooks/useCannedResponses', () => ({
  useCannedResponses: () => ({
    data: { items: [{ id: 'r-1', created_by: 'u-1', locale: 'en', shortcut: 'hi', title: 'Hi', body: 'Hello', is_active: true, usage_count: 0, updated_at: '2026-01-01T00:00:00Z' }] },
    isLoading: false, isError: false,
  }),
  useCreateCannedResponse: () => ({ mutate: vi.fn(), isPending: false }),
  useUpdateCannedResponse: () => ({ mutate: vi.fn(), isPending: false }),
  useDeleteCannedResponse: () => ({ mutate: vi.fn(), isPending: false }),
}));

import ContactsPage from '@/pages/app/ContactsPage';
import ContactDetailPage from '@/pages/app/ContactDetailPage';
import CannedResponsesPage from '@/pages/app/settings/CannedResponsesPage';

beforeEach(() => {
  h.role = 'viewer';
  h.contactError = null;
  h.contacts = [{ id: 'c-1', workspace_id: 'ws-1', name: 'Ada', email: 'ada@example.com', tags: [], metadata: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', locked: false }];
});

const action = (root: HTMLElement, name: string) => root.querySelector(`[data-page-action="${name}"]`);

describe('the contacts list', () => {
  it('offers a viewer neither adding, importing nor selecting', () => {
    const { container } = render(<ContactsPage />);
    expect(screen.getByText('Ada')).toBeTruthy();
    expect(action(container, 'new')).toBeNull();
    expect(action(container, 'import')).toBeNull();
    expect(container.querySelector('[data-col="select"]')).toBeNull();
    // Reading stays: the filters and the export.
    expect(action(container, 'filters')).toBeTruthy();
    expect(action(container, 'more')).toBeTruthy();
  });

  it('asks a viewer for no contacts while there are none', () => {
    h.contacts = [];
    render(<ContactsPage />);
    expect(screen.getByText('contacts.emptyTitle')).toBeTruthy();
    expect(screen.queryByText('contacts.addContact')).toBeNull();
    expect(screen.queryByText('contacts.importCsv')).toBeNull();
    expect(screen.queryByText('contacts.emptyDesc')).toBeNull();
  });

  it.each(['analyst', 'agent', 'owner', undefined])('keeps every button for %s', (role) => {
    h.role = role;
    const { container } = render(<ContactsPage />);
    expect(action(container, 'new')).toBeTruthy();
    expect(action(container, 'import')).toBeTruthy();
    expect(container.querySelector('[data-col="select"]')).toBeTruthy();
  });
});

describe('the contact page', () => {
  it('offers a viewer neither editing nor deleting', () => {
    render(<ContactDetailPage />);
    expect(screen.queryByText('contacts.edit')).toBeNull();
    expect(screen.queryByText('contacts.delete')).toBeNull();
  });

  it('nor deleting a contact the plan locks', () => {
    h.contactError = new PlanLockedError({ error: 'contact_locked', limit: 1 });
    render(<ContactDetailPage />);
    expect(screen.getByText('contacts.locked.back')).toBeTruthy();
    expect(screen.queryByText('contacts.delete')).toBeNull();
  });

  it('keeps both for another staff role', () => {
    h.role = 'analyst';
    render(<ContactDetailPage />);
    expect(screen.getByText('contacts.edit')).toBeTruthy();
    expect(screen.getByText('contacts.delete')).toBeTruthy();
  });
});

describe('the canned responses', () => {
  const buttons = () => screen.queryAllByRole('button').filter((b) => !(b as HTMLButtonElement).disabled);

  it('are read by a viewer, their own included', () => {
    render(<CannedResponsesPage />);
    expect(screen.getByText('Hi')).toBeTruthy();
    expect(screen.queryByText('canned.new')).toBeNull();
    expect(buttons()).toHaveLength(0);
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  });

  it('are added and changed by another role', () => {
    h.role = 'agent';
    render(<CannedResponsesPage />);
    expect(screen.getByText('canned.new')).toBeTruthy();
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(false);
  });
});

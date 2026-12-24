/**
 * The numbers in the Inbox's header belong to the list below it: narrowed to
 * a department, a channel or a search, they count what is still listed.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const held = vi.hoisted(() => ({ hasOlder: false }));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ isWorkspaceAdmin: () => true, useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [{ id: 'd-sales', name: 'Sales' }, { id: 'd-tech', name: 'Tech' }] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined, useToast: () => ({ toast: () => undefined, toasts: [] }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }),
}));

const conversation = (id: string, department: string, channel: string, unread: number) => ({
  id, workspace_id: 'ws-1', status: 'open', subject: `Chat ${id}`, assigned_to: 'me',
  metadata: { channel, department_id: department }, department_id: department, contacts: { name: `Person ${id}` }, contact_id: null,
  created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: unread, last_message: null,
});
vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({
    data: [
      conversation('1', 'd-sales', 'widget', 1), conversation('2', 'd-sales', 'telegram', 2),
      conversation('3', 'd-tech', 'widget', 4), conversation('4', 'd-tech', 'widget', 0),
    ],
    isLoading: false, isPlaceholderData: false, hasOlder: held.hasOlder, loadingOlder: false, loadOlder: async () => undefined,
  }),
  useConversationMessages: () => ({ data: [] }),
  useSendMessage: () => ({ isPending: false, mutateAsync: async () => ({ ok: true }) }),
  useUpdateConversation: () => ({ mutate: () => undefined, isPending: false, mutateAsync: async () => ({}) }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
  useMessageReaction: () => ({ mutate: () => undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');

vi.stubGlobal('matchMedia', (query: string) => ({
  matches: /min-width/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined,
}));

const open = (query: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[`/shop/inbox?status=all${query}`]}>
      <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
    </MemoryRouter>
  </QueryClientProvider>,
).container;

/** The rows listed, the number of them the header says, and its unread count. */
const read = (container: HTMLElement) => ({
  rows: container.querySelectorAll('[data-conv-id]').length,
  listed: container.querySelector('[data-inbox="list-count"]')?.textContent,
  unread: container.querySelector('[data-inbox="list-new"]')?.getAttribute('title') ?? null,
});

afterEach(() => { cleanup(); held.hasOlder = false; });

describe('the counts in the Inbox header', () => {
  it.each([
    ['', 4, 7], ['&department=d-sales', 2, 3], ['&department=d-tech', 2, 4],
    ['&channel=telegram', 1, 2], ['&department=d-sales&channel=widget', 1, 1],
  ])('with "%s" are those of the list', async (query, rows, unread) => {
    const container = open(query);
    await waitFor(() => expect(container.querySelector('[data-conv-id]')).toBeTruthy());
    expect(read(container)).toEqual({ rows, listed: String(rows), unread: `${unread} inbox.unread` });
  });

  it('follow the search, and say when the list goes on', async () => {
    held.hasOlder = true;
    const container = open('');
    await waitFor(() => expect(read(container).listed).toBe('4+'));
    fireEvent.change(container.querySelector('[data-inbox="search"] input') as HTMLElement, { target: { value: 'Person 4' } });
    await waitFor(() => expect(read(container)).toEqual({ rows: 1, listed: '1+', unread: null }));
  });
});

/** The Inbox's list says of a closed chat that its visitor ended it, as it says of one that closed by itself. The page's data is stubbed as in src/test/inbox/inboxHeaderCounts.test.tsx. */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, configure, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import en from '@/i18n/locales/en';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (key: string) => (en.inbox as unknown as Record<string, string>)[key.replace(/^inbox\./, '')] ?? key, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ isWorkspaceAdmin: () => true, useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined, useToast: () => ({ toast: () => undefined, toasts: [] }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({ useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }) }));

const chat = (id: string, status: string, metadata: Record<string, unknown> | null) => ({
  id, workspace_id: 'ws-1', status, subject: `Chat ${id}`, assigned_to: 'me', metadata, contacts: { name: `Visitor ${id}` }, contact_id: null,
  created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T09:00:00Z', last_message_at: '2026-12-20T09:00:00Z', unread_count: 0, last_message: null,
});
const CHATS = [
  chat('visitor', 'closed', { closed_reason: 'visitor', closed_from: 'open' }),
  chat('resolved', 'closed', { closed_reason: 'visitor', closed_from: 'resolved' }),
  chat('quiet', 'closed', { closed_reason: 'inactivity', closed_from: 'open' }),
  chat('team', 'closed', { closed_reason: 'operator', closed_from: 'open' }),
  chat('old', 'closed', null),
  chat('again', 'open', { closed_reason: 'visitor', closed_from: 'open' }),
];
vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({ data: CHATS, isLoading: false, isPlaceholderData: false, hasOlder: false, loadingOlder: false, loadOlder: async () => undefined }),
  useConversationMessages: () => ({ data: [] }), useSendMessage: () => ({ isPending: false, mutateAsync: async () => ({ ok: true }) }),
  useUpdateConversation: () => ({ mutate: () => undefined, isPending: false, mutateAsync: async () => ({}) }), useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }), useInboxTabCounts: () => ({ data: undefined }), useInboxCounts: () => ({ data: undefined }), useMessageReaction: () => ({ mutate: () => undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');
vi.stubGlobal('matchMedia', (query: string) => ({ matches: /min-width/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined }));
// A busy machine draws slower than the default second.
vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });
afterEach(cleanup);

it('beside the status of the chats their visitors ended, never beside another’s', async () => {
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shop/inbox?status=all']}><Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes></MemoryRouter>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(container.querySelectorAll('[data-conv-id]')).toHaveLength(CHATS.length));
  const says = (id: string) => [...container.querySelectorAll(`[data-conv-id="${id}"] [data-inbox^="row-closed-"]`)].map((el) => [el.getAttribute('data-inbox'), el.textContent]);
  expect(Object.fromEntries(CHATS.map(({ id }) => [id, says(id)]))).toEqual({
    visitor: [['row-closed-visitor', en.inbox.closedVisitor]], resolved: [['row-closed-visitor', en.inbox.closedVisitor]],
    quiet: [['row-closed-auto', en.inbox.closedAuto]], team: [], old: [], again: [],
  });
});

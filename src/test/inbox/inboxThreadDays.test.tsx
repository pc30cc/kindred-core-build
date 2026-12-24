/**
 * The Inbox page's words about what it shows: every day of a thread starts
 * with its divider, whatever its first row is, and the dialog of "delete all
 * conversations" says what it deletes, never the number of rows listed.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const net = vi.hoisted(() => ({ rows: [] as Array<Record<string, unknown>>, messages: [] as Array<Record<string, unknown>> }));
const t = vi.hoisted(() => (k: string, vars?: Record<string, unknown>) => (vars ? `${k} ${JSON.stringify(vars)}` : k));

vi.mock('@/hooks/useVisitorNetwork', () => ({ addVisitorNetwork: async () => undefined, fetchVisitorNetworkForConversations: async () => ({}) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: true }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: () => undefined, useToast: () => ({ toast: () => undefined, toasts: [] }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }),
}));
vi.mock('@/components/inbox/ConversationActionPanel', () => ({ ConversationActionPanel: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/GuidanceComposer', () => ({ GuidanceComposer: () => null }));
vi.mock('@/components/inbox/ConversationActivityPanel', () => ({ ConversationActivityPanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({ AiSuggestionCard: () => null }));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => null }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return { CannedResponsePicker: forwardRef(() => null) };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));
vi.mock('@/hooks/useConversations', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useConversations: () => ({ data: net.rows, isLoading: false, isPlaceholderData: false }),
  useConversationMessages: () => ({ data: net.messages }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');
vi.setConfig({ testTimeout: 20_000 });

let container: HTMLElement;
const DAY = 86_400_000;
const at = (daysAgo: number, minute: number) => new Date(new Date().setHours(12, minute, 0, 0) - daysAgo * DAY).toISOString();
const text = (id: string, when: string) => ({ id, sender_type: 'contact', sender_id: 'v', body: id, created_at: when, metadata: {} });
const notice = (id: string, when: string) => ({ ...text(id, when), sender_type: 'system', metadata: { kind: 'something_new' } });
const tap = (id: string, when: string) => ({ ...text(id, when), sender_type: 'bot', metadata: { channel_menu_event: 'true' } });

async function open(messages: Array<Record<string, unknown>>) {
  net.messages = messages;
  ({ container } = render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/shop/inbox']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  fireEvent.click(container.querySelector('[data-conv-id="A"]') as HTMLElement);
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
/** The thread from top to bottom: its dividers and its rows' texts, in order. */
function thread() {
  const all = container.querySelector('[data-inbox="messages"]')!.textContent!;
  return all.match(/inbox\.(today|yesterday)|(?:text|notice|tap)\d/g);
}

beforeEach(() => {
  net.rows = [{
    id: 'A', workspace_id: 'ws-1', status: 'open', channel: 'website', subject: 'Chat A', assigned_to: 'me', metadata: {},
    contacts: { name: 'Visitor' }, contact_id: null, created_at: at(1, 0), updated_at: at(0, 0), last_message_at: at(0, 0), unread_count: 0,
  }];
});
afterEach(() => cleanup());

it('a day that begins with a system notice has its divider above it, once', async () => {
  await open([text('text1', at(1, 1)), notice('notice2', at(0, 1)), text('text3', at(0, 2))]);
  expect(thread()).toEqual(['inbox.yesterday', 'text1', 'inbox.today', 'notice2', 'text3']);
});

it('so has one that begins with menu taps, and taps of two days are two strips', async () => {
  await open([tap('tap1', at(1, 1)), tap('tap2', at(1, 2)), tap('tap3', at(0, 1)), text('text4', at(0, 2))]);
  expect(thread()).toEqual(['inbox.yesterday', 'tap1', 'tap2', 'inbox.today', 'tap3', 'text4']);
});

it('"delete all" says it is every conversation, not how many rows this tab lists', async () => {
  const { default: en } = await import('@/i18n/locales/en');
  const { default: fa } = await import('@/i18n/locales/fa');
  const { default: tr } = await import('@/i18n/locales/tr');
  for (const locale of [en, fa, tr]) expect((locale as { inbox: { deleteAllDesc: string } }).inbox.deleteAllDesc).not.toContain('{{');

  // Also from a tab that lists nothing.
  net.rows = [];
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter initialEntries={['/shop/inbox?status=closed']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'inbox.deleteAllTip' }));
  expect(screen.getByRole('alertdialog').textContent).toContain('inbox.deleteAllDesc');
});

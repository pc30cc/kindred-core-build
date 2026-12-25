/**
 * A conversation of a messaging channel (Telegram, WhatsApp, …) in the Inbox:
 *
 *   · a reply the channel did not take says so under its bubble, with the
 *     reason in words; one still on its way, or sent, says nothing;
 *     the conversation's row in the list says the same of the last one;
 *   · a customer's file that did not come is a card with its name and the
 *     reason, and the row says so in place of "sent a file";
 *   · while the channel is disconnected a line above the composer says it,
 *     with the way to the channel's settings for owners and admins only;
 *   · the call invitation, a card in the website's chat, is offered in the
 *     website's conversations, not on a channel nor in platform support.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const held = vi.hoisted(() => ({
  role: 'owner',
  channel: 'telegram' as string | undefined,
  off: false,
  messages: [] as Array<Record<string, unknown>>,
  last: null as Record<string, unknown> | null,
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string, v?: Record<string, string>) => (v?.channel ? `${k}:${v.channel}` : k), dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ isWorkspaceAdmin: (r: string) => r === 'owner' || r === 'admin', useWorkspaceRole: () => ({ data: held.role, isSuccess: true }) }));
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
vi.mock('@/lib/planAccess', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  aiQueueVisible: () => false,
  colleaguesQueueVisible: () => false,
  needsHumanQueueVisible: () => false,
}));
// The panels around the thread read their own data; none is under test.
vi.mock('@/components/inbox/ConversationActionPanel', () => ({ ConversationActionPanel: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/GuidanceComposer', () => ({ GuidanceComposer: () => null }));
vi.mock('@/components/inbox/ConversationActivityPanel', () => ({ ConversationActivityPanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({ AiSuggestionCard: () => null }));
vi.mock('@/components/inbox/OperatorAssistPanel', () => ({ OperatorAssistPanel: () => null }));
vi.mock('@/components/inbox/SidebarCallCard', () => ({ SidebarCallCard: () => <div data-testid="call-card" /> }));
vi.mock('@/components/inbox/TeamChatPanel', () => ({ default: () => null }));
vi.mock('@/components/canned-responses/CannedResponsePicker', async () => {
  const { forwardRef } = await import('react');
  return { CannedResponsePicker: forwardRef(() => null) };
});
vi.mock('@/features/contacts/ContactDrawer', () => ({ ContactDrawer: () => null }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null }));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({
    data: [{
      id: 'c-1', workspace_id: 'ws-1', status: 'open', subject: 'Chat', assigned_to: 'me',
      metadata: held.channel ? { channel: held.channel } : {}, contacts: { name: 'Sara' }, contact_id: null,
      created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0, last_message: held.last,
    }],
    isLoading: false, isPlaceholderData: false, hasOlder: false, loadingOlder: false, loadOlder: async () => undefined,
  }),
  useConversationMessages: () => ({ data: held.messages, channelOff: held.off }),
  useSendMessage: () => ({ isPending: false, mutateAsync: async () => ({ ok: true }) }),
  useUpdateConversation: () => ({ mutate: () => undefined, isPending: false, mutateAsync: async () => ({}) }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
  useMessageReaction: () => ({ mutate: () => undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');

const reply = (id: string, metadata: Record<string, unknown> = {}) => ({
  id, conversation_id: 'c-1', sender_type: 'agent', sender_id: 'me', body: `reply ${id}`, created_at: `2026-10-25T09:00:0${id}Z`, metadata,
});

// A desktop window: on a narrow one the details beside the thread start closed.
vi.stubGlobal('matchMedia', (query: string) => ({
  matches: /min-width/.test(query), media: query, addEventListener: () => undefined, removeEventListener: () => undefined, addListener: () => undefined, removeListener: () => undefined,
}));

async function open() {
  const { container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shop/inbox?status=all']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  fireEvent.click(container.querySelector('[data-conv-id="c-1"]') as HTMLElement);
  await waitFor(() => expect(container.querySelector('[data-conv-id="c-1"][data-state="selected"]')).toBeTruthy());
  return container;
}

afterEach(() => {
  cleanup();
  Object.assign(held, { role: 'owner', channel: 'telegram', off: false, messages: [], last: null });
});

describe('a conversation of a messaging channel', () => {
  it('marks the replies the channel did not take, each with its reason', async () => {
    held.messages = [
      reply('1', { channel_delivery: 'sent' }),
      reply('2', { channel_delivery: 'failed', channel_delivery_error: 'telegram_403' }),
      reply('3', { channel_delivery: 'failed' }),
      reply('4'),
      { ...reply('5'), sender_type: 'ai', sender_id: null, metadata: { channel_delivery: 'failed', channel_delivery_error: 'telegram_disconnected' } },
    ];
    const container = await open();
    const marks = [...container.querySelectorAll('[data-reply-undelivered]')];
    // Inside a run of replies the line opens its reason.
    fireEvent.click(marks[0].querySelector('button')!);
    expect(marks.map((m) => m.textContent)).toEqual([
      'inbox.notDeliveredLineplugins.errors.provider_refused.title. plugins.errors.provider_refused.body', 'inbox.notDeliveredLine', 'inbox.notDeliveredLineplugins.errors.not_connected.title. inbox.replyRefused.openPlugin',
    ]);
  });

  it('says in the row that the last reply was not delivered', async () => {
    held.last = { body: 'سلام', sender_type: 'agent', sender_id: 'me', created_at: '2026-10-25T09:00:00Z', delivery_failure: 'blocked' };
    const row = (await open()).querySelector('[data-conv-id="c-1"]')!;
    expect(row.querySelector('[data-inbox="preview"]')!.textContent).toContain('سلام');
    expect(row.querySelector('[data-inbox="row-not-delivered"]')!.textContent?.trim()).toBe('inbox.notDelivered.blocked');
    cleanup();
    held.last = { ...held.last, delivery_failure: undefined };
    expect((await open()).querySelector('[data-inbox="row-not-delivered"]')).toBeNull();
  });

  it('shows a file that did not come by its name and the reason, in the thread and in the row', async () => {
    const missing_files = [
      { name: 'report.docx', kind: 'file', reason: 'kind', limit_mb: null },
      { name: null, kind: 'image', reason: 'fetch', limit_mb: null },
    ];
    held.last = { body: '', sender_type: 'contact', created_at: '2026-10-25T09:00:00Z', attachment_kind: null, missing_files };
    held.messages = [{ id: '1', conversation_id: 'c-1', sender_type: 'contact', sender_id: null, body: '', created_at: '2026-10-25T09:00:00Z', metadata: {}, missing_files }];
    const container = await open();
    const cards = [...container.querySelectorAll('[data-inbox="bubble"] [data-inbox="missing-file"]')];
    expect(cards.map((card) => card.getAttribute('data-reason'))).toEqual(['kind', 'fetch']);
    expect(cards[0].textContent).toContain('report.docx');
    expect(cards[1].textContent).toContain('inbox.missingFile.image');
    expect(container.querySelector('[data-inbox="bubble"] button')).toBeNull();
    expect(container.querySelector('[data-conv-id="c-1"] [data-inbox="preview"]')!.textContent).toBe('inbox.missingFile.named inbox.missingFile.unnamed'.replace(' ', '\n'));
  });

  it('says above the composer that the channel is disconnected, with the way to its settings', async () => {
    held.off = true;
    const notice = (await open()).querySelector('[data-inbox="channel-off"]')!;
    expect(notice.textContent).toContain('inbox.channelOffTitle:Telegram');
    expect(notice.querySelector('a')!.getAttribute('href')).toBe('/shop/plugins/telegram');
  });

  it('shows an operator the line without the settings, and nobody one while it is connected', async () => {
    held.off = true;
    held.role = 'agent';
    expect((await open()).querySelector('[data-inbox="channel-off"] a')).toBeNull();
    cleanup();
    held.off = false;
    expect((await open()).querySelector('[data-inbox="channel-off"]')).toBeNull();
  });
});

describe('the call invitation', () => {
  it.each([['telegram', false], ['whatsapp', false], ['x', false], ['platform_support', false], ['widget', true], [undefined, true]])(
    'in a %s conversation: %s', async (channel, offered) => {
      held.channel = channel as string | undefined;
      const container = await open();
      expect(container.querySelector('[data-inbox="info"]')).not.toBeNull();
      expect(!!container.querySelector('[data-testid="call-card"]')).toBe(offered);
    });
});

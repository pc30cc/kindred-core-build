/**
 * A reply to a chat whose channel is switched off, or no longer in the plan,
 * is refused (403 plugin_paused / plan_locked). Both composers (the Inbox
 * and the phone's thread) say so in words, name the plugin, lead an owner to
 * it, and keep what was written. It used to fail in silence.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { TRANSLATIONS } from './pluginsPages';

const state = vi.hoisted(() => ({ refusal: 'plugin_paused' as string, role: 'owner', native: false }));
const toastError = vi.hoisted(() => vi.fn());

vi.mock('@/lib/toast', () => ({ toast: Object.assign(vi.fn(), { error: toastError, success: vi.fn() }) }));
vi.mock('@/lib/native', async (orig) => ({ ...(await orig<Record<string, unknown>>()), isNativePlatform: () => state.native }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }),
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'shop' } }),
}));
vi.mock('@/hooks/useWorkspaceRole', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useWorkspaceRole: () => ({ data: state.role, isSuccess: true }),
}));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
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

const CONVERSATIONS = [{
  id: 'c1', workspace_id: 'ws-1', status: 'open', subject: 'Chat', assigned_to: 'me', metadata: { channel: 'telegram' },
  contacts: { name: 'Sara' }, contact_id: null, created_at: '2026-12-20T08:00:00Z', updated_at: '2026-12-20T09:00:00Z',
  last_message_at: '2026-12-20T09:00:00Z', unread_count: 0,
}];
vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({ data: CONVERSATIONS, isLoading: false, isPlaceholderData: false }),
  useConversationMessages: () => ({ data: [] }),
  useSendMessage: () => ({
    isPending: false,
    mutate: (_message: unknown, options: { onError?: (error: Error) => void }) => options.onError?.(new Error(state.refusal)),
  }),
  useUpdateConversation: () => ({ mutate: () => undefined, mutateAsync: async () => undefined, isPending: false }),
  useDeleteAllConversations: () => ({ mutateAsync: async () => ({ deleted: 0 }), isPending: false }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
  useMessageReaction: () => ({ mutate: () => undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');
const { default: MobileConversationPage } = await import('@/mobile/MobileConversationPage');

function Address() {
  return <output data-testid="address">{useLocation().pathname}</output>;
}

function mount(path: string, locale: Locale) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter initialEntries={[path]}>
          <Address />
          <Routes>
            <Route path="/:slug/inbox" element={<InboxPage />} />
            <Route path="/:slug/inbox/:conversationId" element={<MobileConversationPage />} />
            <Route path="/:slug/plugins/:pluginId" element={<p>the plugin</p>} />
          </Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

/** Opens the chat, writes a reply and sends it with Enter; the composer's box. */
async function replyInInbox(locale: Locale = 'en') {
  const { container } = mount('/shop/inbox?status=open', locale);
  fireEvent.click(container.querySelector('[data-conv-id="c1"]') as HTMLElement);
  const box = await waitFor(() => {
    const found = container.querySelector<HTMLTextAreaElement>('textarea');
    expect(found).toBeTruthy();
    return found!;
  });
  fireEvent.change(box, { target: { value: 'It ships today.' } });
  await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });
  return box;
}

beforeEach(() => {
  Object.assign(state, { refusal: 'plugin_paused', role: 'owner', native: false });
  toastError.mockClear();
  Element.prototype.scrollTo ??= () => undefined;
});
afterEach(cleanup);

describe('a reply to a channel that sends nothing', () => {
  it('in the Inbox: says which plugin is off, keeps the text and leads the owner to it', async () => {
    const box = await replyInInbox();
    expect(box.value).toBe('It ships today.');
    const [title, { description, action }] = toastError.mock.calls[0];
    expect(title).toBe('Telegram is switched off');
    expect(description).toBe('Your reply was not sent. What you wrote is still here.');
    expect(action.label).toBe('Open the plugin');
    act(() => action.onClick());
    expect(screen.getByTestId('address').textContent).toBe('/shop/plugins/telegram');
  });

  it('tells an operator whom to ask, with no way to a page they may not open', async () => {
    state.role = 'agent';
    state.refusal = 'plan_locked';
    await replyInInbox('fa');
    const [title, { description, action }] = toastError.mock.calls[0];
    expect(title).toBe('افزونهٔ تلگرام در پلن شما نیست');
    expect(description).toContain('مالک');
    expect(action).toBeUndefined();
  });

  it('never shows the code or the English text of any other failure', async () => {
    state.refusal = 'Send failed: 500';
    const box = await replyInInbox();
    expect(box.value).toBe('It ships today.');
    expect(toastError).toHaveBeenCalledWith('Your reply was not sent.', { description: 'What you wrote is still here.' });
  });

  it('on the phone: the same words, the text kept, and no link (it has no Plugins page)', async () => {
    state.native = true;
    const { container } = mount('/shop/inbox/c1', 'en');
    const box = container.querySelector('textarea')!;
    fireEvent.change(box, { target: { value: 'It ships today.' } });
    const send = Array.from(container.querySelectorAll('button')).find((button) => button.querySelector('.lucide-send'))!;
    await act(async () => { fireEvent.click(send); });
    expect(box.value).toBe('It ships today.');
    const [title, { action }] = toastError.mock.calls[0];
    expect(title).toBe('Telegram is switched off');
    expect(action).toBeUndefined();
  });
});

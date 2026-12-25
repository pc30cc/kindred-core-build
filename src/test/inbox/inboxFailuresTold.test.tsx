/**
 * The Inbox says when something did not work: a status, priority or tag that
 * the server refused (the row goes back to what it was), and a list or a
 * thread that could not be read, which is never drawn as an empty one.
 *
 * The real page over the real hooks; only the API's answers are the test's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const net = vi.hoisted(() => ({
  listFails: false,
  threadFails: false,
  patchFails: null as string | null,
  patches: [] as Array<Record<string, unknown>>,
}));
const toastSpy = vi.hoisted(() => vi.fn());

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  const row = {
    id: 'A', workspace_id: 'ws-1', status: 'open', priority: 'normal', tags: ['old'], channel: 'website', subject: null,
    assigned_to: 'me', metadata: {}, contacts: { name: 'Visitor A' }, contact_id: null,
    created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
  };
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      list: async () => { if (net.listFails) throw new Error('Internal error'); return { conversations: [{ ...row }] }; },
      getMessages: async () => {
        if (net.threadFails) throw new Error('Internal error');
        return { messages: [{ id: 'm1', sender_type: 'contact', body: 'hello there', created_at: '2026-10-25T09:00:00Z' }], older: null };
      },
      patchConversation: async (vars: Record<string, unknown>) => {
        net.patches.push(vars);
        if (net.patchFails) throw new Error(net.patchFails);
        return { ok: true, conversation: {} };
      },
      sendTyping: async () => undefined,
    },
  };
});
vi.mock('@/hooks/useVisitorNetwork', () => ({ addVisitorNetwork: async () => undefined, fetchVisitorNetworkForConversations: async () => ({}) }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }) }));
vi.mock('@/hooks/useBranding', () => ({ useBranding: () => ({ data: undefined }) }));
vi.mock('@/hooks/useInboxRealtime', () => ({ useInboxRealtime: () => undefined }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: undefined }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner', isSuccess: true }) }));
vi.mock('@/hooks/useInboxDepartments', () => ({ useInboxDepartments: () => ({ data: [] }) }));
vi.mock('@/hooks/useCannedResponses', () => ({ useTrackCannedResponseUse: () => ({ mutate: () => undefined }) }));
vi.mock('@/hooks/useProfile', () => ({ useProfile: () => ({ data: null }) }));
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: [] }) }));
vi.mock('@/hooks/useStickToBottom', () => ({ useStickToBottom: () => undefined }));
vi.mock('@/themes/usePanelTheme', () => ({ usePanelTheme: () => ({ theme: 'default' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: toastSpy, useToast: () => ({ toast: toastSpy, toasts: [] }) }));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ ready: true, plan: { status: 'ready', feature: () => false }, visible: () => false }),
}));
vi.mock('@/components/inbox/ConversationAssignee', () => ({ ConversationAssignee: () => null }));
vi.mock('@/components/inbox/AiGuidancePanel', () => ({ AiGuidancePanel: () => null }));
vi.mock('@/components/inbox/AiSuggestionCard', () => ({ AiSuggestionCard: () => null }));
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
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');

// The wide layout: the details are beside the thread, not in a closed drawer.
window.matchMedia = ((query: string) => ({
  matches: query.includes('min-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
})) as unknown as typeof window.matchMedia;

vi.setConfig({ testTimeout: 20_000 });
Element.prototype.scrollIntoView = () => undefined;

let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
async function mount() {
  ({ container } = render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={['/shop/inbox']}>
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await settle();
}
const thread = () => container.querySelector('[data-inbox="thread"]') as HTMLElement;
async function openA() {
  fireEvent.click(await waitFor(() => {
    const row = container.querySelector<HTMLElement>('[data-conv-id="A"]');
    if (!row) throw new Error('A is not listed yet');
    return row;
  }));
  await waitFor(() => expect(container.querySelector('[data-conv-id="A"][data-state="selected"]')).toBeTruthy());
  await settle();
}

beforeEach(() => {
  Object.assign(net, { listFails: false, threadFails: false, patchFails: null, patches: [] });
  toastSpy.mockClear();
});
afterEach(() => cleanup());

describe('a change the server refused', () => {
  const refused = { title: 'inbox.actionFailed', description: undefined, variant: 'destructive' };
  const press = async (el: HTMLElement) => { await act(async () => { fireEvent.click(el); }); await settle(); };

  it.each([
    ['resolve', () => container.querySelector('[data-inbox="resolve"]') as HTMLElement, { status: 'resolved' }],
    ['resolve on a phone', () => container.querySelector('button[aria-label="inbox.resolve"]') as HTMLElement, { status: 'resolved' }],
    ['awaiting the customer', () => screen.getByText('inbox.markAwaitingReply'), { status: 'pending' }],
    ['awaiting the customer on a phone', () => container.querySelector('button[aria-label="inbox.markAwaitingReply"]') as HTMLElement, { status: 'pending' }],
    ['a tag', () => screen.getByLabelText('inbox.removeTag'), { tags: [] }],
  ])('is told: %s', async (_name, button, change) => {
    net.patchFails = 'Internal error';
    await mount();
    await openA();
    await press(button());
    await waitFor(() => expect(toastSpy.mock.calls).toEqual([[refused]]));
    expect(net.patches).toEqual([expect.objectContaining({ conversation_id: 'A', ...change })]);
  });

  it('with the reason when the plan is one', async () => {
    net.patchFails = 'conversation_locked';
    await mount();
    await openA();
    await press(screen.getByText('inbox.resolve'));
    await waitFor(() => expect(toastSpy.mock.calls).toEqual([[{ ...refused, description: 'billing.locks.errors.conversation_locked' }]]));
  });

  it('and one that was accepted says nothing', async () => {
    await mount();
    await openA();
    await press(screen.getByText('inbox.resolve'));
    expect(net.patches).toHaveLength(1);
    expect(toastSpy).not.toHaveBeenCalled();
  });
});

describe('what could not be read', () => {
  it('a list says so, and reads again on request', async () => {
    net.listFails = true;
    await mount();
    expect(screen.queryByText('inbox.emptyNoConversations')).toBeNull();
    const notice = screen.getByRole('alert');
    expect(notice.textContent).toContain('inbox.listLoadFailed');
    net.listFails = false;
    fireEvent.click(within(notice).getByText('common.retry'));
    await waitFor(() => expect(container.querySelector('[data-conv-id="A"]')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('a thread says so, and reads again on request', async () => {
    net.threadFails = true;
    await mount();
    await openA();
    const notice = within(thread()).getByRole('alert');
    expect(notice.textContent).toContain('inbox.threadLoadFailed');
    net.threadFails = false;
    fireEvent.click(within(notice).getByText('common.retry'));
    await waitFor(() => expect(within(thread()).getByText('hello there')).toBeTruthy());
    expect(screen.queryByRole('alert')).toBeNull();
  });
});

/**
 * A link to a conversation (`/inbox?c=<id>`: a notification, "Start chat", a
 * contact's page) opens it, also when the cached list predates it or it lives
 * in another queue or with a colleague. Choosing another tab lets go of it.
 *
 * The real page over the real list hooks; only the API answers are the test's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const net = vi.hoisted(() => ({
  /** What the list answers, whatever the tab. */
  listed: [] as Array<Record<string, unknown>>,
  /** What a read by id finds, in any queue. */
  byId: {} as Record<string, Record<string, unknown>>,
  byIdFails: false,
  /** Holds list answers back until released. */
  gate: null as Promise<void> | null,
}));

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      list: async () => { const rows = net.listed.slice(); if (net.gate) await net.gate; return { conversations: rows }; },
      getConversation: async (_ws: string, id: string) => {
        if (net.byIdFails) throw new Error('Internal error');
        if (!net.byId[id]) throw new Error('conversation_not_found');
        return { conversation: { ...net.byId[id] } };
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
  useConversationMessages: () => ({ data: [] }),
  useMarkConversationSeen: () => ({ mutate: () => undefined }),
  useInboxTabCounts: () => ({ data: undefined }),
  useInboxCounts: () => ({ data: undefined }),
}));

const { default: InboxPage } = await import('@/pages/app/InboxPage');

vi.setConfig({ testTimeout: 20_000 });
// jsdom has no scrolling.
Element.prototype.scrollIntoView = () => undefined;

function row(id: string, over: Record<string, unknown> = {}) {
  return {
    id, workspace_id: 'ws-1', status: 'open', channel: 'website', subject: null,
    assigned_to: 'me', metadata: {}, contacts: { name: `Visitor ${id}` }, contact_id: null,
    created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
    ...over,
  };
}

let qc: QueryClient;
let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
/** The open thread's visitor, or null on the empty screen. */
const openThread = () => container.querySelector('[data-inbox="chat-header-mobile"]')?.textContent ?? null;

async function visit(url: string) {
  cleanup();
  ({ container } = render(
    <QueryClientProvider client={qc}>
      <MemoryRouter initialEntries={[url]}>
        <div id="topbar-page-slot" />
        <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
      </MemoryRouter>
    </QueryClientProvider>,
  ));
  await settle();
}

beforeEach(() => {
  Object.assign(net, { listed: [row('A')], byId: { A: row('A') }, byIdFails: false, gate: null });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => cleanup());

describe('a link opens its conversation', () => {
  it('that began after the cached list was read, before the list is read again and after', async () => {
    await visit('/shop/inbox?status=all');
    net.byId.NEW = row('NEW');
    net.listed = [row('NEW'), row('A')];
    let release = () => undefined as void;
    net.gate = new Promise<void>((resolve) => { release = resolve; });

    await visit('/shop/inbox?c=NEW');
    expect(container.querySelector('[data-conv-id="NEW"]')).toBeNull();
    await waitFor(() => expect(openThread()).toContain('Visitor NEW'));

    release();
    await waitFor(() => expect(container.querySelector('[data-conv-id="NEW"][data-state="selected"]')).toBeTruthy());
    await waitFor(() => expect(openThread()).toContain('Visitor NEW'));
  });

  it.each([
    ["the AI's", { ai_state: 'ai_managed', metadata: { ai_state: 'ai_managed' }, assigned_to: null }],
    ["a colleague's", { assigned_to: 'someone-else' }],
    ['a spam', { is_spam: true }],
  ])('%s conversation, which this list never holds', async (_name, over) => {
    net.byId.ELSEWHERE = row('ELSEWHERE', over);
    await visit('/shop/inbox?c=ELSEWHERE');
    await waitFor(() => expect(openThread()).toContain('Visitor ELSEWHERE'));
    // A list read again does not take it away.
    await act(async () => { await qc.invalidateQueries({ queryKey: ['conversations', 'ws-1'] }); });
    await settle();
    await waitFor(() => expect(openThread()).toContain('Visitor ELSEWHERE'));
  });

  it('and a change to the conversation is seen in it', async () => {
    net.byId.ELSEWHERE = row('ELSEWHERE', { assigned_to: 'someone-else' });
    await visit('/shop/inbox?c=ELSEWHERE');
    await waitFor(() => expect(container.querySelector('button[aria-label="inbox.resolve"]')).toBeTruthy());
    net.byId.ELSEWHERE = row('ELSEWHERE', { assigned_to: 'someone-else', status: 'resolved' });
    const { refreshConversations } = await import('@/hooks/inboxListCache');
    refreshConversations(qc, 'ws-1', ['ELSEWHERE']);
    await waitFor(() => expect(container.querySelector('button[aria-label="inbox.reopen"]')).toBeTruthy());
  });
});

describe('and lets go of it', () => {
  it('when another tab is chosen', async () => {
    net.byId.ELSEWHERE = row('ELSEWHERE', { assigned_to: 'someone-else' });
    await visit('/shop/inbox?c=ELSEWHERE');
    fireEvent.click(screen.getByRole('tab', { name: /Open/ }));
    await settle();
    await waitFor(() => expect(openThread()).toBeNull());
  });

  it('when there is no such conversation', async () => {
    await visit('/shop/inbox?c=GONE');
    await waitFor(() => expect(openThread()).toBeNull());
    expect(container.querySelector('[data-conv-id="A"]')).toBeTruthy();
  });

  it('when it is deleted, and not when it could not be read again', async () => {
    net.byId.ELSEWHERE = row('ELSEWHERE', { assigned_to: 'someone-else' });
    await visit('/shop/inbox?c=ELSEWHERE');
    await waitFor(() => expect(openThread()).toContain('Visitor ELSEWHERE'));
    const readAgain = async () => {
      await act(async () => { await qc.invalidateQueries({ queryKey: ['conversations', 'ws-1'] }); });
      await settle();
    };
    net.byIdFails = true;
    await readAgain();
    expect(openThread()).toContain('Visitor ELSEWHERE');
    Object.assign(net, { byId: {}, byIdFails: false });
    await readAgain();
    await waitFor(() => expect(openThread()).toBeNull());
  });

  it('once the list holds it: then it is a row like any other', async () => {
    await visit('/shop/inbox?c=A');
    await waitFor(() => expect(openThread()).toContain('Visitor A'));
    net.listed = [row('B')];
    await act(async () => { await qc.invalidateQueries({ queryKey: ['conversations', 'ws-1'] }); });
    await settle();
    await waitFor(() => expect(openThread()).toBeNull());
  });
});

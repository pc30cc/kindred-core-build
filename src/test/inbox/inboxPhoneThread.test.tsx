/**
 * On the small layout an open conversation covers the list, so it is one step
 * of the browser's history: Back closes it and the next one leaves the Inbox,
 * however it was opened and closed. On the wide layout nothing is added. The
 * details drawer waits to be asked for wherever it would cover the thread.
 *
 * The real page over the real list hooks and the browser's history.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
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
const said = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: said }));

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
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string, p?: Record<string, string>) => (p?.name ? `${k}:${p.name}` : k), dir: 'ltr', locale: 'en' }) }));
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
vi.mock('@/hooks/useTeamChat', () => ({ useColleagues: () => ({ data: { colleagues: [{ user_id: 'sara', full_name: 'Sara' }] } }) }));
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

let wide = true;
window.matchMedia = ((query: string) => ({
  matches: query.includes('min-width') ? wide : false, media: query,
  addEventListener: () => undefined, removeEventListener: () => undefined,
  addListener: () => undefined, removeListener: () => undefined, dispatchEvent: () => false, onchange: null,
})) as typeof window.matchMedia;

let qc: QueryClient;
let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
const openThread = () => container.querySelector('[data-inbox="chat-header-mobile"]')?.textContent ?? null;
const open = async (id: string) => {
  fireEvent.click(container.querySelector(`[data-conv-id="${id}"]`) as HTMLElement);
  await settle();
};
const back = async () => { await act(async () => { window.history.back(); }); await settle(); };
const closeOnPage = async () => {
  fireEvent.click(container.querySelector('[data-inbox="chat-header-mobile"] button') as HTMLElement);
  await settle();
};
const at = () => (container.querySelector('[data-testid="home"]') ? 'home' : openThread() ? 'thread' : 'list');
const link = async (name: string) => { fireEvent.click(container.querySelector(`[data-go="${name}"]`) as HTMLElement); await settle(); };

/** The page over the browser's own history, entered from another page. */
async function enter(isWide: boolean, to = '/shop/inbox') {
  wide = isWide;
  window.innerWidth = isWide ? 1280 : 390;
  window.history.pushState(null, '', '/');
  ({ container } = render(
    <QueryClientProvider client={qc}>
      <BrowserRouter>
        <div id="topbar-page-slot" />
        <Link data-go="inbox" to={to}>in</Link>
        <Link data-go="B" to="/shop/inbox?c=B">B</Link>
        <Routes>
          <Route path="/:slug/inbox" element={<InboxPage />} />
          <Route path="*" element={<p data-testid="home">home</p>} />
        </Routes>
      </BrowserRouter>
    </QueryClientProvider>,
  ));
  await link('inbox');
}

const readAgain = async () => {
  await act(async () => { await qc.invalidateQueries({ queryKey: ['conversations', 'ws-1'] }); });
  await settle();
};
const event = (actor: string | null, changes: Record<string, unknown>) => act(async () => {
  window.dispatchEvent(new CustomEvent('inbox:conversation-event', {
    detail: { workspaceId: 'ws-1', payload: { kind: 'conversation_updated', conversation_id: 'A', actor_id: actor, changes } },
  }));
});

beforeEach(() => {
  const rows = [row('A'), row('B')];
  Object.assign(net, { listed: rows, byId: { A: rows[0], B: rows[1] }, byIdFails: false, gate: null });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  said.mockClear();
});
afterEach(() => cleanup());

describe('the small layout', () => {
  it('Back closes the conversation, and the next one leaves the page', async () => {
    await enter(false);
    await open('A');
    expect(openThread()).toContain('Visitor A');
    await back();
    expect(at()).toBe('list');
    await back();
    expect(at()).toBe('home');
  });

  it("the page's own arrow leaves no step behind", async () => {
    await enter(false);
    await open('A');
    await closeOnPage();
    expect(at()).toBe('list');
    await open('B');
    await closeOnPage();
    expect(at()).toBe('list');
    await back();
    expect(at()).toBe('home');
  });

  it('forward opens it again', async () => {
    await enter(false);
    await open('A');
    await back();
    await act(async () => { window.history.forward(); });
    await settle();
    expect(openThread()).toContain('Visitor A');
  });

  it('a link from another page opens it, and Back goes where the link was', async () => {
    await enter(false, '/shop/inbox?c=A');
    expect(openThread()).toContain('Visitor A');
    await back();
    expect(at()).toBe('home');
  });

  it('closed on the page after a link, the list stays, one step from where the link was', async () => {
    await enter(false, '/shop/inbox?c=A');
    await closeOnPage();
    expect(at()).toBe('list');
    await back();
    expect(at()).toBe('home');
  });

  it('a link to another one over the open thread: the arrow still goes to the list, Back then leaves', async () => {
    await enter(false);
    await open('A');
    await link('B');
    expect(openThread()).toContain('Visitor B');
    await closeOnPage();
    expect(at()).toBe('list');
    await back();
    expect(at()).toBe('home');
  });

  it('the details drawer starts closed', async () => {
    await enter(false);
    await open('A');
    expect(container.querySelector('[data-inbox="info-hero"]')).toBeNull();
  });
});

describe('the wide layout', () => {
  it('adds nothing to the history, and shows the details', async () => {
    await enter(true);
    const before = window.history.length;
    await open('A');
    await open('B');
    expect(window.history.length).toBe(before);
    expect(container.querySelector('[data-inbox="info-hero"]')).toBeTruthy();
    await back();
    expect(at()).toBe('home');
  });
});

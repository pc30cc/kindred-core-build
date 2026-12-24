/**
 * The open conversation leaves the list: when somebody else did it, the
 * operator is told what happened and can open it again; when they did it, or
 * chose another tab, nothing is said. A link to a conversation that is not
 * there says so.
 *
 * The real page over the real list hooks; only the API answers are the test's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { BrowserRouter, Link, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const net = vi.hoisted(() => ({
  /** What the list answers, whatever the tab. */
  listed: [] as Array<Record<string, unknown>>,
  /** What a read by id finds, in any queue. */
  byId: {} as Record<string, Record<string, unknown>>,
  byIdFails: false,
}));
const said = vi.hoisted(() => vi.fn());
vi.mock('@/lib/toast', () => ({ toast: said }));

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      list: async () => ({ conversations: net.listed.slice() }),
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
  Object.assign(net, { listed: rows, byId: { A: rows[0], B: rows[1] }, byIdFails: false });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  said.mockClear();
});
afterEach(() => cleanup());

/** The conversation's row as it is now, in no list the page shows. */
const gone = async (over: Record<string, unknown>) => {
  net.byId.A = row('A', over);
  net.listed = [row('B')];
  await readAgain();
};
const notice = () => said.mock.calls.at(-1) as [string, { action?: { onClick: () => void }; description?: string }] | undefined;

describe('a conversation somebody else moved', () => {
  it('resolved by a colleague: who did it, and a button that opens it in its new box', async () => {
    await enter(true);
    await open('A');
    await event('sara', { status: { from: 'open', to: 'resolved' } });
    await gone({ status: 'resolved' });
    expect(said).toHaveBeenCalledTimes(1);
    expect(notice()![0]).toBe('inbox.leftResolvedBy:Sara');
    expect(openThread()).toBeNull();
    await act(async () => { notice()![1].action!.onClick(); });
    await settle();
    expect(openThread()).toContain('Visitor A');
    expect(window.location.search).toContain('status=resolved');
  });

  it('closed by the timer', async () => {
    await enter(true);
    await open('A');
    await event(null, { status: { from: 'open', to: 'closed' } });
    await gone({ status: 'closed' });
    expect(notice()![0]).toBe('inbox.leftClosed');
  });

  it('given to a colleague: who has it now, and that the unsent text is kept', async () => {
    await enter(true);
    await open('A');
    fireEvent.change(container.querySelector('textarea')!, { target: { value: 'half a sentence' } });
    await event(null, { assigned_to: { from: 'me', to: 'sara' } });
    // The row is patched in place before the list is read again.
    net.listed = [row('A', { assigned_to: 'sara' }), row('B')];
    await readAgain();
    await gone({ assigned_to: 'sara' });
    expect(notice()![0]).toBe('inbox.leftAssigned:Sara');
    expect(notice()![1].description).toBe('inbox.leftDraft');
    await act(async () => { notice()![1].action!.onClick(); });
    await settle();
    expect(openThread()).toContain('Visitor A');
    expect(container.querySelector('textarea')!.value).toBe('half a sentence');
  });

  it('one a colleague had all along: not said to be given to them', async () => {
    net.listed = [row('A', { assigned_to: 'sara' }), row('B')];
    await enter(true);
    await open('A');
    await event('sara', { status: { from: 'open', to: 'pending' } });
    await gone({ assigned_to: 'sara', status: 'pending' });
    expect(notice()![0]).toBe('inbox.leftMoved');
  });

  it('is told without a reason when it cannot be read', async () => {
    await enter(true);
    await open('A');
    net.byIdFails = true;
    await gone({ status: 'resolved' });
    expect(notice()![0]).toBe('inbox.leftMoved');
  });
});

describe('nothing is said', () => {
  it('when the operator did it, here or in another tab', async () => {
    await enter(true);
    await open('A');
    await event('me', { status: { from: 'open', to: 'resolved' } });
    await gone({ status: 'resolved' });
    expect(openThread()).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });

  it('when routing gives on what the operator handed back', async () => {
    await enter(true);
    await open('A');
    await event('me', { assigned_to: { from: 'me', to: null } });
    await event(null, { assigned_to: { from: null, to: 'sara' } });
    await gone({ assigned_to: 'sara' });
    expect(openThread()).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });

  it('when another tab is chosen', async () => {
    await enter(true, '/shop/inbox?status=all');
    await open('A');
    net.listed = [row('B')];
    fireEvent.click(Array.from(container.querySelectorAll('[role="tab"]')).find((el) => /Open/.test(el.textContent ?? ''))!);
    await settle();
    expect(openThread()).toBeNull();
    expect(said).not.toHaveBeenCalled();
  });
});

describe('a link to a conversation', () => {
  it('that is not there says so', async () => {
    await enter(true, '/shop/inbox?c=GONE');
    expect(said).toHaveBeenCalledTimes(1);
    expect(notice()![0]).toBe('inbox.linkNotFound');
  });

  it('that could not be read does not say it is gone', async () => {
    net.byIdFails = true;
    await enter(true, '/shop/inbox?c=A');
    expect(said).not.toHaveBeenCalled();
  });
});

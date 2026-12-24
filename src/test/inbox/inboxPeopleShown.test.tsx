/**
 * What the Inbox shows of a person: their words in their own direction, a dot
 * on the avatar only for their presence, the address they typed marked as not
 * confirmed, and a search that finds them by any of it.
 *
 * The real page over the real list hooks; only the API answers are the test's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const net = vi.hoisted(() => ({
  /** What the list answers, whatever the tab. */
  listed: [] as Array<Record<string, unknown>>,
  /** What a read by id finds, in any queue. */
  byId: {} as Record<string, Record<string, unknown>>,
  byIdFails: false,
  messages: [] as Array<Record<string, unknown>>,
  presence: undefined as { status: string } | undefined,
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
vi.mock('@/hooks/useVisitorPresence', () => ({ useVisitorPresenceForConversation: () => ({ data: net.presence }) }));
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
  useConversationMessages: () => ({ data: net.messages }),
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

// The wide layout, where the details are beside the thread.
window.matchMedia = ((query: string) => ({
  matches: query.includes('min-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
})) as unknown as typeof window.matchMedia;

let qc: QueryClient;
let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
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

const last = (over: Record<string, unknown>) => ({
  body: '', sender_type: 'contact', sender_id: null, attachment_kind: null, created_at: '2026-10-25T09:00:00Z', ...over,
});
const preview = (id: string) => container.querySelector(`[data-conv-id="${id}"] [data-inbox="preview"]`) as HTMLElement;
const dots = (el: Element | null) => el?.querySelectorAll('.absolute.rounded-full') ?? [];

beforeEach(() => {
  Object.assign(net, { listed: [], byId: {}, byIdFails: false, gate: null, presence: undefined, messages: [] });
  qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => cleanup());

describe('their words', () => {
  it('a name takes its own direction in the list, the header and the details; an address reads from its start', async () => {
    const contact = { name: 'Is that Alexander Montgomery?', email: 'alexander.montgomery@example.com' };
    net.listed = [row('A', { contacts: contact })];
    await visit('/shop/inbox?status=all&c=A');
    const holding = (text: string) => [...container.querySelectorAll<HTMLElement>('.truncate')].filter((el) => el.textContent === text && !el.querySelector('.truncate'));
    // The row, the thread's header and the details beside it.
    expect(holding(contact.name).length).toBeGreaterThanOrEqual(3);
    expect(holding(contact.email).length).toBeGreaterThanOrEqual(2);
    for (const el of holding(contact.name)) expect(el.getAttribute('dir')).toBe('auto');
    for (const el of holding(contact.email)) expect(el.getAttribute('dir')).toBe('ltr');
  });

  it('in the list take their own direction, beside the panel\'s "You:"', async () => {
    net.listed = [
      row('A', { last_message: last({ body: 'Hello, is anybody there?' }) }),
      row('B', { last_message: last({ body: 'سلام، بله.', sender_type: 'agent', sender_id: 'me' }) }),
    ];
    await visit('/shop/inbox?status=all');
    expect(preview('A').querySelector('[dir="auto"]')!.textContent).toBe('Hello, is anybody there?');
    const mine = preview('B').querySelector('[dir="auto"]')!;
    expect(mine.textContent).toBe('سلام، بله.');
    expect(mine.previousElementSibling!.getAttribute('dir')).toBeNull();
  });

  it('in the thread too, and a long word does not widen the bubble', async () => {
    const a = row('A');
    Object.assign(net, {
      listed: [a], byId: { A: a },
      messages: [{ id: 'm1', conversation_id: 'A', sender_type: 'contact', sender_id: null, body: 'x'.repeat(300), created_at: '2026-10-25T09:00:00Z', metadata: {} }],
    });
    await visit('/shop/inbox?c=A');
    const bubble = container.querySelector('[data-inbox="bubble"]') as HTMLElement;
    expect(bubble.querySelector('p')!.getAttribute('dir')).toBe('auto');
    expect(bubble.className).toContain('min-w-0');
  });
});

describe('the dot on an avatar', () => {
  it('is not drawn in the list, which does not know who is online', async () => {
    net.listed = [row('A')];
    await visit('/shop/inbox?status=all');
    expect(dots(container.querySelector('[data-conv-id="A"]'))).toHaveLength(0);
  });

  it('in the open conversation says presence, never the status', async () => {
    net.byId.A = row('A');
    net.listed = [row('A')];
    await visit('/shop/inbox?c=A');
    expect(container.querySelectorAll('[data-inbox="presence"]')).toHaveLength(0);
    net.presence = { status: 'online' };
    await visit('/shop/inbox?c=A');
    expect(container.querySelectorAll('[data-inbox="presence"]').length).toBeGreaterThan(0);
  });
});

describe('an address they typed and nobody confirmed', () => {
  const contacts = { name: 'Sara', email: null, metadata: { unverified_email: 'sara@example.com', unverified_phone: '+989120000001' } };

  it('is in the header and the side panel, marked as such', async () => {
    net.byId.A = row('A', { contacts });
    await visit('/shop/inbox?c=A');
    const typed = container.querySelector('[data-inbox="typed-address"]')!;
    expect(typed.textContent).toBe('sara@example.com(inbox.notConfirmed)');
    const rows = Array.from(container.querySelectorAll('[data-inbox="typed-row"]')).map((el) => el.textContent);
    expect(rows).toEqual(['contacts.emailUnconfirmedsara@example.com', 'contacts.phoneUnconfirmed+989120000001']);
  });

  it('gives way in the header to a confirmed one', async () => {
    net.byId.A = row('A', { contacts: { ...contacts, email: 'real@example.com' } });
    await visit('/shop/inbox?c=A');
    expect(container.querySelector('[data-inbox="typed-address"]')).toBeNull();
  });
});

describe('the search', () => {
  it.each([
    ['a name', 'visitor a', 'A'],
    ['an e-mail', 'Confirmed@', 'B'],
    ['a typed e-mail', 'typed@example', 'C'],
    ['a phone, in Persian digits and as people write it', '۰۹۱۲ ۰۰۰ ۰۰۰۲', 'B'],
    ['a typed phone', '0912-000-0003', 'C'],
  ])('finds %s', async (_what, words, id) => {
    net.listed = [
      row('A'),
      row('B', { contacts: { name: 'Bahar', email: 'confirmed@example.com', phone: '+989120000002', metadata: {} } }),
      row('C', { contacts: { name: 'Cem', metadata: { unverified_email: 'typed@example.com', unverified_phone: '+989120000003' } } }),
    ];
    await visit('/shop/inbox?status=all');
    fireEvent.change(container.querySelector('[data-inbox="search"] input')!, { target: { value: words } });
    await settle();
    expect(Array.from(container.querySelectorAll('[data-conv-id]')).map((el) => el.getAttribute('data-conv-id'))).toEqual([id]);
  });
});

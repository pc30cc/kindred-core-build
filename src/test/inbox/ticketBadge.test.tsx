/**
 * A visitor's ticket in the Inbox (docs/visitor-widget/P5.md §8): the line on
 * its row, the card in its details, and the search that finds it. A ticket is
 * a conversation: nothing else of its row changes, and one that is no ticket
 * shows nothing of all this.
 *
 * The real page over the real list hooks; only the API answers are the test's.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { widgetTicketsEn as W, widgetTicketsFa } from '@/i18n/widgetTickets';
import type { ConversationTicket } from '../../../shared/visitorTickets';

const net = vi.hoisted(() => ({
  listed: [] as Array<Record<string, unknown>>,
  byId: {} as Record<string, Record<string, unknown>>,
  toasts: [] as Array<{ title?: string; variant?: string }>,
}));

vi.mock('@/lib/conversations-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/conversations-api')>();
  return {
    ...actual,
    conversationsApi: {
      ...actual.conversationsApi,
      list: async () => ({ conversations: net.listed.slice() }),
      getConversation: async (_ws: string, id: string) => {
        if (!net.byId[id]) throw new Error('conversation_not_found');
        return { conversation: { ...net.byId[id] } };
      },
      sendTyping: async () => undefined,
    },
  };
});
vi.mock('@/hooks/useVisitorNetwork', () => ({ addVisitorNetwork: async () => undefined, fetchVisitorNetworkForConversations: async () => ({}) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'shop', name: 'Shop', owner_id: 'me' }), useWorkspacePath: () => (path: string) => `/shop${path}`,
}));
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
vi.mock('@/hooks/use-toast', () => ({ toast: (said: { title?: string }) => { net.toasts.push(said); }, useToast: () => ({ toast: () => undefined, toasts: [] }) }));
// The plan has no tickets (any more): the ones that are there are shown all the same.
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
// The wide layout, where the details are beside the thread.
window.matchMedia = ((query: string) => ({
  matches: query.includes('min-width'), media: query, addEventListener: () => undefined, removeEventListener: () => undefined,
})) as unknown as typeof window.matchMedia;

const TICKET: ConversationTicket = {
  reference: '7K4M-29QX-BC3D', subject: 'Order 1234 never came', source: 'offline', created_at: '2026-10-25T08:00:00Z', follow_up_of: null,
};
const row = (id: string, over: Record<string, unknown> = {}) => ({
  id, workspace_id: 'ws-1', status: 'open', channel: 'website', subject: null,
  assigned_to: 'me', metadata: {}, contacts: { name: `Visitor ${id}` }, contact_id: null,
  created_at: '2026-10-25T08:00:00Z', updated_at: '2026-10-25T09:00:00Z', last_message_at: '2026-10-25T09:00:00Z', unread_count: 0,
  ...over,
});

let container: HTMLElement;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
async function visit(url: string, locale: 'en' | 'fa' = 'en') {
  cleanup();
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  ({ container } = render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={{ en, fa }[locale]}>
        <MemoryRouter initialEntries={[url]}>
          <div id="topbar-page-slot" />
          <Routes><Route path="/:slug/inbox" element={<InboxPage />} /></Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  ));
  await settle();
}
const inRow = (id: string, selector: string) => container.querySelector<HTMLElement>(`[data-conv-id="${id}"] ${selector}`);
const card = () => container.querySelector<HTMLElement>('[data-ticket-card]');
/** The card's facts, by their names. */
const facts = () => Object.fromEntries([...card()!.querySelectorAll('dl > div')].map((el) => [el.querySelector('dt')!.textContent, el.querySelector('dd')!.textContent]));

beforeEach(() => { Object.assign(net, { listed: [], byId: {}, toasts: [] }); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe('on its row', () => {
  it('a ticket shows its reference and subject beside everything a conversation shows; another conversation neither', async () => {
    const same = { unread_count: 2, last_message: { body: 'Where is it?', sender_type: 'contact', sender_id: null, attachment_kind: null, created_at: '2026-10-25T09:00:00Z' } };
    net.listed = [row('A', { ...same, ticket: TICKET }), row('B', { ...same, ticket: null }), row('C', same)];
    await visit('/shop/inbox?status=all');
    const line = inRow('A', '[data-inbox="row-ticket"]')!;
    expect(line.textContent).toBe(`${W.inbox.ticket}${TICKET.reference}${TICKET.subject}`);
    const reference = line.querySelector('bdi')!;
    expect([reference.textContent, reference.dir]).toEqual([TICKET.reference, 'ltr']);
    expect(line.title).toContain(TICKET.subject);
    for (const id of ['B', 'C']) expect(inRow(id, '[data-inbox="row-ticket"]')).toBeNull();
    // The status, the unread count and the last message are the conversation's own, as on every row.
    for (const part of ['row-status', 'row-count', 'preview']) {
      expect(inRow('A', `[data-inbox="${part}"]`)!.textContent, part).toBe(inRow('B', `[data-inbox="${part}"]`)!.textContent);
    }
  });

  it.each([
    ['its reference', '7k4m-29qx'], ['its reference without the dashes', '7K4M29QX'], ['words of its subject', 'never came'], ['a number of it in Persian digits', '۱۲۳۴'],
  ])('is found by %s', async (_what, words) => {
    net.listed = [row('A', { ticket: TICKET }), row('B')];
    await visit('/shop/inbox?status=all');
    fireEvent.change(container.querySelector('[data-inbox="search"] input')!, { target: { value: words } });
    await settle();
    expect([...container.querySelectorAll('[data-conv-id]')].map((el) => el.getAttribute('data-conv-id'))).toEqual(['A']);
  });
});

describe('in its details', () => {
  it('the subject, the reference, where it was opened and when; nothing for a conversation that is no ticket', async () => {
    net.byId = { A: row('A', { ticket: TICKET }), B: row('B') };
    await visit('/shop/inbox?c=A');
    expect(within(card()!).getByText(TICKET.subject)).toBeTruthy();
    expect(Object.keys(facts())).toEqual([W.inbox.reference, W.inbox.source, W.inbox.created]);
    expect(facts()).toMatchObject({ [W.inbox.reference]: TICKET.reference, [W.inbox.source]: W.inbox.sources.offline });
    expect(card()!.querySelector('time')!.dateTime).toBe(TICKET.created_at);
    await visit('/shop/inbox?c=B');
    expect(card()).toBeNull();
  });

  it('the reference is copied as it is written, and it says so only when it was', async () => {
    const writeText = vi.fn(async (_text: string) => undefined);
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { clipboard: { writeText } }));
    net.byId.A = row('A', { ticket: TICKET });
    await visit('/shop/inbox?c=A');
    const copy = within(card()!).getByRole('button', { name: W.inbox.copy });
    await act(async () => { fireEvent.click(copy); });
    expect(writeText.mock.calls).toEqual([[TICKET.reference]]);
    expect(net.toasts.at(-1)?.title).toBe(W.inbox.copied);
    writeText.mockRejectedValueOnce(new Error('not allowed'));
    await act(async () => { fireEvent.click(copy); });
    expect(net.toasts.at(-1)).toEqual({ title: en.common.copyFailed, variant: 'destructive' });
  });

  it('a follow-up leads to the ticket it goes on from, by its conversation: no reference and no subject is in the address', async () => {
    const earlier = { reference: '2WER-TYZ3-4PAS', conversation_id: 'OLD' };
    net.byId = {
      A: row('A', { ticket: { ...TICKET, follow_up_of: earlier } }),
      OLD: row('OLD', { status: 'closed', ticket: { ...TICKET, reference: earlier.reference, subject: 'The first one' } }),
    };
    await visit('/shop/inbox?c=A');
    const link = within(card()!).getByRole('link');
    expect(link.textContent).toBe(earlier.reference);
    expect(link.getAttribute('href')).toBe('/shop/inbox?c=OLD');
    await act(async () => { fireEvent.click(link); });
    await settle();
    expect(within(card()!).getByText('The first one')).toBeTruthy();
    expect(facts()[W.inbox.reference]).toBe(earlier.reference);
  });

  it('a place this panel does not know is left out, not shown as a code', async () => {
    net.byId.A = row('A', { ticket: { ...TICKET, source: 'somewhere_new' } });
    await visit('/shop/inbox?c=A');
    expect(facts()).not.toHaveProperty(W.inbox.source);
    expect(card()!.textContent).not.toContain('somewhere_new');
  });

  it('in Persian its words are Persian and the reference and the subject stay as they were written', async () => {
    net.listed = [row('A', { ticket: TICKET })];
    net.byId.A = net.listed[0];
    await visit('/shop/inbox?status=all&c=A', 'fa');
    const F = widgetTicketsFa.inbox;
    expect(facts()).toMatchObject({ [F.reference]: TICKET.reference, [F.source]: F.sources.offline });
    expect(facts()[F.created]).toMatch(/[۰-۹]/);
    expect(within(card()!).getByText(TICKET.subject)).toBeTruthy();
    expect(inRow('A', '[data-inbox="row-ticket"]')!.textContent).toBe(`${F.ticket}${TICKET.reference}${TICKET.subject}`);
  });
});

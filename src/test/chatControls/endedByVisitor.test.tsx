/** "Ended by the visitor" by the shared rule: the word itself, the timeline's reason, a contact's chats on the page and in the drawer. The Inbox's list: ./endedByVisitorInbox.test.tsx; the reports: ./endedByVisitorReports.test.tsx. */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { describeEvent } from '@/components/inbox/timelineMeta';
import { endedByVisitor } from '@/features/chatControls/endedByVisitor';
import type { TimelineEvent } from '@/hooks/useConversationTimeline';

const at = '2026-12-20T10:00:00Z';
const contact = { id: 'c-1', workspace_id: 'ws-1', name: 'Ada', email: null, phone: null, notes: null, tags: [], metadata: {}, created_at: at, updated_at: at };
const by = (closed_reason: string | null, closed_from: string) => ({ closed_reason, closed_from });
const CHATS = [
  { id: 'mine', subject: 'Ended by them', status: 'closed', updated_at: at, metadata: by('visitor', 'open') },
  { id: 'solved', subject: 'Resolved, then ended', status: 'closed', updated_at: at, metadata: by('visitor', 'resolved') },
  { id: 'quiet', subject: 'Closed by itself', status: 'closed', updated_at: at, metadata: by('inactivity', 'open') },
  { id: 'team', subject: 'Closed by us', status: 'closed', updated_at: at, metadata: by('operator', 'open') },
  { id: 'old', subject: 'From before', status: 'closed', updated_at: at, metadata: null },
  { id: 'again', subject: 'Opened again', status: 'open', updated_at: at, metadata: by('visitor', 'open') },
];

vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'acme' }), useActiveWorkspace: () => ({ workspace: { id: 'ws-1' } }), useWorkspacePath: () => (path: string) => `/acme${path}` }));
vi.mock('@/hooks/useWorkspaceRole', async (original) => ({ ...(await original<object>()), useWorkspaceRole: () => ({ data: 'owner', isLoading: false }) }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: () => true }) }));
vi.mock('@/hooks/useContactChannels', () => ({ useContactChannels: () => ({ data: undefined }), useContactCalls: () => ({ data: [] }) }));
vi.mock('@/hooks/useVisitorNetwork', async (original) => ({ ...(await original<object>()), useVisitorNetwork: () => ({ data: null }) }));
vi.mock('@/hooks/useContactIp', () => ({ useContactIp: () => ({ data: undefined }) }));
vi.mock('@/components/privacy/ContactPrivacyActions', () => ({ ContactPrivacyActions: () => null }));
vi.mock('@/features/widgetForms/FormAnswersCard', () => ({ FormAnswersCard: () => null }));
vi.mock('@/features/widgetFlows/FlowRuns', () => ({ FlowRunsCard: () => null }));
vi.mock('@/hooks/useContacts', () => ({
  useContact: () => ({ data: contact, isLoading: false, error: null, refetch: () => undefined }), useContactConversations: () => ({ data: CHATS }),
  useUpdateContact: () => ({ mutateAsync: async () => undefined, isPending: false }), useDeleteContact: () => ({ mutateAsync: async () => undefined, isPending: false }),
}));

const { default: ContactDetailPage } = await import('@/pages/app/ContactDetailPage');
const { ContactDrawer } = await import('@/features/contacts/ContactDrawer');

beforeAll(() => { (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} }; });
afterEach(cleanup);

describe('the word', () => {
  it('is for a chat its visitor ended and that has not begun again, whatever it was before', () => {
    expect(CHATS.filter(endedByVisitor).map((chat) => chat.id)).toEqual(['mine', 'solved']);
    expect(endedByVisitor({})).toBe(false);
    expect(endedByVisitor({ status: 'closed', metadata: 'visitor' })).toBe(false);
  });

  it('is there in the three languages, and is not the automatic close’s', () => {
    for (const { inbox, dashboard } of [en, fa, tr]) {
      expect(inbox.closedVisitor).toBeTruthy();
      expect(inbox.closedVisitor).not.toBe(inbox.closedAuto);
      expect(inbox['timeline.reason.visitor']).toBe(inbox.closedVisitor);
      expect(dashboard.visitorClosedConversations).toBe(inbox.closedVisitor);
    }
  });
});

describe('the activity of the chat', () => {
  it('says who ended it, from an open chat and from a resolved one', () => {
    const ended = (event_type: string, from: string) =>
      ({ id: event_type, event_type, payload: { from, to: 'closed', reason: 'visitor', source: 'widget' }, created_at: at, actor_type: 'visitor' }) as unknown as TimelineEvent;
    for (const { inbox } of [en, fa, tr]) {
      const words = inbox as unknown as Record<string, string>;
      const t = (key: string) => words[key.replace(/^inbox\./, '')] ?? key;
      expect(describeEvent(ended('resolved', 'open'), t)).toEqual({ primary: words['timeline.closed'], secondary: inbox.closedVisitor });
      expect(describeEvent(ended('status_changed', 'resolved'), t)).toEqual({ primary: words['timeline.closed'], secondary: inbox.closedVisitor });
    }
  });
});

describe('a contact’s chats', () => {
  const said = () => [...document.querySelectorAll('[data-ended-by-visitor]')].map((el) => [el.previousElementSibling?.getAttribute('data-status'), el.textContent]);
  const expected = [['closed', en.inbox.closedVisitor], ['closed', en.inbox.closedVisitor]];
  const show = (ui: React.ReactElement) => render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <MemoryRouter initialEntries={['/acme/contacts/c-1']}><Routes><Route path="/:slug/contacts/:id" element={ui} /></Routes></MemoryRouter>
    </I18nProvider>,
  );
  const chats = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name: new RegExp(name) }), { button: 0 });

  it('on the page: beside the status of those it ended, and of no other', () => {
    show(<ContactDetailPage />);
    chats(en.contacts.tabChats);
    expect(screen.getByText('Opened again')).not.toBeNull();
    expect(said()).toEqual(expected);
  });

  it('in the Inbox’s drawer too', () => {
    show(<ContactDrawer contactId="c-1" open onOpenChange={() => undefined} />);
    chats(en.contacts.tabChats);
    expect(screen.getByText('Opened again')).not.toBeNull();
    expect(said()).toEqual(expected);
  });
});

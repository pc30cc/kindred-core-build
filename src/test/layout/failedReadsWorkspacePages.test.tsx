/**
 * A read that failed is no empty answer (src/components/common/ReadPending.tsx).
 *
 * Each page of the workspace is drawn while its reads fail: it says that the
 * list could not be loaded and asks again on "Try again", its numbers are
 * dashes, and it neither says "none yet" nor opens a form that is not filled
 * with what is stored.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const role = vi.hoisted(() => ({ value: { data: 'owner' } as Record<string, unknown> }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u1' }, refreshSession: async () => {} }) }));
vi.mock('@/hooks/useWorkspace', () => {
  const workspace = { id: 'ws-1', name: 'Acme', slug: 'acme' };
  return {
    useCurrentWorkspace: () => workspace,
    useActiveWorkspace: () => ({ workspace }),
    useWorkspacePath: () => (path: string) => `/acme${path}`,
  };
});
vi.mock('@/hooks/useWorkspaceRole', async (original) => ({
  ...(await original<typeof import('@/hooks/useWorkspaceRole')>()),
  useWorkspaceRole: () => role.value,
}));
vi.mock('@/hooks/useWorkspaceSections', () => ({
  useWorkspaceSections: () => ({ visible: () => true, roleKnown: role.value.data !== undefined, ready: true, workspaceId: 'ws-1' }),
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }), usePanelLanguages: () => ({ locales: ['en'], switcher: false }) }));
vi.mock('@/hooks/useKnowledgeBase', async (original) => ({
  ...(await original<typeof import('@/hooks/useKnowledgeBase')>()),
  useKBPermissions: () => ({ manage: true, publish: true, sources: true }),
}));
vi.mock('@/hooks/useVisitorsRealtime', () => ({ useVisitorsRealtime: () => undefined }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: false }) }));
vi.mock('@/components/visitors/VisitorMap', () => ({ VisitorMap: () => null }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({ default: () => null }));
vi.mock('@/features/invitations/InvitationManagement', () => ({ InvitationManagement: () => null }));

const loadFailed = en.common.loadFailed;
const contact = { id: 'c-1', workspace_id: 'ws-1', name: 'Ada', email: null, tags: [], metadata: {}, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', locked: false };

/** Answers by path; every other read fails. */
let answers: Record<string, unknown>;
let status: number;
let asked: string[];

beforeEach(() => {
  answers = {};
  status = 500;
  asked = [];
  role.value = { data: 'owner' };
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }));
  for (const observer of ['IntersectionObserver', 'ResizeObserver']) {
    vi.stubGlobal(observer, class { observe() {} unobserve() {} disconnect() {} });
  }
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    asked.push(pathname);
    return pathname in answers
      ? new Response(JSON.stringify(answers[pathname]))
      : new Response(JSON.stringify({ error: 'x' }), { status });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(page: React.ReactElement) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <MemoryRouter initialEntries={['/acme/x/c-1']}>
          <Routes><Route path="/:slug/x/:id" element={page} /></Routes>
        </MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const page = (load: () => Promise<{ default: React.ComponentType }>) => async () => {
  const { default: Page } = await load();
  return <Page />;
};

type Case = [name: string, draw: () => Promise<React.ReactElement>, path: string, never: string[]];
const cases: Case[] = [
  ['knowledge base', page(() => import('@/pages/app/KnowledgeBasePage')), '/api/knowledge-base', [en.knowledgeBase.noArticles]],
  ['staff access', page(() => import('@/pages/app/settings/StaffAccessPage')), '/api/workspace-members', [en.staffAccess.emptyTitle]],
  ['team', page(() => import('@/pages/app/TeamPage')), '/api/workspace-members', []],
  ['team and departments', page(() => import('@/pages/app/settings/TeamDepartmentsPage')), '/api/workspace-members', [en.teamDept.noDepartments, en.teamDept.noMembers]],
  ['profile', page(() => import('@/pages/app/settings/ProfilePage')), '/api/account/me', []],
  ['visitor privacy', async () => {
    const { VisitorPrivacyCard } = await import('@/components/privacy/VisitorPrivacyCard');
    return <VisitorPrivacyCard workspaceId="ws-1" />;
  }, '/api/widget-settings/ws-1', []],
  ['smart rules', async () => {
    const { SmartRulesTab } = await import('@/components/app/widget/smart/SmartRulesTab');
    const Tab = SmartRulesTab as unknown as React.ComponentType<Record<string, unknown>>;
    return <Tab workspaceId="ws-1" masterEnabled={false} onToggleMaster={() => {}} locale="en" locales={['en']} localeLabels={{ en: 'English' }} kbArticles={[]} />;
  }, 'rules', [en.widgetPage.smart.noRules]],
];

describe('a page whose reads failed', () => {
  it.each(cases)('%s: says so, and asks again', async (name, draw, path, never) => {
    // Whoever manages the team is sent on to its settings page.
    if (name === 'team') role.value = { data: 'agent' };
    mount(await draw());
    await screen.findAllByText(loadFailed);
    for (const text of never) expect(screen.queryByText(text)).toBeNull();
    asked = [];
    for (const again of screen.getAllByRole('button', { name: en.common.retry })) fireEvent.click(again);
    await waitFor(() => expect(asked.some((p) => p.includes(path))).toBe(true));
  });

  it('knowledge base: its numbers are dashes', async () => {
    const { container } = mount(await cases[0][1]());
    await screen.findByText(loadFailed);
    expect([...container.querySelectorAll('[data-kb-stats] .text-lg')].map((el) => el.textContent)).toEqual(['—', '—', '—']);
  });

  it('profile: no form that saves itself opens empty', async () => {
    mount(await cases[4][1]());
    await screen.findByText(loadFailed);
    expect(screen.queryAllByRole('textbox')).toEqual([]);
  });

  it('dashboard: figures are dashes, and no list is called empty', async () => {
    const { default: Dashboard } = await import('@/pages/app/OverviewPage');
    const { container } = mount(<Dashboard />);
    // The chart, the latest conversations and the team.
    await waitFor(() => expect(screen.getAllByText(loadFailed)).toHaveLength(3));
    expect(screen.queryByText(en.dashboard.noConversations)).toBeNull();
    const text = (container.textContent ?? '').replace(en.dashboard.activitySubtitle, '');
    expect(text).not.toMatch(/\d/);
    expect(text).not.toContain('∞');
  });

  it('dashboard: conversations that wait for the role read the role again', async () => {
    const refetch = vi.fn();
    role.value = { data: undefined, isError: true, refetch };
    const { default: Dashboard } = await import('@/pages/app/OverviewPage');
    mount(<Dashboard />);
    await waitFor(() => expect(screen.getAllByText(loadFailed)).toHaveLength(3));
    for (const again of screen.getAllByRole('button', { name: en.common.retry })) fireEvent.click(again);
    expect(refetch).toHaveBeenCalledTimes(2);
  });

  it('contact: neither "no conversations" nor "no calls", and no source is named', async () => {
    answers['/api/contacts/c-1'] = { contact };
    status = 400; // a final answer: the page does not ask again by itself
    const { default: ContactPage } = await import('@/pages/app/ContactDetailPage');
    mount(<ContactPage />);
    await screen.findAllByText('Ada');
    expect(screen.queryByText(en.contacts.sourceUnknown)).toBeNull();
    for (const [tab, empty] of [[en.contacts.tabChats, en.contacts.noConversations], [en.contacts.tabCalls, en.contacts.noCalls]]) {
      fireEvent.mouseDown(screen.getByRole('tab', { name: tab }), { button: 0 });
      expect(await within(await screen.findByRole('tabpanel', { name: tab })).findByText(loadFailed)).toBeTruthy();
      expect(screen.queryByText(empty)).toBeNull();
    }
  });

  it('article: only the server\'s "not found" says it is gone', async () => {
    const { default: Editor } = await import('@/pages/app/knowledge/ArticleEditorPage');
    mount(<Editor />);
    await screen.findByText(loadFailed);
    expect(screen.queryByText(en.knowledgeBase.editor.notFound)).toBeNull();
    cleanup();
    status = 404;
    mount(<Editor />);
    await screen.findByText(en.knowledgeBase.editor.notFound);
    expect(screen.queryByText(loadFailed)).toBeNull();
  });

  it('privacy requests: a role that was not read refuses nobody', async () => {
    const refetch = vi.fn();
    role.value = { data: undefined, isError: true, refetch };
    const { default: Requests } = await import('@/pages/app/PrivacyRequestsPage');
    mount(<Requests />);
    await screen.findByText(loadFailed);
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(refetch).toHaveBeenCalled();
  });

  it('visitors: the counts are dashes', async () => {
    const { default: Visitors } = await import('@/pages/app/VisitorsPage');
    mount(<Visitors />);
    expect(await screen.findByText(en.visitors.visitorsCount.replace('{{count}}', '—'))).toBeTruthy();
  });

  it('AI nudge: its switch is not shown as a choice', async () => {
    const { AiProactiveNudgeCard } = await import('@/components/app/widget/smart/AiProactiveNudgeCard');
    mount(<AiProactiveNudgeCard workspaceId="ws-1" smartEngagementEnabled />);
    await screen.findByText(loadFailed);
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
  });

  it('transfer picker: the operators and departments are said to be missing', async () => {
    const { ConversationAssignee } = await import('@/components/inbox/ConversationAssignee');
    mount(<ConversationAssignee workspaceId="ws-1" conversationId="v-1" assignedTo={null} viewerId="u1" viewerRole="owner" t={(k) => k} dir="ltr" />);
    const open = await screen.findByRole('button', { name: /inbox\.transfer|inbox\.assign/ });
    await waitFor(() => expect((open as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(open);
    expect(await screen.findByText('common.loadFailed')).toBeTruthy();
  });

  it('canned responses picker: not "none"', async () => {
    const { CannedResponsePicker } = await import('@/components/canned-responses/CannedResponsePicker');
    const Picker = CannedResponsePicker as unknown as React.ComponentType<Record<string, unknown>>;
    mount(<Picker workspaceId="ws-1" locale="en" query="" open slashMode onSelect={() => {}} onClose={() => {}} />);
    expect(await screen.findByText(loadFailed)).toBeTruthy();
  });
});

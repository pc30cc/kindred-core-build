/**
 * The Knowledge Base offers what the server lets this person do
 * (GET /api/knowledge-base/permissions, the checks its writes make):
 *   - who may not write articles gets no "New article", "Create with AI" or
 *     delete, no empty editor at its address, and a saved article to read;
 *   - the Q&A and the files the same, by their own rule;
 *   - who may write but not publish cannot choose "Published";
 *   - an answer that is not there (not yet, failed, an older server) shows
 *     the page as before;
 *   - a refused save says which permission is missing.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({ default: () => <textarea aria-label="body" /> }));
vi.mock('@/components/app/knowledge/useKnowledgeAiTabs', () => ({ useKnowledgeAiTabs: () => ({ known: true, web: false, learning: false, status: false }) }));
vi.mock('@/lib/ai-agent-api', async (orig) => {
  const actual = await orig<typeof import('@/lib/ai-agent-api')>();
  const item = { id: 'q-1', question: 'Where?', answer: 'Here', locale: 'en', enabled: true };
  return { ...actual, aiAgentApi: { ...actual.aiAgentApi, listQna: async () => ({ items: [item], qna: [item], total: 1, counts: { all: 1, enabled: 1 } }) } };
});

import KnowledgeBasePage from '@/pages/app/KnowledgeBasePage';
import ArticleEditorPage from '@/pages/app/knowledge/ArticleEditorPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const ARTICLE = { id: 'a-1', title: 'Hours', slug: 'hours', content: '<p>9-5</p>', excerpt: '', locale: 'en', status: 'draft', updated_at: '2026-12-20T10:00:00Z', locked: false };
let permissions: () => Response;
let refusal: Record<string, unknown> | null;

beforeAll(() => {
  globalThis.ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
});
beforeEach(() => {
  h.toast.mockClear();
  refusal = null;
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method && refusal) return json(refusal, 403);
    if (String(url).includes('/knowledge-base/permissions')) return permissions();
    return /\/articles\/a-1/.test(String(url)) ? json({ article: ARTICLE }) : json({ articles: [ARTICLE], has_more: false });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const can = (over: Record<string, boolean>) => () => json({ manage: true, publish: true, sources: true, ...over });
const READER = can({ manage: false, publish: false, sources: false });
const open = (path: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/knowledge-base" element={<KnowledgeBasePage />} />
        <Route path="/articles/new" element={<ArticleEditorPage />} />
        <Route path="/articles/:id" element={<ArticleEditorPage />} />
        <Route path="*" element={<p>elsewhere</p>} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const button = (name: string) => screen.queryByRole('button', { name });
const read = () => waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([u]) => String(u).includes('/permissions'))).toBe(true));

describe('somebody who may not write articles', () => {
  beforeEach(() => { permissions = READER; });

  it('reads the list: no new article, no AI builder, no delete', async () => {
    open('/knowledge-base');
    expect(await screen.findByText('Hours')).toBeInTheDocument();
    await waitFor(() => expect(button('knowledgeBase.newArticle')).toBeNull());
    expect(button('knowledgeBase.aiBuilder.cta')).toBeNull();
    expect(button('common.delete')).toBeNull();
    expect(button('knowledgeBase.editor.view')).toBeInTheDocument();
  });

  it('the address of a new article says why instead of an empty editor', async () => {
    open('/articles/new');
    expect(await screen.findByText('knowledgeBase.editor.manageDenied')).toBeInTheDocument();
    expect(screen.queryByLabelText('body')).toBeNull();
  });

  it('a saved article opens to read', async () => {
    open('/articles/a-1');
    expect(await screen.findByDisplayValue('Hours')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByDisplayValue('Hours')).toBeDisabled());
    expect(button('common.save')).toBeNull();
  });

  it('the Q&A is a list to read', async () => {
    open('/knowledge-base?tab=qna');
    expect(await screen.findByText('Where?')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('switch')).toBeNull());
    expect(button('aiAgent.qna.add') ?? button('Add')).toBeNull();
    expect(button('Delete') ?? button('aiAgent.qna.delete')).toBeNull();
  });
});

describe('everybody else', () => {
  it('may write: every button is there', async () => {
    permissions = can({});
    open('/knowledge-base');
    expect(await screen.findByText('Hours')).toBeInTheDocument();
    await read();
    for (const name of ['knowledgeBase.newArticle', 'knowledgeBase.aiBuilder.cta', 'common.edit', 'common.delete']) expect(button(name), name).toBeInTheDocument();
  });

  it.each([['failed', () => json({ error: 'permission_check_unavailable' }, 503)], ['is not known to the server', () => json({}, 404)]])('the read %s: the page as before', async (_n, answer) => {
    permissions = answer;
    open('/articles/new');
    await read();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByLabelText('body')).toBeInTheDocument();
    expect(button('common.create')).toBeInTheDocument();
  });

  it.each([
    ['can_manage_knowledge_base', 'knowledgeBase.editor.manageDenied'],
    ['can_publish_knowledge_base', 'knowledgeBase.editor.permissionDenied'],
  ])('a save refused for %s names it', async (permission, sentence) => {
    permissions = can({});
    refusal = { error: 'knowledge_base_permission_denied', permission };
    open('/articles/a-1');
    await screen.findByDisplayValue('Hours');
    fireEvent.click(button('common.save')!);
    await waitFor(() => expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ description: sentence })));
  });
});

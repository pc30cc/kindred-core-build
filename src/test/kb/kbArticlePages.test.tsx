/**
 * How the dashboard reads articles (src/lib/knowledge-base-api.ts,
 * src/hooks/useKnowledgeBase.ts): the list page by page to its end, so a
 * search, a count or a delete reaches every article of a large knowledge
 * base; the editor's article on its own, as it is saved now.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({ default: ({ value }: { value: string }) => <div data-testid="rte">{value}</div> }));

import { knowledgeBaseApi } from '@/lib/knowledge-base-api';
import ArticleEditorPage from '@/pages/app/knowledge/ArticleEditorPage';

const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const articles = (from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `a-${from + i}` }));
const fetchMock = vi.fn<(url: string) => Promise<Response>>();
const asked = () => fetchMock.mock.calls.map(([url]) => String(url).replace(/^.*\/api/, '/api'));

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('the list', () => {
  it('is read to its end, each article once', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ articles: articles(0, 500), has_more: true }))
      // Someone saved an article meanwhile: the pages moved by one.
      .mockResolvedValueOnce(reply({ articles: articles(499, 999), has_more: true }))
      .mockResolvedValueOnce(reply({ articles: articles(999, 1002), has_more: false }));
    const all = await knowledgeBaseApi.listArticles('ws-1', undefined, 'published');
    expect(all.map((a) => a.id)).toEqual(articles(0, 1002).map((a) => a.id));
    expect(asked()).toEqual([
      '/api/knowledge-base/articles?workspaceId=ws-1&status=published',
      '/api/knowledge-base/articles?workspaceId=ws-1&status=published&offset=500',
      '/api/knowledge-base/articles?workspaceId=ws-1&status=published&offset=1000',
    ]);
  });

  it('is one request when nothing follows, also from a server that does not say', async () => {
    fetchMock.mockImplementation(async () => reply({ articles: articles(0, 3) }));
    expect(await knowledgeBaseApi.listArticles('ws-1')).toHaveLength(3);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('is an error when a page of it cannot be read, never a part of it', async () => {
    fetchMock
      .mockResolvedValueOnce(reply({ articles: articles(0, 500), has_more: true }))
      .mockResolvedValueOnce(reply({ error: 'query_failed' }, 500));
    await expect(knowledgeBaseApi.listArticles('ws-1')).rejects.toMatchObject({ code: 'query_failed' });
  });
});

describe('the editor', () => {
  const saved = (title: string) => ({ id: 'a-900', title, slug: 'a-900', content: `<p>${title}</p>`, excerpt: '', locale: 'en', status: 'published', locked: false });
  let client: QueryClient;
  beforeEach(() => { client = new QueryClient({ defaultOptions: { queries: { retry: false } } }); });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={['/articles/a-900']}><Routes><Route path="/articles/:id" element={children} /></Routes></MemoryRouter>
    </QueryClientProvider>
  );

  it('opens an article by its id, each time as it is saved then', async () => {
    fetchMock.mockImplementation(async () => reply({ article: saved('First text') }));
    const first = render(<ArticleEditorPage />, { wrapper });
    expect((await screen.findByTestId('rte')).textContent).toBe('<p>First text</p>');
    // Beside it: what the person may do, and which languages the widget has.
    expect(new Set(asked().filter((url) => !url.includes('/permissions') && url !== '/api/content-translations/ws-1'))).toEqual(new Set(['/api/knowledge-base/articles/a-900?workspaceId=ws-1']));
    first.unmount();
    await waitFor(() => expect(client.getQueryCache().findAll({ queryKey: ['kb-articles'] })).toEqual([]));

    fetchMock.mockImplementation(async () => reply({ article: saved('Second text') }));
    render(<ArticleEditorPage />, { wrapper });
    expect((await screen.findByTestId('rte')).textContent).toBe('<p>Second text</p>');
  });

  it('says so when the article is gone', async () => {
    fetchMock.mockImplementation(async () => reply({ error: 'not_found' }, 404));
    render(<ArticleEditorPage />, { wrapper });
    expect(await screen.findByText('knowledgeBase.editor.notFound')).toBeTruthy();
  });
});

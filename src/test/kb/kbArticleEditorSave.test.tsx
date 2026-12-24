/**
 * What the article editor sends and shows on a save
 * (src/pages/app/knowledge/ArticleEditorPage.tsx): an empty slug goes as it
 * is, the server makes it from the title; an edit names the version it was
 * made on, and that version is the newest one read before the writer began;
 * a taken slug and an article saved elsewhere each say so.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const h = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock('@/i18n', async () => {
  const dict = (await import('@/i18n/locales/fa')).default as unknown;
  const t = (k: string) => {
    const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], dict);
    return typeof v === 'string' ? v : k;
  };
  return { useTranslation: () => ({ t, locale: 'fa', dir: 'rtl' }) };
});
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['fa'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (v: string) => void }) => (
    <textarea data-testid="body" value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import ArticleEditorPage from '@/pages/app/knowledge/ArticleEditorPage';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const V1 = '2026-12-20T10:00:00.000001+00:00';
const V2 = '2026-12-20T11:00:00.000001+00:00';
const saved = (content: string, updated_at: string) => ({
  id: 'a-1', title: 'راهنما', slug: 'help', content, excerpt: '', locale: 'fa', status: 'draft', updated_at, locked: false,
});

let current = saved('first', V1);
let refusal: Response | null = null;
const writes: Array<{ method: string; article: Record<string, unknown> }> = [];
let client: QueryClient;

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  current = saved('first', V1);
  refusal = null;
  writes.length = 0;
  h.toast.mockClear();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method) {
      writes.push({ method: init.method, article: JSON.parse(String(init.body)).article });
      return refusal ?? json({ article: current });
    }
    // The article on its own, or the list it is found in.
    return /\/articles\/a-1/.test(url) ? json({ article: current }) : json({ articles: [current] });
  }));
});
afterEach(() => vi.unstubAllGlobals());

const open = (path: string) => render(
  <QueryClientProvider client={client}>
    <MemoryRouter initialEntries={[path]}>
      <Routes>
        <Route path="/articles/new" element={<ArticleEditorPage />} />
        <Route path="/articles/:id" element={<ArticleEditorPage />} />
        <Route path="*" element={null} />
      </Routes>
    </MemoryRouter>
  </QueryClientProvider>,
);
const body = () => screen.findByTestId('body') as Promise<HTMLTextAreaElement>;
const save = () => fireEvent.click(screen.getByRole('button', { name: /^(ذخیره|ایجاد)$/ }));
const readAgain = () => client.invalidateQueries({ queryKey: ['kb-articles'] });

describe('the article editor', () => {
  it('a Persian title without a slug: the slug goes empty, and its address counts as a clean one', async () => {
    open('/articles/new');
    fireEvent.change(screen.getByPlaceholderText('عنوان مقاله'), { target: { value: 'راهنمای خرید' } });
    const tip = screen.getByText('نامک (Slug) تمیز');
    expect(tip.className).toBe('text-foreground');
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: 'POST', article: { title: 'راهنمای خرید', slug: '' } });
    expect(writes[0].article).not.toHaveProperty('expected_updated_at');
  });

  it('two clicks at once create one article', async () => {
    open('/articles/new');
    fireEvent.change(screen.getByPlaceholderText('عنوان مقاله'), { target: { value: 'One' } });
    const button = screen.getByRole('button', { name: /^(ذخیره|ایجاد)$/ });
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(writes).toHaveLength(1);
  });

  it('a title past the server\'s length is said, and not sent', async () => {
    open('/articles/new');
    fireEvent.change(screen.getByPlaceholderText('عنوان مقاله'), { target: { value: 'م'.repeat(301) } });
    fireEvent.click(screen.getByRole('button', { name: 'ایجاد' }));
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(h.toast.mock.calls[0][0].description).toContain('عنوان خیلی بلند است');
    expect(writes).toEqual([]);
  });

  it('a slug that is taken says so', async () => {
    refusal = json({ error: 'slug_taken' }, 409);
    open('/articles/new');
    fireEvent.change(screen.getByPlaceholderText('عنوان مقاله'), { target: { value: 'One' } });
    fireEvent.change(screen.getByPlaceholderText('my-article-slug'), { target: { value: ' pay ' } });
    save();
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(writes[0].article.slug).toBe('pay');
    expect(h.toast.mock.calls[0][0].description).toMatch(/^این نامک را مقالهٔ دیگری دارد/);
  });

  it('shows the newer text read before the writer begins, and names that version', async () => {
    open('/articles/a-1');
    await waitFor(async () => expect((await body()).value).toBe('first'));
    current = saved('second', V2);
    await readAgain();
    await waitFor(async () => expect((await body()).value).toBe('second'));
    fireEvent.change(await body(), { target: { value: 'mine' } });
    save();
    await waitFor(() => expect(writes).toHaveLength(1));
    expect(writes[0]).toMatchObject({ method: 'PATCH', article: { content: 'mine', expected_updated_at: V2 } });
  });

  it('keeps what the writer has begun, names the version it began on, and says when it is no longer the last one', async () => {
    refusal = json({ error: 'article_changed' }, 409);
    open('/articles/a-1');
    await waitFor(async () => expect((await body()).value).toBe('first'));
    fireEvent.change(await body(), { target: { value: 'mine' } });
    current = saved('second', V2);
    await readAgain();
    expect((await body()).value).toBe('mine');
    save();
    await waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(writes[0].article.expected_updated_at).toBe(V1);
    expect(h.toast.mock.calls[0][0]).toMatchObject({ variant: 'destructive', description: expect.stringMatching(/جای دیگری ذخیره شده است/) });
    expect((await body()).value).toBe('mine');
  });
});

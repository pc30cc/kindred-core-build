/**
 * Simple billing phase 4 — how the dashboard shows an article over the plan's
 * max_kb_articles (the server marks it `locked: true`):
 *   - the list: a lock badge with the "upgrade or delete older articles"
 *     tooltip, the row opens read-only, delete stays available (asked first,
 *     as for every article, and a refusal says why);
 *   - the editor: a notice, every field disabled, Save disabled;
 *   - an unlocked article is unchanged (no badge, Save enabled).
 * Texts come from the `kb.locked.*` keys of the real locale files.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const h = vi.hoisted(() => ({
  articles: [] as Array<Record<string, unknown>>,
  locale: 'en',
  navigate: vi.fn(),
  deleteMutate: vi.fn(),
  updateMutate: vi.fn(),
  params: {} as { id?: string },
  toast: vi.fn(),
}));

vi.mock('@/i18n', async () => {
  const dicts: Record<string, unknown> = {
    en: (await import('@/i18n/locales/en')).default,
    fa: (await import('@/i18n/locales/fa')).default,
  };
  // `kb.locked.*` and the delete texts from the locale files; every other key comes back as is.
  const t = (k: string, vars?: Record<string, string>) => {
    if (/^knowledgeBase\.delete/.test(k)) return String((dicts[h.locale] as { knowledgeBase: Record<string, string> }).knowledgeBase[k.split('.')[1]]).replace('{{title}}', vars?.title ?? '');
    if (!k.startsWith('kb.locked.')) return k;
    const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], dicts[h.locale]);
    return typeof v === 'string' ? v : k;
  };
  return { useTranslation: () => ({ t, locale: h.locale, dir: h.locale === 'fa' ? 'rtl' : 'ltr' }) };
});
// The widget speaks one language: nothing to translate (contentTranslationArticleTab.test.tsx).
vi.mock('@/hooks/useContentTranslations', () => ({ useContentTranslationsOverview: () => ({ data: undefined }) }));
vi.mock('@/hooks/useKeysOnSale', () => ({ useKeysOnSale: () => [] }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: 'ws-1' }),
  useWorkspacePath: () => (p: string) => p,
}));
vi.mock('@/hooks/usePlatformRegion', () => ({
  usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
  useSearchParams: () => [new URLSearchParams(), vi.fn()],
  useParams: () => h.params,
}));
vi.mock('@/components/app/knowledge/KnowledgeQnaTab', () => ({ default: () => null }));
vi.mock('@/components/app/knowledge/KnowledgeFilesTab', () => ({ default: () => null }));
// The assistant's tabs and who sees them: knowledgeBaseAiTabs.test.tsx.
vi.mock('@/components/app/knowledge/useKnowledgeAiTabs', () => ({
  useKnowledgeAiTabs: () => ({ known: true, web: false, learning: false, status: false }),
}));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value }: { value: string }) => <div data-testid="rte">{value}</div>,
}));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
// The editor's author select (its own test: kbArticleAuthorUi.test.tsx).
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/hooks/useKnowledgeBase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useKnowledgeBase')>()),
  useKBArticles: () => ({ data: h.articles, isLoading: false }),
  useKBArticle: (_ws: string, id?: string) => ({ data: h.articles.find((a) => a.id === id), isLoading: false }),
  useKBPermissions: () => ({ manage: true, publish: true, sources: true }),
  useDeleteKBArticle: () => ({ mutate: h.deleteMutate }),
  useCreateKBArticle: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useUpdateKBArticle: () => ({ mutateAsync: h.updateMutate, isPending: false }),
}));

import KnowledgeBasePage from '@/pages/app/KnowledgeBasePage';
import ArticleEditorPage from '@/pages/app/knowledge/ArticleEditorPage';
import { KnowledgeBaseApiError } from '@/lib/knowledge-base-api';

function article(id: string, title: string, locked?: boolean) {
  return {
    id, title, slug: id, content: '<p>body</p>', excerpt: '', locale: 'en', status: 'published',
    workspace_id: 'ws-1', knowledge_base_categories: null, ...(locked === undefined ? {} : { locked }),
  };
}

beforeEach(() => {
  h.locale = 'en';
  h.params = {};
  h.navigate.mockReset();
  h.deleteMutate.mockReset();
  h.updateMutate.mockReset();
  h.toast.mockReset();
  h.articles = [article('a-1', 'Open article', false), article('a-2', 'Locked article', true)];
});

afterEach(() => vi.restoreAllMocks());

describe('KnowledgeBasePage — deleting an article', () => {
  const bin = (container: HTMLElement) => container.querySelectorAll('[data-kb-delete]')[0];

  it('is asked first, by the article\'s title; a no deletes nothing', () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const { container } = render(<KnowledgeBasePage />);
    fireEvent.click(bin(container));
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('"Open article"'));
    expect(h.deleteMutate).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.click(bin(container));
    expect(h.deleteMutate.mock.calls.map(([id]) => id)).toEqual(['a-1']);
  });

  it('says when it was refused, and why when that is the member\'s permission', () => {
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    const { container } = render(<KnowledgeBasePage />);
    fireEvent.click(bin(container));
    const { onError } = h.deleteMutate.mock.calls[0][1];
    onError(new KnowledgeBaseApiError(403, { error: 'knowledge_base_permission_denied' }));
    onError(new TypeError('Failed to fetch'));
    expect(h.toast.mock.calls.map(([x]) => x)).toEqual([
      { variant: 'destructive', title: 'The article could not be deleted.', description: 'You do not have permission to change the Knowledge Base.' },
      { variant: 'destructive', title: 'The article could not be deleted.', description: undefined },
    ]);
  });
});

describe('KnowledgeBasePage — locked articles', () => {
  it('marks only the locked row, with the plan tooltip', () => {
    const { container } = render(<KnowledgeBasePage />);
    const badges = container.querySelectorAll('[data-kb-lock-badge]');
    expect(badges).toHaveLength(1);
    expect(badges[0].textContent).toContain('Locked');
    expect(badges[0].getAttribute('title')).toBe('Locked by your plan limit: upgrade, or delete older articles.');
    const rows = container.querySelectorAll('[data-kb-locked="true"]');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Locked article');
  });

  it('a locked row still opens (read-only) and can still be deleted', () => {
    const { container } = render(<KnowledgeBasePage />);
    const row = container.querySelector('[data-kb-locked="true"]')!;
    const buttons = row.querySelectorAll('button');
    fireEvent.click(buttons[0]);
    expect(h.navigate).toHaveBeenCalledWith('/knowledge-base/articles/a-2');
    vi.spyOn(window, 'confirm').mockReturnValue(true);
    fireEvent.click(buttons[1]);
    expect(h.deleteMutate.mock.calls.map(([id]) => id)).toEqual(['a-2']);
  });

  it('Persian text uses Persian letters', () => {
    h.locale = 'fa';
    const { container } = render(<KnowledgeBasePage />);
    const badge = container.querySelector('[data-kb-lock-badge]')!;
    expect(badge.textContent).toContain('قفل‌شده');
    expect(badge.getAttribute('title')).not.toMatch(/[يك]/);
  });
});

describe('ArticleEditorPage — locked article', () => {
  it('shows the notice and disables every field and Save', () => {
    h.params = { id: 'a-2' };
    const { container } = render(<ArticleEditorPage />);
    expect(container.querySelector('[data-kb-locked-notice]')?.textContent).toMatch(/over your plan's article limit/);
    expect(container.querySelector('fieldset')?.disabled).toBe(true);
    const save = screen.getByText('knowledgeBase.editor.publishAction').closest('button')!;
    expect(save.disabled).toBe(true);
    fireEvent.click(save);
    expect(h.updateMutate).not.toHaveBeenCalled();
  });

  it('an unlocked article is editable as before', () => {
    h.params = { id: 'a-1' };
    const { container } = render(<ArticleEditorPage />);
    expect(container.querySelector('[data-kb-locked-notice]')).toBeNull();
    expect(container.querySelector('fieldset')?.disabled).toBe(false);
    expect(screen.getByText('knowledgeBase.editor.publishAction').closest('button')!.disabled).toBe(false);
  });
});

describe('KnowledgeBasePage — the figures over the list', () => {
  it('count what is recorded: the articles, visitors\' helpful votes and the published ones', () => {
    h.articles = [
      { ...article('a-1', 'One'), feedback: { helpful: 4, neutral: 1, notHelpful: 2 } },
      { ...article('a-2', 'Two'), feedback: { helpful: 3, neutral: 0, notHelpful: 0 } },
      { ...article('a-3', 'Three'), status: 'draft' },
    ];
    const { container } = render(<KnowledgeBasePage />);
    const cards = [...container.querySelectorAll('[data-kb-stats] .stat-card')].map((c) => c.textContent);
    expect(cards).toEqual(['3knowledgeBase.stats.articles', '7knowledgeBase.stats.helpful', '2knowledgeBase.published']);
  });
});

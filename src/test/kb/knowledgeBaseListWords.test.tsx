/**
 * The knowledge base's lists in the customer's words: an empty search or
 * filter is not an empty knowledge base, the counts on top are of every
 * article, and the files name no store, no job and no server note.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const h = vi.hoisted(() => ({ articles: [] as unknown[], statuses: [] as unknown[], files: [] as unknown[], logs: null as unknown, toast: vi.fn(), ws: { id: 'ws-1' } }));
// The widget speaks one language: nothing to translate (contentTranslationArticleTab.test.tsx).
vi.mock('@/hooks/useContentTranslations', () => ({ useContentTranslationsOverview: () => ({ data: undefined }) }));
vi.mock('@/hooks/useKeysOnSale', () => ({ useKeysOnSale: () => [] }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => h.ws, useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/hooks/useKnowledgeBase', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useKnowledgeBase')>()),
  useKBArticles: (_ws: string, _locale?: string, status?: string) => { h.statuses.push(status); return { data: h.articles, isLoading: false, refetch: vi.fn() }; },
  useKBPermissions: () => ({ manage: true, publish: true, sources: true }),
  useKBLockedText: () => (k: string) => k,
  useDeleteKBArticle: () => ({ mutate: vi.fn() }),
}));
vi.mock('@/components/app/knowledge/useKnowledgeAiTabs', () => ({ useKnowledgeAiTabs: () => ({ known: true, web: false, learning: false, status: false }) }));
vi.mock('@/components/app/knowledge/KnowledgeQnaTab', () => ({ default: () => null }));
// The page's own select, as the browser's: its options are what counts here.
vi.mock('@/components/ui/select', async () => {
  const React = await import('react');
  const Pick = React.createContext<(v: string) => void>(() => {});
  return {
    Select: ({ onValueChange, children }: { onValueChange: (v: string) => void; children: React.ReactNode }) => <Pick.Provider value={onValueChange}>{children}</Pick.Provider>,
    SelectTrigger: () => null, SelectValue: () => null,
    SelectContent: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    SelectItem: ({ value, children }: { value: string; children: React.ReactNode }) => {
      const pick = React.useContext(Pick);
      return <button onClick={() => pick(value)}>{children}</button>;
    },
  };
});
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    listAiFiles: async () => ({ items: h.files }),
    getAiFileLimits: async () => ({ used: 1, maxFiles: 5, effectiveMaxFileSizeMB: 25, storageProvider: 'minio', storageReady: true }),
    getAiFileLogs: async () => h.logs,
    uploadAiFile: async () => ({ jobId: 'f86ac1db-0000' }),
  },
}));

import { I18nProvider } from '@/i18n';
import KnowledgeBasePage from '@/pages/app/KnowledgeBasePage';
import { formatFileSize } from '@/lib/storageUnits';

const show = (url = '/') => render(<MemoryRouter initialEntries={[url]}><I18nProvider><KnowledgeBasePage /></I18nProvider></MemoryRouter>);
const counts = () => [...document.querySelectorAll('[data-kb-stats] .text-lg')].map((el) => el.textContent);
afterEach(() => { cleanup(); h.toast.mockReset(); });

describe('the article list', () => {
  const articles = [
    { id: '1', title: 'Shipping cost', status: 'published', feedback: { helpful: 2 } },
    { id: '2', title: 'Returns', status: 'draft' },
  ];

  it('without any article: how to begin', () => {
    h.articles = [];
    show();
    expect(screen.getByText('No articles yet')).toBeTruthy();
    fireEvent.change(screen.getByPlaceholderText('Search articles...'), { target: { value: 'x' } });
    expect(screen.getByText('No articles yet')).toBeTruthy();
  });

  it('a search or a status nothing has says that, and leaves the counts', () => {
    h.articles = articles;
    show();
    expect(counts()).toEqual(['2', '2', '1']);
    fireEvent.change(screen.getByPlaceholderText('Search articles...'), { target: { value: ' warranty ' } });
    expect(screen.getByText('Nothing found for "warranty"')).toBeTruthy();
    expect(screen.queryByText('Create your first article to get started')).toBeNull();
    fireEvent.change(screen.getByPlaceholderText('Search articles...'), { target: { value: '' } });
    fireEvent.click(screen.getByRole('button', { name: 'Draft' }));
    expect(screen.getByText('Returns')).toBeTruthy();
    expect(screen.queryByText('Shipping cost')).toBeNull();
    expect(counts()).toEqual(['2', '2', '1']);
    fireEvent.click(screen.getByRole('button', { name: 'Archived' }));
    expect(screen.getByText('No article with this status')).toBeTruthy();
    // The list is read whole: a filter asks the server for nothing less.
    expect(h.statuses.every((s) => s === undefined || s === 'all')).toBe(true);
  });
});

describe('the files', () => {
  it('name no store, no reader and no job, in the list, after an upload and in the events', async () => {
    h.files = [{ id: 'f1', name: 'prices.pdf', status: 'syncing', metadata: { size_bytes: 512, storage_provider: 'minio', parser: 'pdf-parse', job_status: 'queued' } }];
    h.logs = {
      jobs: [{ id: 'f86ac1db-0000', status: 'completed', attempts: 1, created_at: '2026-12-20T10:00:00Z' }],
      items: [
        { id: 'l1', status: 'file_parse_failed', message: 'no_text_extracted', created_at: '2026-12-20T10:00:00Z' },
        { id: 'l2', status: 'file_stored', message: 'Original stored', created_at: '2026-12-20T10:00:00Z' },
      ],
    };
    const { container } = show('/?tab=files');
    expect(await screen.findByText('prices.pdf')).toBeTruthy();
    fireEvent.click(screen.getByTitle('Logs'));
    expect(await screen.findByText('The text could not be read')).toBeTruthy();
    expect(screen.getByText('This PDF has no extractable text. OCR is not enabled.')).toBeTruthy();
    expect(document.body.textContent).toContain('512 B');
    expect(document.body.textContent).not.toMatch(/minio|pdf-parse|f86ac1db|Original stored|file_|storage/i);
    fireEvent.change(container.querySelector('input[type=file]')!, { target: { files: [new File(['a'], 'a.txt', { type: 'text/plain' })] } });
    await vi.waitFor(() => expect(h.toast).toHaveBeenCalled());
    expect(h.toast.mock.calls[0][0].description).toBe('The file is being read in the background.');
  });

  it('a size is in the page\'s language', () => {
    expect([formatFileSize(512, 'fa'), formatFileSize(3482, 'fa'), formatFileSize(3482, 'en'), formatFileSize(2.5 * 1024 * 1024, 'tr')]).toEqual(['۵۱۲ بایت', '۳٫۴ کیلوبایت', '3.4 KB', '2,5 MB']);
  });
});

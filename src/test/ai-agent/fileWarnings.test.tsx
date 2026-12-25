/**
 * What the reader of an uploaded file noted about it (a guessed encoding, a
 * text cut short) is said in words, in every language of the panel.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const LOCALES = { en, fa, tr };
let locale: keyof typeof LOCALES = 'en';
const words = (key: string): string => {
  const text = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown> | undefined)?.[part], LOCALES[locale]);
  return typeof text === 'string' ? text : key;
};

vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'acme' }) }));
vi.mock('@/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/i18n')>()),
  useTranslation: () => ({ locale, dir: locale === 'fa' ? 'rtl' : 'ltr', t: words }),
}));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    listAiFiles: async () => ({
      items: [{
        id: 'f-1', name: 'prices.csv', source_type: 'file', status: 'active', last_error: null,
        metadata: { job_status: 'completed', warnings: ['encoding_guessed', 'text_truncated'] },
      }],
    }),
    getAiFileLimits: async () => null,
    getAiFileLogs: async () => ({
      jobs: [],
      items: [
        { id: 'l-1', status: 'file_index_completed', message: 'Indexed', created_at: '2026-12-01T10:00:00Z' },
        { id: 'l-2', status: 'file_parse_failed', message: 'empty_text', created_at: '2026-12-01T09:00:00Z' },
        { id: 'l-3', status: 'file_job_failed_non_retryable', message: 'download_failed', created_at: '2026-12-01T08:00:00Z' },
      ],
    }),
  },
}));

import KnowledgeFilesTab from '@/components/app/knowledge/KnowledgeFilesTab';

afterEach(cleanup);

describe('a file\'s warnings', () => {
  it.each(['en', 'fa', 'tr'] as const)('are words, not codes: %s', async (language) => {
    locale = language;
    render(<KnowledgeFilesTab />);
    const { encoding_guessed: guessed, text_truncated: cut } = LOCALES[language].knowledgeBase.files.warning;
    expect(await screen.findByText(`⚠ ${guessed} ${cut}`)).toBeInTheDocument();
    expect(guessed).toContain('UTF-8');
  });
});

describe('a file\'s log', () => {
  it.each(['en', 'fa', 'tr'] as const)('is words, not codes, and its name keeps its digits: %s', async (language) => {
    locale = language;
    render(<KnowledgeFilesTab />);
    expect(await screen.findByText('prices.csv')).toHaveAttribute('data-latin-digits');
    fireEvent.click(screen.getByTitle(LOCALES[language].knowledgeBase.files.logs));
    const { syncStatus, syncCode } = LOCALES[language].aiAgent.overview;
    const { event } = LOCALES[language].knowledgeBase.files;
    expect(await screen.findByText(event.file_parse_failed)).toBeInTheDocument();
    expect(screen.getByText(syncCode.empty_text)).toBeInTheDocument();
    expect(screen.getByText(event.file_index_completed)).toBeInTheDocument();
    // An event the tab has no words of its own for has those of every sync log.
    expect(screen.getByText(syncStatus.file_job_failed_non_retryable)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/file_|empty_text|download_failed|Indexed/);
  });
});

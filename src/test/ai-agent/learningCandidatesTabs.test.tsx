/**
 * LearningCandidatesPage: a tab shows its own rows only, whichever answer
 * comes last; a list that could not be read is not an empty one; and a
 * conversion says when it changed a Q&A that was already there.
 */
import { beforeEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/i18n')>();
  const en = (await import('@/i18n/locales/en')).default as Record<string, unknown>;
  const at = (path: string) =>
    path.split('.').reduce<unknown>(
      (acc, part) => (acc && typeof acc === 'object' ? (acc as Record<string, unknown>)[part] : undefined),
      en,
    );
  return {
    ...actual,
    useTranslation: () => ({
      locale: 'en' as const,
      dir: 'ltr' as const,
      t: (key: string, params?: Record<string, string | number>) => {
        const raw = at(key);
        let value = typeof raw === 'string' ? raw : key;
        if (params) {
          for (const [k, v] of Object.entries(params)) value = value.replace(`{{${k}}}`, String(v));
        }
        return value;
      },
    }),
  };
});

const WS_ID = '77777777-7777-4777-8777-777777777777';

vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: WS_ID, slug: 'acme' }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

const CANDIDATE = {
  id: 'cand-1',
  workspace_id: WS_ID,
  conversation_id: 'conv-42',
  visitor_message_id: null,
  operator_message_id: null,
  question_text: 'pending question',
  answer_text: 'Yes, in 5 to 7 days.',
  normalized_question: 'do you ship to canada',
  source_type: 'conversation',
  locale: 'en',
  confidence_score: null,
  status: 'pending',
  suggested_title: null,
  suggested_answer: null,
  suggested_tags: [],
  reviewed_by: null,
  reviewed_at: null,
  metadata: { reason: 'no_answer', page_context: { current_page_url: 'https://example.com/shipping' } },
  created_at: '2026-10-30T10:00:00Z',
  updated_at: '2026-10-30T10:00:00Z',
};

vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    listLearningCandidates: vi.fn(async () => ({ items: [CANDIDATE] })),
    generateLearningCandidates: vi.fn(),
    convertLearningCandidateToQna: vi.fn(),
    getLearningCandidateStats: vi.fn(async () => ({ pending: 1, approved: 0, converted_to_qna: 0, converted_to_kb: 0, rejected: 0 })),
  },
}));

const LearningCandidatesPage = (await import('@/pages/app/ai-agent/LearningCandidatesPage')).default;
const { aiAgentApi } = await import('@/lib/ai-agent-api');
const { toast } = await import('@/hooks/use-toast');

const rowOf = (status: string) => ({ ...CANDIDATE, id: `cand-${status}`, status, question_text: `${status} question` });
const openTab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }), { button: 0 });
const list = vi.mocked(aiAgentApi.listLearningCandidates);

beforeEach(() => {
  vi.mocked(toast).mockClear();
  list.mockReset();
  list.mockImplementation((async (_ws: string, status: string) => ({ items: [rowOf(status)] })) as never);
});

describe('LearningCandidatesPage: the open tab', () => {
  it('a scan that ends after the tab changed reloads the open tab', async () => {
    let endScan!: (r: unknown) => void;
    vi.mocked(aiAgentApi.generateLearningCandidates).mockReturnValue(new Promise((r) => { endScan = r; }) as never);
    render(<LearningCandidatesPage />, { wrapper: MemoryRouter });
    await screen.findByDisplayValue('pending question');
    fireEvent.click(screen.getByRole('button', { name: /scan/i }));
    openTab('Rejected');
    await screen.findByDisplayValue('rejected question');
    const calls = list.mock.calls.length;
    await act(async () => { endScan({ created: 1, skipped: 0, scanned: 1 }); });
    await waitFor(() => expect(list.mock.calls.length).toBeGreaterThan(calls));
    expect(list.mock.calls.at(-1)?.[1]).toBe('rejected');
    expect(screen.getByDisplayValue('rejected question')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('pending question')).toBeNull();
  });

  it('a slower answer of the tab before is dropped, and its rows are not drawn meanwhile', async () => {
    let slow!: (r: unknown) => void;
    list.mockImplementationOnce((() => new Promise((r) => { slow = r; })) as never);
    render(<LearningCandidatesPage />, { wrapper: MemoryRouter });
    openTab('Rejected');
    await screen.findByDisplayValue('rejected question');
    await act(async () => { slow({ items: [rowOf('pending')] }); });
    expect(screen.queryByDisplayValue('pending question')).toBeNull();
    expect(screen.getByDisplayValue('rejected question')).toBeInTheDocument();
  });

  it('a list that could not be read says so and is read again on request', async () => {
    list.mockRejectedValueOnce(new Error('down'));
    render(<LearningCandidatesPage />, { wrapper: MemoryRouter });
    expect(await screen.findByRole('alert')).toHaveTextContent('Failed to load candidates');
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(await screen.findByDisplayValue('pending question')).toBeInTheDocument();
  });

  it.each([
    [{ ok: true, qna_id: 'q', deduped: true, answer_replaced: true }, /already in Q&A/],
    [{ ok: true, qna_id: 'q', deduped: false }, /^Converted to Q&A$/],
  ])('converting says what happened: %j', async (answer, title) => {
    vi.mocked(aiAgentApi.convertLearningCandidateToQna).mockResolvedValue(answer as never);
    render(<LearningCandidatesPage />, { wrapper: MemoryRouter });
    await screen.findByDisplayValue('pending question');
    fireEvent.click(screen.getByRole('button', { name: 'Convert to Q&A' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: expect.stringMatching(title) }));
  });
});

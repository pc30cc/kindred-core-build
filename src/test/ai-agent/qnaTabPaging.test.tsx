/**
 * The Knowledge Base's Q&A tab reaches every entry: it reads a page, asks for
 * the next ones, and searches on the server, not in the page it has.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'acme' }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
const { api } = vi.hoisted(() => ({
  api: { listQna: vi.fn(), getLearningCandidateStats: vi.fn(), updateQna: vi.fn() },
}));
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: api }));

import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import KnowledgeQnaTab from '@/components/app/knowledge/KnowledgeQnaTab';

const ENTRIES = Array.from({ length: 13 }, (_, n) => ({
  id: `q-${n}`, question: `Question ${n}`, answer: `Answer ${n}`, locale: 'en', enabled: true,
}));

configure({ asyncUtilTimeout: 4000 }); // a busy machine draws slower than the default second

/** The server of this test gives pages of ten. */
beforeEach(() => {
  vi.clearAllMocks();
  api.getLearningCandidateStats.mockResolvedValue({ pending: 4 });
  api.updateQna.mockResolvedValue({});
  api.listQna.mockImplementation(async (_ws: string, page: { q: string; offset: number; limit: number }) => {
    const hits = ENTRIES.filter((e) => e.question.includes(page.q));
    return { items: hits.slice(page.offset, page.offset + 10), total: hits.length, counts: { all: 13, enabled: 13 } };
  });
});

const more = () => screen.queryByText('Load more');

describe('the Q&A tab', () => {
  it('counts all the entries and loads the next page until the last one', async () => {
    render(<KnowledgeQnaTab />);
    expect(await screen.findByText('Question 9')).toBeInTheDocument();
    expect(screen.getAllByText('13')).toHaveLength(2);
    expect(screen.queryByText('Question 10')).toBeNull();
    expect(screen.getByText('10 / 13')).toBeInTheDocument();
    fireEvent.click(more()!);
    expect(await screen.findByText('Question 12')).toBeInTheDocument();
    expect(screen.getByText('Question 0')).toBeInTheDocument();
    expect(more()).toBeNull();
    expect(api.listQna).toHaveBeenLastCalledWith('ws-1', { q: '', locale: '', offset: 10, limit: 100 });
  });

  it('a search is asked of the server, once the typing stops', async () => {
    render(<KnowledgeQnaTab />);
    await screen.findByText('Question 0');
    const box = screen.getByPlaceholderText('Search questions and answers...');
    fireEvent.change(box, { target: { value: 'Question 1' } });
    fireEvent.change(box, { target: { value: 'Question 12' } });
    expect(await screen.findByText('Question 12')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('Question 0')).toBeNull());
    expect(api.listQna).toHaveBeenCalledTimes(2);
    expect(api.listQna).toHaveBeenLastCalledWith('ws-1', { q: 'Question 12', locale: '', offset: 0, limit: 100 });
    fireEvent.change(box, { target: { value: 'nothing like it' } });
    expect(await screen.findByText('No Q&A matches your search.')).toBeInTheDocument();
  });

  it('an entry turned off leaves the count of the enabled ones', async () => {
    render(<KnowledgeQnaTab />);
    await screen.findByText('Question 0');
    fireEvent.click(screen.getAllByRole('switch')[0]);
    expect(await screen.findByText('12')).toBeInTheDocument();
  });

  it('the Add button opens and closes the form, and what was typed waits in it as unsaved', async () => {
    render(<KnowledgeQnaTab />);
    await screen.findByText('Question 0');
    const add = screen.getByRole('button', { name: 'Add' });
    fireEvent.click(add);
    expect(hasUnsavedChanges()).toBe(false);
    fireEvent.change(screen.getByPlaceholderText('Question'), { target: { value: 'Do you ship?' } });
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(add);
    expect(screen.queryByPlaceholderText('Question')).toBeNull();
    fireEvent.click(add);
    expect(screen.getByPlaceholderText('Question')).toHaveValue('Do you ship?');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(hasUnsavedChanges()).toBe(false);

    fireEvent.click(screen.getAllByTitle('Edit')[0]);
    expect(hasUnsavedChanges()).toBe(false);
    fireEvent.change(screen.getByPlaceholderText('Question'), { target: { value: 'Question zero' } });
    expect(hasUnsavedChanges()).toBe(true);
  });
});

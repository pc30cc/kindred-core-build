/**
 * The knowledge base's training files while one of them is being read: the
 * panel asks again every few seconds, and the list stays where it is
 * meanwhile. A look in the background says nothing when it fails; the first
 * one, and one the person asked for, do.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({ list: vi.fn(), toast: vi.fn(), ws: { id: 'ws-1' } }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => h.ws }));
vi.mock('@/hooks/use-toast', () => ({ toast: h.toast }));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: { listAiFiles: (id: string) => h.list(id), getAiFileLimits: () => Promise.resolve(null) },
}));

import KnowledgeFilesTab from '@/components/app/knowledge/KnowledgeFilesTab';

const file = (job_status: string) => ({
  id: 'f-1', name: 'prices.pdf', status: job_status === 'done' ? 'active' : 'syncing', metadata: { job_status },
});
const settle = (ms = 0) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });

beforeEach(() => { vi.useFakeTimers(); h.list.mockReset(); h.toast.mockReset(); });
afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('training files being read', () => {
  it('the list stays while the next look is on its way, and takes its answer', async () => {
    h.list.mockResolvedValueOnce({ items: [file('running')] });
    render(<KnowledgeFilesTab />);
    await settle();
    expect(screen.getByText('prices.pdf')).toBeTruthy();

    let answer!: (v: unknown) => void;
    h.list.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
    await settle(4000);
    expect(h.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText('prices.pdf')).toBeTruthy();

    answer({ items: [{ ...file('done'), name: 'prices-read.pdf' }] });
    await settle();
    expect(screen.getByText('prices-read.pdf')).toBeTruthy();
    // Nothing is being read any more: no more looks.
    await settle(20_000);
    expect(h.list).toHaveBeenCalledTimes(2);
  });

  it('a look in the background that fails says nothing and is made again', async () => {
    h.list.mockResolvedValueOnce({ items: [file('running')] }).mockRejectedValue(new Error('offline'));
    render(<KnowledgeFilesTab />);
    await settle();
    await settle(8000);
    expect(h.list).toHaveBeenCalledTimes(3);
    expect(h.toast).not.toHaveBeenCalled();
    expect(screen.getByText('prices.pdf')).toBeTruthy();
  });

  it('the first look that fails is said', async () => {
    h.list.mockRejectedValue(new Error('offline'));
    render(<KnowledgeFilesTab />);
    await settle();
    expect(h.toast).toHaveBeenCalledTimes(1);
  });
});

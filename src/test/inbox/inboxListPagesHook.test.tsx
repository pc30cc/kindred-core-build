/**
 * useConversations past one page of the list, with the real React Query
 * client and a fake server that answers as GET /api/conversations does (a cap
 * on one read, `before`/`before_id`, `older`):
 *
 *   · the list opens on its newest page; `loadOlder` adds the next one until
 *     the end, then `hasOlder` is false;
 *   · a refetch keeps every page loaded, and so does one still out when a
 *     page lands;
 *   · a page that holds nothing this list shows is read past;
 *   · a server without pages (no `older`) is the whole list, and the older
 *     page is never offered under another tab's rows.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { appendListPage, inboxListPagesKey, useConversations } from '@/hooks/useConversations';

const WS = '11111111-1111-4111-8111-111111111111';
const CAP = 4;
type Row = { id: string; updated_at: string; hidden?: boolean };

let rows: Row[] = [];
let reads: string[] = [];
let delayNewest = 0;
let delayNext = 0;
let paged = true;
const row = (n: number, extra: Partial<Row> = {}): Row => ({
  id: `c${String(n).padStart(2, '0')}`, updated_at: new Date(Date.UTC(2026, 11, 1) - n * 60_000).toISOString(), ...extra,
});
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

beforeEach(() => {
  rows = Array.from({ length: 10 }, (_, i) => row(i));
  reads = [];
  delayNewest = 0;
  delayNext = 0;
  paged = true;
  vi.stubGlobal('fetch', vi.fn(async (input: string) => {
    const url = new URL(String(input), 'http://localhost');
    if (!url.pathname.endsWith('/api/conversations')) return json({ by_conversation: {} });
    const beforeId = url.searchParams.get('before_id');
    reads.push(beforeId ?? 'newest');
    const sorted = [...rows].sort((a, b) => (a.updated_at < b.updated_at ? 1 : -1));
    const from = beforeId ? sorted.findIndex((r) => r.id === beforeId) + 1 : 0;
    const page = sorted.slice(from, from + CAP);
    const last = page.at(-1);
    const older = last && from + CAP < sorted.length ? { before: last.updated_at, before_id: last.id } : null;
    if (!beforeId && delayNewest) await sleep(delayNewest);
    if (beforeId && delayNext) await sleep(delayNext);
    return json({ conversations: page.filter((r) => !r.hidden), ...(paged ? { older } : {}) });
  }));
});
afterEach(() => { vi.unstubAllGlobals(); });

function mount() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  const hook = renderHook(({ status }: { status: string }) => useConversations(WS, status), { wrapper, initialProps: { status: 'resolved' } });
  const ids = () => (hook.result.current.data ?? []).map((r) => r.id);
  return { qc, hook, ids };
}
const upTo = (n: number) => Array.from({ length: n }, (_, i) => row(i).id);

describe('useConversations: the list page by page', () => {
  it('opens on the newest page and reaches the end of the list', async () => {
    const { hook, ids } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    expect(ids()).toEqual(upTo(4));

    await act(() => hook.result.current.loadOlder());
    expect(ids()).toEqual(upTo(8));
    expect(hook.result.current.hasOlder).toBe(true);

    await act(() => hook.result.current.loadOlder());
    expect(ids()).toEqual(upTo(10));
    expect(hook.result.current.hasOlder).toBe(false);
    expect(reads).toEqual(['newest', 'c03', 'c07']);
  });

  it('a refetch keeps the pages loaded', async () => {
    const { qc, hook, ids } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    await act(() => hook.result.current.loadOlder());
    rows.push({ id: 'new', updated_at: '2026-12-02T00:00:00.000Z' });
    await act(() => qc.refetchQueries({ queryKey: ['conversations', WS] }));
    expect(ids()).toEqual(['new', ...upTo(7)]);
    expect(hook.result.current.hasOlder).toBe(true);
    await act(() => hook.result.current.loadOlder());
    expect(ids()).toEqual(['new', ...upTo(10)]);
  });

  it('a page landing while a refetch is out is kept', async () => {
    const { qc, hook, ids } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    delayNewest = 60;
    await act(async () => {
      void qc.invalidateQueries({ queryKey: ['conversations', WS] });
      await sleep(5);
      await hook.result.current.loadOlder();
    });
    expect(ids()).toEqual(upTo(8));
    await waitFor(() => expect(qc.isFetching()).toBe(0));
    await act(() => sleep(80));
    expect(ids()).toEqual(upTo(8));
    expect(hook.result.current.hasOlder).toBe(true);
  });

  it('a list read again before the page lands is followed from its new end', async () => {
    const { qc, hook, ids } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    delayNext = 40;
    await act(async () => {
      const adding = hook.result.current.loadOlder();
      rows = rows.filter((r) => r.id !== 'c01');
      await qc.refetchQueries({ queryKey: ['conversations', WS] });
      await adding;
    });
    expect(ids()).toEqual(upTo(9).filter((id) => id !== 'c01'));
    expect(hook.result.current.hasOlder).toBe(true);
  });

  it('reads past a page this list shows nothing of', async () => {
    rows = rows.map((r, i) => (i >= 4 && i < 8 ? { ...r, hidden: true } : r));
    const { hook, ids } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    await act(() => hook.result.current.loadOlder());
    expect(ids()).toEqual([...upTo(4), 'c08', 'c09']);
    expect(hook.result.current.hasOlder).toBe(false);
  });

  it('offers no further page for a server that has none, or under another tab\'s rows', async () => {
    const { qc, hook } = mount();
    await waitFor(() => expect(hook.result.current.hasOlder).toBe(true));
    // The next tab's pages are known, its rows are not here yet.
    qc.setQueryData(inboxListPagesKey(['conversations', WS, 'main', 'open', false, null, 'mine']), { pages: 1, older: { before: 'x', before_id: 'y' } });
    delayNewest = 40;
    paged = false;
    hook.rerender({ status: 'open' });
    expect(hook.result.current.isPlaceholderData).toBe(true);
    expect(hook.result.current.hasOlder).toBe(false);
    await waitFor(() => expect(hook.result.current.isPlaceholderData).toBe(false));
    expect(hook.result.current.hasOlder).toBe(false);
  });

  it('a page is added once per row, in the list\'s order', () => {
    const held = [row(0), row(1), row(9)];
    const page = [{ ...row(1), hidden: true }, row(2)];
    expect(appendListPage(held, page)).toEqual([row(0), page[0], row(2), row(9)]);
  });
});

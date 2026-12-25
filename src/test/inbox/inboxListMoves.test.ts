/**
 * A conversation somebody else resolved, closed or took leaves the list it no
 * longer belongs to, also when that list is the only one the panel holds: the
 * row is patched at once and read again, and the server decides.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createElement, type ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider, QueryObserver } from '@tanstack/react-query';
import type { OperatorEventPayload, RealtimeHandlers } from '@/realtime/types';

const subs = vi.hoisted(() => [] as RealtimeHandlers[]);
vi.mock('@/realtime/keepSubscribed', () => ({
  keepSubscribed: (_ws: string, _channel: string, handlers: RealtimeHandlers) => { subs.push(handlers); return () => {}; },
}));
const listMock = vi.hoisted(() => vi.fn());
vi.mock('@/lib/conversations-api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  conversationsApi: { list: listMock },
}));

const { useInboxListRealtime } = await import('@/hooks/useInboxListRealtime');
const { FLUSH_DELAY_MS } = await import('@/hooks/inboxListCache');

const WS = 'ws-1';
const LIST = ['conversations', WS, 'main', 'open', false, null, 'mine'];
const event = (kind: string, changes: Record<string, unknown>) =>
  ({ kind, conversation_id: 'a', workspace_id: WS, actor_id: 'colleague', changes }) as unknown as OperatorEventPayload;

beforeEach(() => { vi.useFakeTimers(); subs.length = 0; listMock.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

function open() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const rows = [{ id: 'a', status: 'open', priority: 'normal', assigned_to: 'me' }, { id: 'b', status: 'open' }];
  qc.setQueryData(LIST, rows);
  // The Inbox showing this list.
  new QueryObserver(qc, { queryKey: LIST, queryFn: () => rows, enabled: false }).subscribe(() => {});
  const wrapper = ({ children }: { children: ReactNode }) => createElement(QueryClientProvider, { client: qc }, children);
  renderHook(() => useInboxListRealtime(WS, 'me'), { wrapper });
  return { shown: () => qc.getQueryData<Array<Record<string, unknown>>>(LIST)! };
}

describe('the only list the panel holds', () => {
  it.each([
    ['resolved', 'conversation_resolved', { status: { from: 'open', to: 'resolved' } }],
    ['closed', 'conversation_resolved', { status: { from: 'open', to: 'closed' } }],
    ['given to a colleague', 'conversation_updated', { assigned_to: { from: 'me', to: 'colleague' } }],
  ])('drops a conversation that was %s', async (_what, kind, changes) => {
    listMock.mockResolvedValue({ ids: ['a'], conversations: [] });
    const { shown } = open();
    subs[0].onEvent!(event(kind, changes));
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + 1);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(listMock.mock.calls[0][0]).toMatchObject({ workspace_id: WS, status: 'open', ids: ['a'] });
    expect(shown().map((r) => r.id)).toEqual(['b']);
  });

  it('is only patched for a change that moves nothing', async () => {
    const { shown } = open();
    subs[0].onEvent!(event('conversation_updated', { priority: { from: 'normal', to: 'high' } }));
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + 1);
    expect(listMock).not.toHaveBeenCalled();
    expect(shown().find((r) => r.id === 'a')!.priority).toBe('high');
  });

  it('reads the row again when its files came, or did not', async () => {
    listMock.mockResolvedValue({ ids: ['a'], conversations: [{ id: 'a', status: 'open', last_message: { body: '', missing_files: [{}] } }] });
    const { shown } = open();
    subs[0].onEvent!({ ...event('conversation_updated', {}), reason: 'channel_files_settled' });
    await vi.advanceTimersByTimeAsync(FLUSH_DELAY_MS + 1);
    expect(listMock).toHaveBeenCalledTimes(1);
    expect(shown().find((r) => r.id === 'a')).toMatchObject({ last_message: { missing_files: [{}] } });
  });
});

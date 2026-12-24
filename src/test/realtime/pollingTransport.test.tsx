/**
 * The panel while there is no live transport (a lock or a failover to
 * polling, an outage): a visible tab reads the Inbox again on a timer, and
 * once the server hands out a live transport what the tab subscribed to
 * moves to it, without a reload.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('@/lib/supabase', () => ({ supabase: { rpc: async () => ({ data: null, error: null }) } }));

type Handlers = { onStatus?: (s: string, i?: { reason?: string }) => void; onEvent?: (p: unknown) => void };
/** The live adapter, as far as its subscriptions go. */
const live: Array<{ channel: string; handlers: Handlers; ended: boolean }> = [];
vi.mock('@/realtime/providers/centrifugo', () => ({
  CentrifugoClientProvider: class {
    readonly vendor = 'centrifugo';
    async subscribe(channel: string, handlers: Handlers) {
      const sub = { channel, handlers, ended: false };
      live.push(sub);
      handlers.onStatus?.('connecting');
      handlers.onStatus?.('open');
      return { unsubscribe: () => { sub.ended = true; } };
    }
  },
}));

const { resolveClientRealtimeProvider, noteServerVendor, __resetClientRealtimeCache } =
  await import('@/realtime/resolveClientRealtimeProvider');
const { useInboxListRealtime, LIST_POLL_MS } = await import('@/hooks/useInboxListRealtime');
const { useInboxRealtime, THREAD_POLL_MS } = await import('@/hooks/useInboxRealtime');

const WS = 'ws-1';
let vendor: 'polling_builtin' | 'centrifugo' = 'polling_builtin';
let visible: DocumentVisibilityState = 'visible';
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });

beforeEach(() => {
  __resetClientRealtimeCache();
  live.length = 0;
  vendor = 'polling_builtin';
  visible = 'visible';
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (String(url).includes('/operator-connect')
      ? { vendor, ...(vendor === 'centrifugo' ? { ws_url: 'wss://rt.test/ws', token: 't' } : {}) }
      : { overrides: [] }),
  })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the panel without a live transport', () => {
  it('moves what it subscribed to once the server has a live transport, and only that', async () => {
    const provider = await resolveClientRealtimeProvider(WS);
    expect(provider.vendor).toBe('polling');
    const status: string[] = [];
    const kept = await provider.subscribe('kept', { onStatus: (s) => { status.push(s); } });
    const left = await provider.subscribe('left', {});
    left.unsubscribe();

    // Still on polling: nothing moves, and nobody asks again.
    const asked = vi.mocked(fetch).mock.calls.length;
    noteServerVendor(WS, 'polling');
    await settle();
    expect([live.length, vi.mocked(fetch).mock.calls.length]).toEqual([0, asked]);

    vendor = 'centrifugo';
    noteServerVendor(WS, 'centrifugo');
    await settle();
    expect(live.map((s) => s.channel)).toEqual(['kept']);
    // Heard as a lost connection that came back, so what was missed is read.
    expect(status).toEqual(['open', 'closed', 'connecting', 'open']);
    expect((await resolveClientRealtimeProvider(WS)).vendor).toBe('centrifugo');

    // Once moved, the server's next answers change nothing.
    noteServerVendor(WS, 'centrifugo');
    await settle();
    expect(live).toHaveLength(1);
    kept.unsubscribe();
    expect(live[0].ended).toBe(true);
  });

  it('waits on polling again when the transport was gone before it was joined', async () => {
    const provider = await resolveClientRealtimeProvider(WS);
    await provider.subscribe('c', {});
    noteServerVendor(WS, 'centrifugo'); // the new negotiation still says polling
    await settle();
    expect(live).toHaveLength(0);
    vendor = 'centrifugo';
    noteServerVendor(WS, 'centrifugo');
    await settle();
    expect(live.map((s) => s.channel)).toEqual(['c']);
  });

  it('reads the lists and the open thread on a timer, in a visible tab only, until pushes come', async () => {
    const qc = new QueryClient();
    const read = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined);
    const reads = (key: string) => read.mock.calls.filter(([f]) => (f as { queryKey: unknown[] }).queryKey[0] === key).length;
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { unmount } = renderHook(() => {
      useInboxListRealtime(WS, 'me');
      useInboxRealtime({ workspaceId: WS, conversationId: 'conv-1' });
    }, { wrapper });
    await settle();
    expect([reads('conversations'), reads('messages')]).toEqual([0, 0]);

    await act(async () => { await vi.advanceTimersByTimeAsync(LIST_POLL_MS + 100); });
    expect([reads('conversations'), reads('inbox-unread')]).toEqual([1, 1]);
    expect(reads('messages')).toBe(LIST_POLL_MS / THREAD_POLL_MS);

    visible = 'hidden';
    read.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * LIST_POLL_MS); });
    expect(read).not.toHaveBeenCalled();

    // Live again: read once in full, then nothing on a timer.
    visible = 'visible';
    vendor = 'centrifugo';
    noteServerVendor(WS, 'centrifugo');
    await settle();
    expect(live.map((s) => s.channel).sort()).toEqual([`ws:${WS}:conv:conv-1`, `ws:${WS}:inbox`, `ws:${WS}:inbox`]);
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * LIST_POLL_MS); });
    expect([reads('conversations'), reads('messages')]).toEqual([1, 1]);

    // A socket that stays down is no transport either.
    read.mockClear();
    act(() => { live.forEach((s) => s.handlers.onStatus?.('closed')); });
    await act(async () => { await vi.advanceTimersByTimeAsync(LIST_POLL_MS + 100); });
    expect([reads('conversations'), reads('messages')]).toEqual([1, LIST_POLL_MS / THREAD_POLL_MS]);
    unmount();
    read.mockClear();
    await act(async () => { await vi.advanceTimersByTimeAsync(3 * LIST_POLL_MS); });
    expect(read).not.toHaveBeenCalled();
  });
});

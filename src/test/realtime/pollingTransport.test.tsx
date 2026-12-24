/**
 * The panel follows the transport the server names, without a reload: what a
 * tab subscribed to while the platform was on polling (a lock, a failover, a
 * saved change) moves to a live transport once there is one, and off one that
 * was given up. While no pushes come, a visible tab reads the Inbox on a timer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

vi.mock('@/lib/supabase', () => ({ supabase: { rpc: async () => ({ data: null, error: null }) } }));

type Handlers = { onStatus?: (s: string, i?: { reason?: string }) => void; onEvent?: (p: unknown) => void };
/** The live adapters, as far as their subscriptions go. */
const joined: Array<{ vendor: string; channel: string; handlers: Handlers; ended: boolean }> = [];
const held = () => joined.filter((s) => !s.ended).map((s) => `${s.vendor} ${s.channel}`).sort();
function adapter(vendor: string) {
  return class {
    readonly vendor = vendor;
    async subscribe(channel: string, handlers: Handlers) {
      const sub = { vendor, channel, handlers, ended: false };
      joined.push(sub);
      handlers.onStatus?.('connecting');
      handlers.onStatus?.('open');
      return { unsubscribe: () => { sub.ended = true; } };
    }
  };
}
vi.mock('@/realtime/providers/centrifugo', () => ({ CentrifugoClientProvider: adapter('centrifugo') }));
vi.mock('@/realtime/providers/supabase', () => ({ SupabaseRealtimeClientProvider: adapter('supabase') }));

const { resolveClientRealtimeProvider, invalidateClientRealtimeCache, noteServerVendor, __resetClientRealtimeCache } =
  await import('@/realtime/resolveClientRealtimeProvider');
const { keepSubscribed } = await import('@/realtime/keepSubscribed');
const { useInboxListRealtime } = await import('@/hooks/useInboxListRealtime');
const { useInboxRealtime } = await import('@/hooks/useInboxRealtime');

const WS = 'ws-1';
type Vendor = Parameters<typeof noteServerVendor>[1];
const POLLING = 'polling_builtin' as Vendor;
let vendor: Vendor;
/** A transport the workspace chose for itself. */
let override: string | null;
let visible: DocumentVisibilityState = 'visible';
const settle = () => act(async () => { for (let i = 0; i < 20; i += 1) await Promise.resolve(); });
/** The server is on `next`, and the panel's next policy answer says so. */
const serverMovesTo = async (next: Vendor) => { vendor = next; noteServerVendor(WS, next); await settle(); };
const negotiations = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/operator-connect')).length;

beforeEach(() => {
  __resetClientRealtimeCache();
  joined.length = 0;
  vendor = POLLING;
  override = null;
  visible = 'visible';
  vi.useFakeTimers();
  vi.spyOn(document, 'visibilityState', 'get').mockImplementation(() => visible);
  vi.stubGlobal('fetch', vi.fn(async (url: string) => ({
    ok: true,
    json: async () => (String(url).includes('/operator-connect')
      ? { vendor, ...(vendor === 'centrifugo' ? { ws_url: 'wss://rt.test/ws', token: 't', expires_at: Date.now() + 30 * 60_000 } : {}) }
      : { overrides: override ? [{ provider_type: 'realtime', provider_name: override }] : [] }),
  })));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('the transport the server names', () => {
  it('is followed by what the tab subscribed to, both ways, and only when it is another one', async () => {
    const status: string[] = [];
    const stop = keepSubscribed(WS, 'kept', { onStatus: (s) => { status.push(s); } });
    const left = keepSubscribed(WS, 'left', {});
    await settle();
    left();
    expect(held()).toEqual([]);

    // Still on polling: nothing moves, and nobody asks again.
    const asked = negotiations();
    await serverMovesTo(POLLING);
    expect([held(), negotiations()]).toEqual([[], asked]);

    await serverMovesTo('centrifugo');
    expect(held()).toEqual(['centrifugo kept']);
    // Heard as a lost connection that came back, so what was missed is read.
    expect(status).toEqual(['open', 'closed', 'connecting', 'open']);
    expect((await resolveClientRealtimeProvider(WS)).vendor).toBe('centrifugo');

    // Once moved, the server's next answers change nothing.
    const settled = negotiations();
    await serverMovesTo('centrifugo');
    expect([joined.length, negotiations()]).toEqual([1, settled]);

    // A saved change away from Centrifugo, which moves no epoch, is followed too.
    await serverMovesTo('supabase');
    expect(held()).toEqual(['supabase kept']);
    await serverMovesTo(POLLING);
    expect(held()).toEqual([]);
    stop();
  });

  it('is asked for again when it was gone before the tab had joined it', async () => {
    const stop = keepSubscribed(WS, 'c', {});
    await settle();
    noteServerVendor(WS, 'centrifugo'); // the new negotiation still says polling
    await settle();
    expect(held()).toEqual([]);
    await serverMovesTo('centrifugo');
    expect(held()).toEqual(['centrifugo c']);
    stop();
  });

  it('moves nothing in a workspace with a transport of its own', async () => {
    vendor = 'centrifugo';
    await resolveClientRealtimeProvider(WS);
    override = 'supabase';
    invalidateClientRealtimeCache(WS);
    const stop = keepSubscribed(WS, 'c', {});
    await settle();
    expect(held()).toEqual(['supabase c']);
    await serverMovesTo(POLLING);
    await serverMovesTo('centrifugo');
    expect(joined).toHaveLength(1);
    stop();
  });
});

describe('the panel without a live transport', () => {
  it('reads the lists and the open thread on a timer, in a visible tab only, until pushes come', async () => {
    const qc = new QueryClient();
    const read = vi.spyOn(qc, 'invalidateQueries').mockResolvedValue(undefined);
    const reads = (key: string) => read.mock.calls.filter(([f]) => (f as { queryKey: unknown[] }).queryKey[0] === key).length;
    const minute = () => act(async () => { await vi.advanceTimersByTimeAsync(60_000 + 600); });
    const wrapper = ({ children }: { children: ReactNode }) => <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
    const { unmount } = renderHook(() => {
      useInboxListRealtime(WS, 'me');
      useInboxRealtime({ workspaceId: WS, conversationId: 'conv-1' });
    }, { wrapper });
    await settle();
    expect([reads('conversations'), reads('messages')]).toEqual([0, 0]);

    // The lists every 30 seconds, the open thread every 15.
    await minute();
    expect([reads('conversations'), reads('inbox-unread'), reads('messages')]).toEqual([2, 2, 4]);

    visible = 'hidden';
    read.mockClear();
    await minute();
    expect(read).not.toHaveBeenCalled();

    // Live again: read once in full, then nothing on a timer.
    visible = 'visible';
    await serverMovesTo('centrifugo');
    expect(held()).toEqual([`centrifugo ws:${WS}:conv:conv-1`, `centrifugo ws:${WS}:inbox`, `centrifugo ws:${WS}:inbox`]);
    await minute();
    expect([reads('conversations'), reads('messages')]).toEqual([1, 1]);

    // A socket that stays down is no transport either.
    read.mockClear();
    act(() => { joined.forEach((s) => s.handlers.onStatus?.('closed')); });
    await minute();
    expect([reads('conversations'), reads('messages')]).toEqual([2, 4]);
    unmount();
    read.mockClear();
    await minute();
    expect(read).not.toHaveBeenCalled();
  });
});

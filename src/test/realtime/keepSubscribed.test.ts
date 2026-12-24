/**
 * A subscription outlives the moment it was asked for: a negotiation that
 * failed once is asked for again and never remembered, a change of transport
 * moves what is already subscribed, a refusal is not asked again, and what has
 * no interval of its own is read on a timer only while no push channel is open.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RealtimeHandlers } from '@/realtime/types';

const WS = '11111111-1111-4111-8111-111111111111';
const CHANNEL = `ws:${WS}:inbox`;

interface Joined { vendor: string; channel: string; handlers: RealtimeHandlers; left: boolean }
let joined: Joined[];
/** What an adapter reports while subscribe() is on its way. */
let onJoin: (handlers: RealtimeHandlers) => void;

function adapter(vendor: string) {
  return class {
    readonly vendor = vendor;
    async subscribe(channel: string, handlers: RealtimeHandlers) {
      const entry: Joined = { vendor, channel, handlers, left: false };
      joined.push(entry);
      onJoin(handlers);
      return { unsubscribe: () => { entry.left = true; } };
    }
  };
}
vi.mock('@/realtime/providers/centrifugo', () => ({ CentrifugoClientProvider: adapter('centrifugo') }));
vi.mock('@/realtime/providers/supabase', () => ({ SupabaseRealtimeClientProvider: adapter('supabase') }));

const { resolveClientRealtimeProvider, renegotiateClientRealtime, __resetClientRealtimeCache } =
  await import('@/realtime/resolveClientRealtimeProvider');
const { keepSubscribed } = await import('@/realtime/keepSubscribed');

let connect: { status: number; vendor: string; ttl: number };
let negotiations: number;
const stops: Array<() => void> = [];
const held = () => joined.filter((j) => !j.left);

beforeEach(() => {
  vi.useFakeTimers();
  __resetClientRealtimeCache();
  joined = [];
  onJoin = (h) => h.onStatus?.('open');
  connect = { status: 200, vendor: 'centrifugo', ttl: 30 * 60_000 };
  negotiations = 0;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    if (!String(url).includes('operator-connect')) return { ok: true, status: 200, json: async () => ({}) };
    negotiations += 1;
    return {
      ok: connect.status < 300,
      status: connect.status,
      json: async () => (connect.vendor === 'centrifugo'
        ? { vendor: 'centrifugo', ws_url: 'wss://t.invalid/c', token: `t${negotiations}`, expires_at: Date.now() + connect.ttl }
        : { vendor: connect.vendor }),
    };
  }));
});

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('resolveClientRealtimeProvider', () => {
  it('asks again after a negotiation that failed, and keeps the answer it then gets', async () => {
    connect.status = 503;
    expect(await resolveClientRealtimeProvider(WS)).toMatchObject({ vendor: 'polling', unsettled: 'unreachable' });
    connect.status = 200;
    expect((await resolveClientRealtimeProvider(WS)).vendor).toBe('centrifugo');
    await resolveClientRealtimeProvider(WS);
    expect(negotiations).toBe(2);
  });

  it('keeps "polling" when that is the server\'s answer', async () => {
    connect.vendor = 'polling_builtin';
    const first = await resolveClientRealtimeProvider(WS);
    expect(first).toMatchObject({ vendor: 'polling' });
    expect(first.unsettled).toBeUndefined();
    await resolveClientRealtimeProvider(WS);
    expect(negotiations).toBe(1);
  });

  it('does not hand out an answer whose connection token has run out', async () => {
    await resolveClientRealtimeProvider(WS);
    await vi.advanceTimersByTimeAsync(27 * 60_000);
    await resolveClientRealtimeProvider(WS);
    expect(negotiations).toBe(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    await resolveClientRealtimeProvider(WS);
    expect(negotiations).toBe(2);
  });
});

describe('keepSubscribed', () => {
  function keep(opts?: Parameters<typeof keepSubscribed>[3]) {
    const said: string[] = [];
    const stop = keepSubscribed(WS, CHANNEL, { onStatus: (s) => said.push(s) }, opts);
    stops.push(stop);
    return { said, stop };
  }

  it('subscribes once the backend answers, having said it was down', async () => {
    connect.status = 503;
    const { said } = keep();
    await vi.advanceTimersByTimeAsync(0);
    expect(said).toEqual(['error']);
    connect.status = 200;
    await vi.advanceTimersByTimeAsync(2_000);
    expect(held()).toHaveLength(1);
    expect(said).toEqual(['error', 'open']);
  });

  it('asks at most once a minute while the backend stays away', async () => {
    connect.status = 503;
    keep();
    await vi.advanceTimersByTimeAsync(62_000);
    const early = negotiations;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(negotiations - early).toBeLessThanOrEqual(60);
    expect(negotiations - early).toBeGreaterThan(50);
  });

  it('does not ask again after a refusal', async () => {
    connect.status = 403;
    const { said } = keep();
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(negotiations).toBe(1);
    expect(said).toEqual(['error']);
  });

  it('moves to the transport the server names, and says what may have been missed', async () => {
    connect.vendor = 'polling_builtin';
    const { said } = keep();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(joined).toHaveLength(0);
    connect.vendor = 'centrifugo';
    renegotiateClientRealtime(WS);
    await vi.advanceTimersByTimeAsync(0);
    expect(held().map((j) => j.vendor)).toEqual(['centrifugo']);
    expect(said).toEqual(['open', 'closed', 'open']);

    connect.vendor = 'polling_builtin';
    renegotiateClientRealtime(WS);
    await vi.advanceTimersByTimeAsync(0);
    expect(held()).toHaveLength(0);
  });

  it('holds one subscription, without a gap, when the transport stays the same', async () => {
    const got: unknown[] = [];
    stops.push(keepSubscribed(WS, CHANNEL, { onTyping: (p) => got.push(p) }));
    await vi.advanceTimersByTimeAsync(0);
    renegotiateClientRealtime(WS);
    await vi.advanceTimersByTimeAsync(0);
    expect(joined).toHaveLength(2);
    expect(joined.map((j) => j.left)).toEqual([true, false]);
    for (const j of joined) j.handlers.onTyping?.({});
    expect(got).toHaveLength(1);
  });

  it('leaves the retries of a channel to Centrifugo', async () => {
    onJoin = (h) => h.onStatus?.('error');
    keep();
    await vi.advanceTimersByTimeAsync(0);
    joined[0].handlers.onStatus?.('closed');
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(joined).toHaveLength(1);
    expect(joined[0].left).toBe(false);
  });

  it('subscribes again on Supabase after the channel was lost, also on its way', async () => {
    connect.vendor = 'supabase';
    onJoin = (h) => h.onStatus?.('error', { reason: 'topic_unavailable' });
    keep();
    await vi.advanceTimersByTimeAsync(0);
    expect(held()).toHaveLength(0);
    onJoin = (h) => h.onStatus?.('open');
    await vi.advanceTimersByTimeAsync(2_000);
    expect(held()).toHaveLength(1);
    held()[0].handlers.onStatus?.('closed');
    expect(held()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(held()).toHaveLength(1);
  });

  it('does not subscribe again on Supabase after a refusal', async () => {
    connect.vendor = 'supabase';
    onJoin = (h) => h.onStatus?.('error', { reason: 'refused' });
    keep();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(joined).toHaveLength(1);
  });

  it('listens only on the transports asked for', async () => {
    connect.vendor = 'supabase';
    keep({ vendors: ['centrifugo'] });
    await vi.advanceTimersByTimeAsync(0);
    expect(joined).toHaveLength(0);
  });

  it('stopped before the answer came, holds nothing and asks nothing more', async () => {
    connect.status = 503;
    const { stop } = keep();
    stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(negotiations).toBe(1);

    connect.status = 200;
    const second = keep();
    await vi.advanceTimersByTimeAsync(0);
    second.stop();
    expect(held()).toHaveLength(0);
    expect(second.said).toEqual(['open']);
  });

  it('reads on the interval only while no push channel is open', async () => {
    const read = vi.fn();
    connect.vendor = 'polling_builtin';
    const { stop } = keep({ whileNotLive: { everyMs: 30_000, read } });
    await vi.advanceTimersByTimeAsync(90_000);
    expect(read).toHaveBeenCalledTimes(3);
    connect.vendor = 'centrifugo';
    renegotiateClientRealtime(WS);
    await vi.advanceTimersByTimeAsync(90_000);
    expect(read).toHaveBeenCalledTimes(3);
    held()[0].handlers.onStatus?.('closed');
    await vi.advanceTimersByTimeAsync(30_000);
    expect(read).toHaveBeenCalledTimes(4);
    stop();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(read).toHaveBeenCalledTimes(4);
  });
});

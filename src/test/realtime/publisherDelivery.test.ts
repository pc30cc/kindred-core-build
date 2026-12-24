/**
 * How the server's publishers deliver: Centrifugo through another node when
 * the first is down, Supabase one publish at a time on each topic.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CentrifugoPublisher } from '../../../server/services/realtime/publishers/centrifugo.js';
import { SupabaseRealtimePublisher } from '../../../server/services/realtime/publishers/supabase.js';

const envelope = (n: number) => ({ type: 'message', payload: { n } }) as never;
const node = (result: { ok: boolean; error?: string; nodeDown?: boolean }) => ({ publish: vi.fn(async () => result) });

describe('CentrifugoPublisher', () => {
  it('goes on to the next node when one does not answer, and only then', async () => {
    const dead = node({ ok: false, error: 'refused', nodeDown: true });
    const live = node({ ok: true });
    expect(await new CentrifugoPublisher(async () => [dead, live]).publish('c', envelope(1))).toEqual({ ok: true });
    expect(live.publish).toHaveBeenCalledTimes(1);

    const refusing = node({ ok: false, error: 'unknown channel' });
    expect(await new CentrifugoPublisher(async () => [refusing, live]).publish('c', envelope(1)))
      .toEqual({ ok: false, reason: 'unknown channel' });
    expect(live.publish).toHaveBeenCalledTimes(1);
  });

  it('asks two nodes at most', async () => {
    const nodes = [1, 2, 3].map(() => node({ ok: false, error: 'HTTP 503', nodeDown: true }));
    expect(await new CentrifugoPublisher(async () => nodes).publish('c', envelope(1))).toEqual({ ok: false, reason: 'HTTP 503' });
    expect(nodes.map((n) => n.publish.mock.calls.length)).toEqual([1, 1, 0]);
  });
});

describe('SupabaseRealtimePublisher', () => {
  beforeAll(() => { process.env.REALTIME_CHANNEL_SECRET = 'realtime-channel-secret-for-tests-0123456789'; });

  it('publishes to one topic in turn: no publish loses its channel to another, and the order holds', async () => {
    // The client as supabase-js is: one channel object per topic, until removed.
    const open = new Map<string, { topic: string; removed: boolean }>();
    const sent: number[] = [];
    const sb = {
      channel: (topic: string) => {
        const existing = open.get(topic);
        const ch = existing ?? { topic, removed: false };
        open.set(topic, ch);
        return Object.assign(ch, {
          subscribe: (cb: (s: string) => void) => { setTimeout(() => cb(ch.removed ? 'CLOSED' : 'SUBSCRIBED'), 5); },
          send: async (m: { payload: { n: number } }) => {
            await new Promise((r) => setTimeout(r, m.payload.n === 1 ? 20 : 1));
            if (ch.removed) return 'error';
            sent.push(m.payload.n);
            return 'ok';
          },
        });
      },
      removeChannel: async (ch: { topic: string; removed: boolean }) => { ch.removed = true; open.delete(ch.topic); },
    };
    const results = await Promise.all([1, 2, 3].map((n) =>
      new SupabaseRealtimePublisher(sb as never).publish('ws:w1:inbox', envelope(n))));
    expect(results).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
    expect(sent).toEqual([1, 2, 3]);
  });
});

/**
 * The sweep of offers nobody took moves an entry only while it is the offer
 * the sweep read: one an operator accepted, the visitor cancelled, or that
 * was offered again while the sweep worked through its list stays as it is,
 * and nobody is told otherwise.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  /** Runs once, after the sweep has read its list and before it writes. */
  afterRead: null as null | (() => void),
  events: [] as Array<Record<string, unknown>>,
}));
const client = {
  ...fakeClient,
  from: (table: string) => {
    const q = fakeClient.from(table);
    if (table !== 'call_queue_entries') return q;
    const limit = q.limit.bind(q);
    // The list is a copy, as rows from the database are.
    q.limit = (n: number) => {
      const read = limit(n);
      const then = read.then.bind(read);
      read.then = ((ok, fail) => then((r) => {
        const copy = { ...r, data: r.data.map((row) => ({ ...row })) };
        h.afterRead?.();
        h.afterRead = null;
        return copy;
      }).then(ok, fail)) as typeof read.then;
      return read;
    };
    return q;
  },
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/push/callRing.js', () => ({ cancelRing: async () => {} }));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordConversationEvent: async () => {} }));
vi.mock('../../../server/services/realtime/resolvePublisher.js', () => ({
  resolvePublisher: async () => ({
    publish: async (_channel: string, envelope: { payload: Record<string, unknown> }) => { h.events.push(envelope.payload); },
  }),
}));

const { reapStaleOffers } = await import('../../../server/services/calls/queue.js');

const WS = '22222222-2222-4222-8222-222222222222';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const entry = (id: string) => db.call_queue_entries.find((e) => e.id === id)!;
/** An entry offered to Ann whose time is up. [misses]: offers missed before. */
function offered(id: string, misses: number, extra: Row = {}): void {
  db.call_queue_entries.push({
    id, workspace_id: WS, channel: 'audio', state: 'offered', call_session_id: null, conversation_id: null,
    offered_to_user_id: ANN, offered_at: ago(30_000), last_offer_expires_at: ago(5_000), missed_offer_count: misses,
    accepted_at: null, ended_at: null, created_at: ago(40_000), ...extra,
  });
}

beforeEach(() => {
  h.afterRead = null;
  h.events.length = 0;
  db.call_queue_entries = [];
  db.call_sessions = [];
  db.app_runtime_config = [{ key: 'call_control_plane', value: { enabled: true, queue_max_wait_seconds: 300 } }];
});

describe('the sweep of offers nobody took', () => {
  it('an offer nobody took goes back to the line, and its third miss ends it', async () => {
    offered('again', 0);
    offered('third', 2);
    expect(await reapStaleOffers({} as never)).toEqual({ requeued: 1, missed: 1 });
    expect(entry('again')).toMatchObject({ state: 'queued', offered_to_user_id: null, missed_offer_count: 1 });
    expect(entry('third')).toMatchObject({ state: 'missed', ended_reason: 'no_answer', missed_offer_count: 3 });
    expect(h.events).toEqual([
      expect.objectContaining({ type: 'requeued', entry_id: 'again' }), expect.objectContaining({ type: 'missed', entry_id: 'third' }),
    ]);
  });

  for (const [misses, what] of [[0, 'about to go back to the line'], [2, 'about to be missed']] as const) {
    it(`${what}, accepted or cancelled meanwhile: it stays accepted or cancelled`, async () => {
      offered('accepted', misses);
      offered('cancelled', misses);
      h.afterRead = () => {
        Object.assign(entry('accepted'), { state: 'accepted', accepted_at: ago(0) });
        Object.assign(entry('cancelled'), { state: 'cancelled', ended_at: ago(0), ended_reason: 'visitor_cancelled' });
      };
      expect(await reapStaleOffers({} as never)).toEqual({ requeued: 0, missed: 0 });
      expect(entry('accepted')).toMatchObject({ state: 'accepted', offered_to_user_id: ANN, missed_offer_count: misses, ended_at: null });
      expect(entry('cancelled')).toMatchObject({ state: 'cancelled', ended_reason: 'visitor_cancelled', missed_offer_count: misses });
      expect(h.events).toEqual([]);
    });

    it(`${what}, offered to a colleague meanwhile (another server's sweep): that offer runs its own time`, async () => {
      offered('re-offered', misses);
      const until = new Date(Date.now() + 25_000).toISOString();
      h.afterRead = () => {
        Object.assign(entry('re-offered'), { offered_to_user_id: BOB, last_offer_expires_at: until, missed_offer_count: misses + 1 });
      };
      expect(await reapStaleOffers({} as never)).toEqual({ requeued: 0, missed: 0 });
      expect(entry('re-offered')).toMatchObject({
        state: 'offered', offered_to_user_id: BOB, last_offer_expires_at: until, missed_offer_count: misses + 1,
      });
      expect(h.events).toEqual([]);
    });
  }
});

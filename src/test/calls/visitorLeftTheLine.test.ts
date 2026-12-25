/**
 * A visitor who closes the page while their call waits leaves the line: the
 * server notes when the page last asked for the call's status, and a waiting
 * call nobody has asked about for 150 seconds is missed. Never one without a
 * note, one a page still asks about, one an operator is answering or one that
 * was answered.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient, log, resetLog } from '../callWidget/fakeDb';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({ events: [] as string[], rings: [] as string[] }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({
  publishQueueEvent: async (_c: unknown, _ws: string, event: string) => { h.events.push(event); },
}));
vi.mock('../../../server/services/push/callRing.js', () => ({
  cancelRing: async (_c: unknown, input: { callSessionId: string }) => { h.rings.push(input.callSessionId); },
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordConversationEvent: async () => {} }));

const { missLeftCalls, noteVisitorSeen } = await import('../../../server/services/calls/queue.js');

const WS = '22222222-2222-4222-8222-222222222222';
const ANN = '00000000-0000-4000-8000-00000000000a';
const ago = (s: number) => new Date(Date.now() - s * 1000).toISOString();
const callOf = (id: string) => db.call_sessions.find((c) => c.id === id)!;
const entryOf = (id: string) => db.call_queue_entries.find((e) => e.call_session_id === id)!;

function waiting(id: string, seen: string | null, entry: Row = {}, call: Row = {}): void {
  db.call_sessions.push({
    id, workspace_id: WS, state: 'pending', connected_at: null, assigned_agent_id: null, entry_source: 'call_widget', created_at: ago(300), ...call,
  });
  db.call_queue_entries.push({
    id: `entry-${id}`, workspace_id: WS, call_session_id: id, entry_source: 'call_widget', channel: 'audio', state: 'queued', conversation_id: null,
    accepted_at: null, assigned_agent_id: null, last_routing_at: ago(200), visitor_seen_at: seen, ...entry,
  });
}

beforeEach(() => {
  db.call_sessions = [];
  db.call_queue_entries = [];
  db.call_events = [];
  h.events.length = 0;
  h.rings.length = 0;
  resetLog();
});

describe('a visitor who left the line', () => {
  it('their waiting call is missed, on every desk and phone', async () => {
    waiting('left', ago(160));
    expect(await missLeftCalls({} as never)).toBe(1);
    expect(callOf('left')).toMatchObject({ state: 'missed', ended_by: 'system', end_reason: 'system_ended' });
    expect(entryOf('left')).toMatchObject({ state: 'missed', ended_reason: 'visitor_left' });
    expect(h.events).toEqual(['call_missed', 'queue_changed']);
    expect(h.rings).toEqual(['left']);
  });

  it('a page still asking (in the background: once a minute), and a call without a note, wait on', async () => {
    waiting('asking', ago(100));
    waiting('no-note', null);
    expect(await missLeftCalls({} as never)).toBe(0);
    expect([callOf('asking').state, callOf('no-note').state]).toEqual(['pending', 'pending']);
  });

  it('a call being answered, or answered already, is left alone', async () => {
    // Claimed by an operator: the call is theirs, its entry not yet.
    waiting('claimed', ago(160), {}, { assigned_agent_id: ANN });
    // It rang for them, and their time to answer has just started again.
    waiting('theirs', ago(160), { assigned_agent_id: ANN, last_routing_at: ago(2) }, { assigned_agent_id: ANN });
    waiting('active', ago(160), {}, { state: 'active' });
    waiting('handed-over', ago(160), { accepted_at: ago(100) }, { state: 'active', connected_at: ago(90) });
    expect(await missLeftCalls({} as never)).toBe(0);
    expect(db.call_sessions.map((c) => c.state)).toEqual(['pending', 'pending', 'active', 'active']);
    expect(db.call_queue_entries.map((e) => e.state)).toEqual(['queued', 'queued', 'queued', 'queued']);
  });

  it('is noted at most every 30 seconds', async () => {
    waiting('here', ago(20));
    const entry = entryOf('here') as { id: string; visitor_seen_at: string | null };
    await noteVisitorSeen({} as never, { ...entry });
    expect(log).toEqual([]);
    for (const before of [ago(31), null]) {
      entry.visitor_seen_at = before;
      await noteVisitorSeen({} as never, { ...entry });
      expect(Date.now() - Date.parse(String(entry.visitor_seen_at))).toBeLessThan(5_000);
    }
  });
});

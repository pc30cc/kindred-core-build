// @vitest-environment node
/**
 * The calls with visitors of a member who lost their place (suspended,
 * removed, blocked or deleted), services/calls/memberCalls.ts:
 *
 *   - they leave every running one they are in, answered, started or handed
 *     over, also when the webhook has not recorded their join;
 *   - the visitor is not left alone: a call-centre call is the team's again
 *     (in the line, the phones ring), a chat call nobody else is in ends, and
 *     a call they offered in a chat is withdrawn;
 *   - whoever comes back into the room with a token from before is taken out
 *     again by the webhook; a doubt takes nobody out.
 *
 * The database is ../callWidget/fakeDb.ts (filters applied for real); LiveKit
 * and the phones are recorded.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient, type FakeQuery } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;

const h = vi.hoisted(() => ({
  out: [] as string[],
  closed: [] as string[],
  rung: [] as Array<{ callSessionId: string; agentId: string | null; exceptUserIds?: readonly string[] }>,
  inCall: [] as string[],
  /** Tables whose reads fail. */
  down: new Set<string>(),
  /** Runs once, when a member is taken out of a room. */
  onRevoke: null as (() => void) | null,
  /** Runs once, after a call-centre call was read and before it is written. */
  onCallRead: null as (() => void) | null,
}));

/** Reads as the real client gives them: copies, not the rows the next write changes. */
function reading(table: string): FakeQuery {
  const q = fakeClient.from(table);
  const { then, maybeSingle } = q;
  const failed = { data: null, error: { message: 'connection lost' } };
  const one = async () => {
    if (h.down.has(table)) return failed;
    const r = await maybeSingle();
    const read = { ...r, data: r.data && { ...r.data } };
    if (table === 'call_sessions') {
      const hook = h.onCallRead;
      h.onCallRead = null;
      hook?.();
    }
    return read;
  };
  return Object.assign(q, {
    maybeSingle: one,
    single: one,
    then: ((ok, fail) => (h.down.has(table)
      ? Promise.resolve(failed as never).then(ok, fail)
      : then((r) => ({ ...r, data: r.data.map((row) => ({ ...row })) })).then(ok, fail))) as FakeQuery['then'],
  });
}
const client = {
  from: reading,
  rpc: async (fn: string, args: Row = {}) => {
    if (fn === 'get_workspace_role') {
      const m = db.workspace_members.find((r) => r.workspace_id === args._workspace_id && r.user_id === args._user_id);
      return { data: m ? m.role : null, error: null };
    }
    if (fn === 'has_role') {
      if (h.down.has('has_role')) return { data: null, error: { message: 'connection lost' } };
      return { data: db.user_roles.some((r) => r.user_id === args._user_id && r.role === args._role), error: null };
    }
    return fakeClient.rpc(fn);
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/realtime/publish.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => {},
  publishOperatorEvent: async () => {},
}));
vi.mock('../../../server/services/push/callRing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/push/callRing.js')>()),
  ringOperators: async (_c: unknown, i: { callSessionId: string; agentId: string | null; exceptUserIds?: readonly string[] }) => {
    h.rung.push({ callSessionId: i.callSessionId, agentId: i.agentId, exceptUserIds: i.exceptUserIds });
  },
}));
vi.mock('../../../server/services/calls/availability.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/availability.js')>()),
  markInCall: async (_c: unknown, _w: string, userId: string) => { h.inCall.push(userId); },
}));
vi.mock('../../../server/services/calls/providerResolver.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/providerResolver.js')>()),
  resolveCallProvider: () => ({
    revokeParticipant: async (_c: unknown, room: string, identity: string) => {
      h.out.push(`${room} ${identity}`);
      const hook = h.onRevoke;
      h.onRevoke = null;
      hook?.();
    },
    closeRoom: async (_c: unknown, room: string) => { h.closed.push(room); },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'agent' }),
}));

const WS = '22222222-2222-4222-8222-222222222222';
const OTHER_WS = '33333333-3333-4333-8333-333333333333';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const CAN = '00000000-0000-4000-8000-00000000000c';
const PLATFORM_ADMIN = '00000000-0000-4000-8000-0000000000ad';
const GONE = '00000000-0000-4000-8000-0000000000ff';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;

const { takeMemberOutOfCalls } = await import('../../../server/services/calls/memberCalls.js');
const { memberParticipantIdentity } = await import('../../../server/services/calls/operatorIdentity.js');
const { applyEvent } = await import('../../../server/routes/livekitWebhook.js');
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const { blockedAccountsChanged } = await import('../../../server/services/auth/blockedAccounts.js');
const { invalidateGlobalAdminCache } = await import('../../../server/lib/globalAdminCache.js');

const annsDesk = startTestServer('/api/call-center', callCenterRouter, CONFIG, { authUserId: ANN });
afterAll(() => annsDesk.close());

let seq = 0;
const callRow = (id: string) => db.call_sessions.find((r) => r.id === id)!;
const entryOf = (id: string) => db.call_queue_entries.find((r) => r.call_session_id === id)!;
function running(extra: Row): string {
  const id = `c0ffee00-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  db.call_sessions.push({
    id, workspace_id: WS, entry_source: 'chat', state: 'active', call_type: 'audio', provider: 'livekit', provider_room_id: `room-${id}`,
    context_id: null, initiated_by: null, initiated_by_type: 'operator', assigned_agent_id: null, transfer_from_agent_id: null,
    started_at: '2026-12-01T10:00:00.000Z', connected_at: '2026-12-01T10:00:00.000Z', created_at: '2026-12-01T10:00:00.000Z', ...extra,
  });
  return id;
}
/** A call from a chat [starter] started. */
const chatCall = (starter: string, extra: Row = {}) => running({ initiated_by: starter, context_id: 'conversation-1', ...extra });
/** A call-centre call, answered by [agent] unless its entry says otherwise. */
function widgetCall(agent: string | null, extra: Row = {}, entry: Row = {}): string {
  const id = running({ entry_source: 'call_widget', initiated_by_type: 'visitor', assigned_agent_id: agent, ...extra });
  db.call_queue_entries.push({
    id: `qe-${id}`, workspace_id: WS, entry_source: 'call_widget', channel: 'audio', state: 'accepted', call_session_id: id,
    assigned_agent_id: agent, offered_to_user_id: agent, accepted_at: '2026-12-01T10:00:00.000Z', ...entry,
    get call_session() { return callRow(id); },
  });
  return id;
}
const identityOf = (call: string, user: string, type: 'operator' | 'admin' | 'internal' = 'operator') =>
  memberParticipantIdentity(CONFIG, call, type, user);
const isIn = (call: string, user: string, left: string | null = null) => db.call_participants.push({
  id: `p-${++seq}`, call_session_id: call, participant_type: 'operator', participant_id: user,
  provider_participant_id: identityOf(call, user), joined_at: '2026-12-01T10:00:00.000Z', left_at: left,
});
const leftRooms = () => [...new Set(h.out.map((o) => o.split(' ')[0]))].sort();
const roomsOf = (...calls: string[]) => calls.map((id) => `room-${id}`).sort();
const settle = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  Object.assign(h, { out: [], closed: [], rung: [], inCall: [], onRevoke: null, onCallRead: null });
  h.down.clear();
  db.workspace_members = [ANN, BOB, CAN].map((user_id) => ({ workspace_id: WS, user_id, role: 'agent', suspended_at: null }));
  db.user_roles = [{ user_id: PLATFORM_ADMIN, role: 'admin' }];
  db.user_credentials = [];
  db.call_center_agent_presence = [ANN, BOB, CAN].map((user_id) => ({ workspace_id: WS, user_id, status: 'available', active_call_count: 1 }));
  for (const t of ['call_sessions', 'call_queue_entries', 'call_participants', 'call_events', 'call_invitations', 'conversation_messages']) db[t] = [];
  blockedAccountsChanged();
  invalidateGlobalAdminCache();
});

describe('a call from a chat', () => {
  it('they started: they leave it and it ends, also when their join was never recorded', async () => {
    const recorded = chatCall(BOB);
    isIn(recorded, BOB);
    const notRecorded = chatCall(BOB, { state: 'connecting', connected_at: null });
    const elsewhere = chatCall(BOB, { workspace_id: OTHER_WS });
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(recorded, notRecorded));
    for (const id of [recorded, notRecorded]) {
      expect(callRow(id), id).toMatchObject({ state: 'ended', ended_by: 'system', ended_by_user_id: null, end_reason: 'system_ended' });
      expect(h.closed).toContain(`room-${id}`);
    }
    expect(callRow(elsewhere).state).toBe('active');
    // The account itself is gone: in every workspace.
    await takeMemberOutOfCalls(CONFIG, BOB, null);
    expect(callRow(elsewhere).state).toBe('ended');
  });

  it('goes on while a colleague is in it, or started it and is not recorded yet', async () => {
    const together = chatCall(BOB);
    isIn(together, BOB);
    isIn(together, ANN);
    const anns = chatCall(ANN);
    isIn(anns, BOB);
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(together, anns));
    expect([together, anns].map((id) => callRow(id).state)).toEqual(['active', 'active']);
    expect(h.closed).toEqual([]);
  });

  it('a colleague\'s call they had left already is not theirs to end; one whose colleague left is', async () => {
    const anns = chatCall(ANN);
    isIn(anns, ANN, '2026-12-01T10:05:00.000Z');
    isIn(anns, BOB, '2026-12-01T10:04:00.000Z');
    const alone = chatCall(ANN);
    isIn(alone, ANN, '2026-12-01T10:05:00.000Z');
    isIn(alone, BOB);
    // The recorder is in the room under no member's identity.
    db.call_participants.push({ id: 'rec', call_session_id: alone, participant_type: 'internal', participant_id: null, provider_participant_id: 'EG_1', left_at: null });
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect([anns, alone].map((id) => callRow(id).state)).toEqual(['active', 'ended']);
  });

  it('who else is in it cannot be read: it is left as it is', async () => {
    const id = chatCall(BOB);
    h.onRevoke = () => { h.down.add('call_participants'); };
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(id));
    expect(callRow(id).state).toBe('active');
  });

  it('they offered and nobody has joined yet: the offer is withdrawn', async () => {
    const offer = (id: string, user: string, extra: Row = {}) => db.call_invitations.push({
      id, workspace_id: WS, conversation_id: 'conversation-1', created_by_user_id: user, channel: 'audio', status: 'pending',
      expires_at: new Date(Date.now() + 60_000).toISOString(), system_message_id: null, ...extra,
    });
    offer('bobs', BOB);
    offer('bobs-joined', BOB, { status: 'joined' });
    offer('bobs-elsewhere', BOB, { workspace_id: OTHER_WS });
    offer('anns', ANN);
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(Object.fromEntries(db.call_invitations.map((i) => [i.id, i.status]))).toEqual({
      bobs: 'cancelled', 'bobs-joined': 'joined', 'bobs-elsewhere': 'pending', anns: 'pending',
    });
  });
});

describe('a call-centre call', () => {
  const desk = async () => {
    const { body } = await annsDesk.get<{ queue: Row[]; handed_over: Row[] }>(`/api/call-center/queue?workspaceId=${WS}`);
    return { queue: body.queue.map((e) => e.call_session_id), handed: body.handed_over.map((e) => e.call_session_id) };
  };

  it('they were on is the team\'s again: in the line for everyone, and the other phones ring', async () => {
    // Ann had handed it to Bob, who answered: she may take it back.
    const id = widgetCall(BOB, { transfer_from_agent_id: ANN });
    isIn(id, BOB);
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(id));
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: null, transfer_from_agent_id: null });
    // `accepted_at` tells it from a new call.
    expect(entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: null, offered_to_user_id: null, accepted_at: '2026-12-01T10:00:00.000Z' });
    expect(await desk()).toEqual({ queue: [id], handed: [] });
    expect(h.rung).toEqual([{ callSessionId: id, agentId: null, exceptUserIds: [BOB] }]);
    expect(db.call_center_agent_presence.find((p) => p.user_id === BOB)!.active_call_count).toBe(0);
    expect(db.call_events.at(-1)).toMatchObject({ call_session_id: id, event_type: 'call_routed', payload: { agent_id: null, previous_agent_id: BOB } });
    expect(h.closed).toEqual([]);
  });

  it('that rang for them, unanswered, rings for the others', async () => {
    const id = widgetCall(BOB, { state: 'pending', connected_at: null, provider: 'livekit', provider_room_id: null }, { state: 'queued', offered_to_user_id: null, accepted_at: null });
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(callRow(id)).toMatchObject({ state: 'pending', assigned_agent_id: null });
    expect(entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: null, accepted_at: null });
    expect(h.rung).toEqual([{ callSessionId: id, agentId: null, exceptUserIds: [BOB] }]);
  });

  it('they handed over and nobody has answered yet: they leave it, and whoever has it is rung again', async () => {
    const toAnn = widgetCall(ANN, { transfer_from_agent_id: BOB }, { state: 'offered', offered_to_user_id: ANN });
    const toAll = widgetCall(null, { transfer_from_agent_id: BOB }, { state: 'queued' });
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(toAnn, toAll));
    expect(callRow(toAnn)).toMatchObject({ assigned_agent_id: ANN, transfer_from_agent_id: null });
    expect(callRow(toAll)).toMatchObject({ assigned_agent_id: null, transfer_from_agent_id: null });
    expect(await desk()).toEqual({ queue: [toAll], handed: [toAnn] });
    expect([...h.rung].sort((a, b) => a.callSessionId.localeCompare(b.callSessionId))).toEqual([
      { callSessionId: toAnn, agentId: ANN, exceptUserIds: [BOB] },
      { callSessionId: toAll, agentId: null, exceptUserIds: [BOB] },
    ]);
  });

  it('handed to them and not answered: everyone\'s, but the operator still on it is not rung', async () => {
    const id = widgetCall(BOB, { transfer_from_agent_id: ANN }, { state: 'offered' });
    isIn(id, ANN);
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(callRow(id)).toMatchObject({ assigned_agent_id: null, transfer_from_agent_id: ANN });
    expect(h.rung).toEqual([{ callSessionId: id, agentId: null, exceptUserIds: [BOB, ANN] }]);
    expect(await desk()).toEqual({ queue: [], handed: [] });
  });

  it('of a colleague is untouched: listened to, handed over and answered since, or taken over at this moment', async () => {
    const listened = widgetCall(ANN);
    isIn(listened, BOB);
    const answered = widgetCall(ANN, { transfer_from_agent_id: BOB });
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect(leftRooms()).toEqual(roomsOf(listened, answered));

    const taken = widgetCall(BOB);
    h.onRevoke = () => {
      callRow(taken).assigned_agent_id = CAN;
      Object.assign(entryOf(taken), { assigned_agent_id: CAN, offered_to_user_id: CAN });
    };
    await takeMemberOutOfCalls(CONFIG, BOB, WS);
    expect([listened, answered, taken].map((id) => [callRow(id).assigned_agent_id, entryOf(id).state]))
      .toEqual([[ANN, 'accepted'], [ANN, 'accepted'], [CAN, 'accepted']]);
    expect(h.rung).toEqual([]);
  });

  it('they handed over and a colleague answers at this moment: it is that colleague\'s', async () => {
    for (const to of [null, ANN]) {
      const id = widgetCall(to, { transfer_from_agent_id: BOB }, { state: to ? 'offered' : 'queued' });
      h.onCallRead = () => {
        callRow(id).assigned_agent_id = CAN;
        Object.assign(entryOf(id), { state: 'accepted', assigned_agent_id: CAN, offered_to_user_id: CAN });
      };
      await takeMemberOutOfCalls(CONFIG, BOB, WS);
      expect(callRow(id).assigned_agent_id, String(to)).toBe(CAN);
      expect(entryOf(id)).toMatchObject({ state: 'accepted', assigned_agent_id: CAN });
    }
    expect(h.rung).toEqual([]);
  });
});

describe('back in the room with a token from before', () => {
  const join = async (call: string, identity: string) => {
    h.out = [];
    h.inCall = [];
    expect(await applyEvent(CONFIG, {
      event: 'participant_joined', id: `ev-${++seq}`, room: { name: `room-${call}`, metadata: JSON.stringify({ call_session_id: call }) }, participant: { identity },
    })).toEqual({ applied: true });
    await settle();
    return { out: h.out, inCall: h.inCall };
  };
  const stays = (user: string | null) => ({ out: [], inCall: user ? [user] : [] });
  const goes = (call: string, identity: string) => ({ out: [`room-${call} ${identity}`], inCall: [] });

  it('a member, suspended, removed or blocked since, is taken out again', async () => {
    const id = widgetCall(null, {}, { state: 'queued' });
    const bob = identityOf(id, BOB);
    expect(await join(id, bob)).toEqual(stays(BOB));
    db.workspace_members.find((m) => m.user_id === BOB)!.suspended_at = '2026-12-01T10:10:00Z';
    expect(await join(id, bob)).toEqual(goes(id, bob));
    db.workspace_members = db.workspace_members.filter((m) => m.user_id !== BOB);
    expect(await join(id, bob)).toEqual(goes(id, bob));
    expect(await join(id, `operator:${BOB}`)).toEqual(goes(id, `operator:${BOB}`));

    const ann = identityOf(id, ANN);
    db.user_credentials = [{ user_id: ANN, status: 'disabled' }];
    blockedAccountsChanged();
    expect(await join(id, ann)).toEqual(goes(id, ann));
  });

  it('a reference of nobody any more is taken out; the visitor and the recorder never', async () => {
    const id = chatCall(ANN);
    expect(await join(id, identityOf(id, GONE))).toEqual(goes(id, identityOf(id, GONE)));
    for (const identity of [`visitor:${GONE}`, 'visitor:conversation-1', 'EG_abcdef0123456789', '']) {
      expect(await join(id, identity), identity).toEqual(stays(null));
    }
  });

  it('a platform admin who is no member may be there, until their account is blocked', async () => {
    const id = chatCall(ANN);
    const identity = identityOf(id, PLATFORM_ADMIN, 'admin');
    expect(await join(id, identity)).toEqual(stays(null));
    expect(await join(id, `admin:${PLATFORM_ADMIN}`)).toEqual(stays(null));
    db.user_credentials = [{ user_id: PLATFORM_ADMIN, status: 'disabled' }];
    blockedAccountsChanged();
    expect(await join(id, identity)).toEqual(goes(id, identity));
  });

  it('a read that failed takes nobody out', async () => {
    const id = chatCall(ANN);
    isIn(id, BOB);
    h.down.add('workspace_members');
    expect(await join(id, identityOf(id, BOB))).toEqual(stays(BOB));
    h.down = new Set(['has_role']);
    db.workspace_members = [];
    expect(await join(id, identityOf(id, BOB))).toEqual(stays(BOB));
    h.down = new Set(['user_roles']);
    expect(await join(id, identityOf(id, GONE))).toEqual(stays(null));
  });
});

/**
 * Which members the call centre works with, through the real code:
 *
 *   - a member who cannot answer (suspended, or a seat the plan paused) is
 *     never routed to, rung, handed a call or shown to visitors as available,
 *     and suspending someone takes them off the desk;
 *   - a call is handed by name to any operator, of the call's department or
 *     not, and never to a member whose role answers no calls;
 *   - two members hidden from each other (services/teamVisibility.ts) do not
 *     see each other in the call centre's lists either, and neither can hand
 *     the other a call by name.
 *
 * The database is ../callWidget/fakeDb.ts (filters applied for real); push is
 * recorded, never sent.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
type Dict = Record<string, unknown>;

const h = vi.hoisted(() => ({
  rung: [] as Array<{ token: string; data: Record<string, string> }>,
  paused: [] as string[],
  events: [] as Array<{ type: string; payload: Record<string, unknown> }>,
  disconnected: [] as string[],
  leftRooms: [] as string[],
  roomDown: '',
}));

const paged = (rows: unknown[]) => ({ range: async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null }) });
const client = {
  from: (table: string) => fakeClient.from(table),
  rpc: (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === 'billing_locked_ids') return paged(h.paused);
    return (async () => {
      if (fn === 'get_workspace_role') {
        const m = (db.workspace_members || []).find((r) => r.workspace_id === args._workspace_id && r.user_id === args._user_id);
        return { data: m ? m.role : null, error: null };
      }
      if (fn === 'billing_locks_enabled') return { data: true, error: null };
      if (fn === 'billing_lock_cutoff') {
        return { data: { lim: 2, total: 3, locked: h.paused.length, cut_ts: h.paused.length ? '2026-01-01T00:00:00+00:00' : null, cut_id: null }, error: null };
      }
      return fakeClient.rpc(fn);
    })();
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({
  publishQueueEvent: async (_c: unknown, _w: string, type: string, payload: Record<string, unknown>) => { h.events.push({ type, payload }); },
  publishCallEvent: async () => {},
}));
vi.mock('../../../server/services/push/fcm.js', () => ({
  isPushConfigured: () => true,
  sendFcmMessage: async () => ({ ok: true }),
  sendFcmData: async (msg: { token: string; data: Record<string, string> }) => { h.rung.push(msg); return { ok: true }; },
}));
vi.mock('../../../server/services/mobileApp/planGate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/mobileApp/planGate.js')>()),
  mobileAppAllowed: async () => true,
  mobileAppRingMayBeLive: async () => true,
}));
vi.mock('../../../server/services/chatRouting.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/chatRouting.js')>()),
  releaseMemberChats: async () => {},
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

vi.mock('../../../server/services/realtime/memberConnections.js', () => ({
  disconnectMember: async (_c: unknown, userId: string) => { h.disconnected.push(userId); return true; },
}));
vi.mock('../../../server/services/calls/providerResolver.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/providerResolver.js')>()),
  resolveCallProvider: () => ({ 
    revokeParticipant: async (_c: unknown, room: string, identity: string) => {
      h.leftRooms.push(`${room} ${identity}`);
      if (room === h.roomDown) throw new Error('room_unreachable');
    },
  }),
}));

const WS = '22222222-2222-4222-8222-222222222222';
const OWNER = '00000000-0000-4000-8000-000000000001';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const DEPT = 'dddddddd-0000-4000-8000-000000000001';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const { workspaceDepartmentsRouter } = await import('../../../server/routes/workspaceDepartments.js');
const { workspaceMembersRouter } = await import('../../../server/routes/workspaceMembers.js');
const { pickAgentForDepartment, routeIncomingCall } = await import('../../../server/services/callCenter/routing.js');
const { memberParticipantIdentity } = await import('../../../server/services/calls/operatorIdentity.js');
const { ringOperators, cancelRing } = await import('../../../server/services/push/callRing.js');
const { loadPublicCallPresence, invalidatePublicCallPresence } = await import('../../../server/services/callCenter/publicPresence.js');
const { clearLockStateCache } = await import('../../../server/services/billing/locks/state.js');

const servers = new Map<string, TestServer>();
function as(user: string, api: 'call-center' | 'workspace-departments' = 'call-center'): TestServer {
  const key = `${api}:${user}`;
  if (!servers.has(key)) {
    const router = api === 'call-center' ? callCenterRouter : workspaceDepartmentsRouter;
    servers.set(key, startTestServer(`/api/${api}`, router, CONFIG, { authUserId: user }));
  }
  return servers.get(key)!;
}
afterAll(() => { for (const s of servers.values()) s.close(); });

let seq = 0;
function waitingCall(extra: Row = {}): string {
  const id = `c0ffee00-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  db.call_sessions.push({
    id, workspace_id: WS, entry_source: 'call_widget', state: 'pending', call_type: 'audio', assigned_agent_id: null, department_id: null,
    created_at: new Date().toISOString(), metadata: {}, ...extra,
  });
  db.call_queue_entries.push({ id: `qe-${id}`, workspace_id: WS, entry_source: 'call_widget', state: 'queued', call_session_id: id });
  return id;
}
const callRow = (id: string) => db.call_sessions.find((r) => r.id === id)!;
const member = (user: string) => db.workspace_members.find((m) => m.user_id === user)!;
const suspend = (user: string) => { member(user).suspended_at = '2026-12-01T00:00:00Z'; invalidatePublicCallPresence(); };
const pauseSeat = (user: string) => { h.paused = [user]; clearLockStateCache(); invalidatePublicCallPresence(); };
const ringTokens = () => h.rung.map((r) => r.token).sort();

beforeEach(() => {
  h.rung.length = 0; h.events.length = 0; h.paused = [];
  h.disconnected.length = 0; h.leftRooms.length = 0; h.roomDown = '';
  clearLockStateCache();
  invalidatePublicCallPresence();
  db.call_center_settings = [{ id: 'cc1', workspace_id: WS, enabled: true, routing_mode: 'least_busy' }];
  db.workspaces = [{ id: WS, owner_id: OWNER, name: 'Shop' }];
  db.workspace_members = [
    { id: 'm-owner', workspace_id: WS, user_id: OWNER, role: 'owner', suspended_at: null, created_at: '2026-01-01T00:00:00Z' },
    { id: 'm-ann', workspace_id: WS, user_id: ANN, role: 'agent', suspended_at: null, created_at: '2026-01-02T00:00:00Z' },
    { id: 'm-bob', workspace_id: WS, user_id: BOB, role: 'agent', suspended_at: null, created_at: '2026-01-03T00:00:00Z' },
  ];
  // Bob is free, Ann is on a call: Bob is the one least_busy picks.
  db.call_center_agent_presence = [
    { workspace_id: WS, user_id: ANN, status: 'available', active_call_count: 1, last_seen_at: null },
    { workspace_id: WS, user_id: BOB, status: 'available', active_call_count: 0, last_seen_at: null },
  ];
  db.operator_call_availability = [
    { workspace_id: WS, user_id: ANN, status: 'available' },
    { workspace_id: WS, user_id: BOB, status: 'available' },
  ];
  db.workspace_departments = [{ id: DEPT, workspace_id: WS, name: 'Sales', enabled: true, chat_enabled: true, cc_voice_enabled: true, cc_routing_mode: 'least_busy', sort_order: 1 }];
  db.workspace_department_members = [ANN, BOB].map((user_id) => ({
    workspace_id: WS, department_id: DEPT, user_id, call_center_enabled: true, call_center_priority: 100, call_center_max_concurrent_calls: null,
  }));
  db.profiles = [{ id: ANN, full_name: 'Ann', email: 'ann@shop.example' }, { id: BOB, full_name: 'Bob', email: 'bob@shop.example' }];
  db.mobile_push_devices = [ANN, BOB].map((user_id) => ({ id: `d-${user_id}`, user_id, platform: 'android', transport: 'fcm', enabled: true, push_token: `token-${user_id}` }));
  db.workspace_member_hidden_pairs = [];
  db.call_sessions = [];
  db.call_queue_entries = [];
  db.call_events = [];
});

describe('a member who cannot answer is out of the call centre', () => {
  it('while they can: Bob is picked, rung, and shown as available', async () => {
    expect(await pickAgentForDepartment(CONFIG as never, { workspaceId: WS, departmentId: null, mode: 'least_busy' })).toBe(BOB);
    expect(await pickAgentForDepartment(CONFIG as never, { workspaceId: WS, departmentId: DEPT, mode: 'least_busy' })).toBe(BOB);
    await ringOperators(CONFIG as never, { workspaceId: WS, callSessionId: waitingCall(), agentId: null, channel: 'audio' });
    expect(ringTokens()).toEqual([`token-${ANN}`, `token-${BOB}`]);
  });

  for (const [name, stop] of [['suspended', suspend], ['with a paused seat', pauseSeat]] as Array<[string, (u: string) => void]>) {
    it(`${name}: not routed to, not rung, not handed a call, not shown as available`, async () => {
      stop(BOB);
      for (const mode of ['least_busy', 'round_robin'] as const) {
        for (const departmentId of [null, DEPT]) {
          expect(await pickAgentForDepartment(CONFIG as never, { workspaceId: WS, departmentId, mode }), `${mode} ${departmentId}`).toBe(ANN);
        }
      }
      const routed = waitingCall();
      await routeIncomingCall(CONFIG as never, { workspaceId: WS, callSessionId: routed, ring: false });
      expect(callRow(routed).assigned_agent_id).toBe(ANN);

      await ringOperators(CONFIG as never, { workspaceId: WS, callSessionId: routed, agentId: null, channel: 'audio' });
      expect(ringTokens()).toEqual([`token-${ANN}`]);
      // A ring that was already going is still stopped, on their phone too.
      h.rung.length = 0;
      await cancelRing(CONFIG as never, { workspaceId: WS, callSessionId: routed, reason: 'ended' });
      expect(ringTokens()).toEqual([`token-${ANN}`, `token-${BOB}`]);

      const open = waitingCall();
      for (const [path, body] of [['assign', { agent_id: BOB }], ['transfer', { to_agent_id: BOB }]] as Array<[string, Dict]>) {
        const r = await as(OWNER).post<Dict>(`/api/call-center/calls/${open}/${path}?workspaceId=${WS}`, body);
        expect(r.status, path).toBe(404);
        expect(r.body.error, path).toBe('agent_not_found');
      }
      expect(callRow(open).assigned_agent_id).toBeNull();

      // The desk's list shows them, as offline.
      const list = await as(OWNER).get<{ presence: Array<Dict> }>(`/api/call-center/agents/presence?workspaceId=${WS}`);
      expect(Object.fromEntries(list.body.presence.map((p) => [p.user_id, p.status]))).toEqual({ [ANN]: 'available', [BOB]: 'offline' });

      expect((await loadPublicCallPresence(CONFIG as never, WS)).any_available).toBe(true);
      db.call_center_agent_presence.find((p) => p.user_id === ANN)!.status = 'away';
      invalidatePublicCallPresence();
      expect((await loadPublicCallPresence(CONFIG as never, WS, { withOperators: true }))).toEqual({ any_available: false, operators: [] });
    });
  }

  it('suspending someone takes them off the desk; reinstating leaves it to them', async () => {
    const layer = (workspaceMembersRouter as unknown as { stack: Array<{ route?: { path: string; methods: Record<string, boolean>; stack: Array<{ handle: (...a: unknown[]) => Promise<unknown> }> } }> })
      .stack.find((l) => l.route?.path === '/:memberId/suspension' && l.route.methods.patch)!;
    const patch = async (suspended: boolean) => {
      const out: { status: number; body: Dict | null } = { status: 200, body: null };
      const res = { status(c: number) { out.status = c; return res; }, json(b: Dict) { out.body = b; return res; } };
      await layer.route!.stack.at(-1)!.handle({
        params: { memberId: 'm-bob' }, query: { workspaceId: WS }, body: { suspended }, authUser: { id: OWNER }, serverConfig: CONFIG,
      }, res, () => {});
      return out;
    };
    const statusOf = (user: string) => db.call_center_agent_presence.find((p) => p.user_id === user)!.status;
    const room = (name: string, agent: string, extra: Row = {}) =>
      waitingCall({ state: 'active', assigned_agent_id: agent, provider: 'livekit', provider_room_id: name, ...extra });
    const joined = (call: string, user: string, identity: string) =>
      (db.call_participants ||= []).push({ id: `p-${call}-${identity}`, call_session_id: call, participant_id: user, provider_participant_id: identity });
    const inRoom = (call: string, name: string) =>
      (['operator', 'admin', 'internal'] as const).map((type) => `${name} ${memberParticipantIdentity(CONFIG as never, call, type, BOB)}`);
    const own = room('bobs-room', BOB);
    // In a colleague's call to listen, and in one from before the opaque reference.
    const listening = room('anns-room', ANN);
    joined(listening, BOB, memberParticipantIdentity(CONFIG as never, listening, 'admin', BOB));
    joined(listening, ANN, memberParticipantIdentity(CONFIG as never, listening, 'operator', ANN));
    const older = room('older-room', ANN);
    joined(older, BOB, `internal:${BOB}`);
    // Not theirs, over, or of another workspace.
    room('anns-other-room', ANN);
    joined(room('over', BOB, { state: 'ended' }), BOB, `operator:${BOB}`);
    joined(room('elsewhere', BOB, { workspace_id: 'another-workspace' }), BOB, `operator:${BOB}`);
    h.roomDown = 'bobs-room';
    expect(await patch(true)).toEqual({ status: 200, body: { ok: true, suspended: true } });
    expect(statusOf(BOB)).toBe('offline');
    expect(statusOf(ANN)).toBe('available');
    // Their live connections and their part of a live call end with it.
    expect(h.disconnected).toEqual([BOB]);
    // Under every identity they can have in a room, and one that cannot be
    // reached holds up no other.
    await vi.waitFor(() => expect([...h.leftRooms].sort()).toEqual([
      ...inRoom(own, 'bobs-room'), ...inRoom(listening, 'anns-room'), ...inRoom(older, 'older-room'), `older-room internal:${BOB}`,
    ].sort()));
    expect((await patch(false)).status).toBe(200);
    expect(h.disconnected).toEqual([BOB]);
    expect(statusOf(BOB)).toBe('offline');
  });
});

describe('a call handed to a colleague by name', () => {
  const handOn = (id: string, path: 'transfer' | 'assign', body: Dict) =>
    as(OWNER).post<Dict>(`/api/call-center/calls/${id}/${path}?workspaceId=${WS}`, body);
  const linkOf = (user: string) => db.workspace_department_members.find((m) => m.user_id === user)!;

  it('goes to any operator, whatever department the call is in', async () => {
    db.workspace_department_members = db.workspace_department_members.filter((m) => m.user_id !== BOB);
    for (const [path, body] of [['transfer', { to_agent_id: BOB }], ['assign', { agent_id: BOB }]] as Array<['transfer' | 'assign', Dict]>) {
      const id = waitingCall({ state: 'active', assigned_agent_id: ANN, department_id: DEPT });
      const r = await handOn(id, path, body);
      expect(r.status, path).toBe(200);
      expect(callRow(id), path).toMatchObject({ assigned_agent_id: BOB, department_id: DEPT });
    }
    // In the department, but its calls are off for them: named by a colleague, they still answer.
    linkOf(ANN).call_center_enabled = false;
    const id = waitingCall({ state: 'active', assigned_agent_id: BOB, department_id: DEPT });
    expect((await handOn(id, 'transfer', { to_agent_id: ANN })).status).toBe(200);
  });

  it('never goes to a member whose role answers no calls, though the department lists them', async () => {
    member(BOB).role = 'viewer';
    for (const [path, body] of [['transfer', { to_agent_id: BOB }], ['assign', { agent_id: BOB }]] as Array<['transfer' | 'assign', Dict]>) {
      const id = waitingCall({ state: 'active', assigned_agent_id: ANN, department_id: DEPT });
      const r = await handOn(id, path, body);
      expect(r.status, path).toBe(403);
      expect(r.body.error, path).toBe('operator_permission_required');
      expect(callRow(id).assigned_agent_id, path).toBe(ANN);
    }
  });

  it('with a department named too, goes to one of its operators only', async () => {
    const id = waitingCall({ state: 'active', assigned_agent_id: OWNER });
    linkOf(BOB).call_center_enabled = false;
    const outside = await handOn(id, 'transfer', { to_agent_id: BOB, to_department_id: DEPT });
    expect(outside.status).toBe(403);
    expect(callRow(id).assigned_agent_id).toBe(OWNER);
    expect((await handOn(id, 'transfer', { to_agent_id: ANN, to_department_id: DEPT })).status).toBe(200);
    expect(callRow(id)).toMatchObject({ assigned_agent_id: ANN, department_id: DEPT });
  });
});

describe('members hidden from each other are hidden in the call centre too', () => {
  beforeEach(() => { db.workspace_member_hidden_pairs = [{ workspace_id: WS, user_a: ANN, user_b: BOB }]; });

  it('neither is in the other\'s presence, status, department and directory lists; everyone else sees both', async () => {
    const seen = async (viewer: string) => {
      const get = <T>(path: string) => as(viewer).get<T>(`/api/call-center/${path}?workspaceId=${WS}`);
      const presence = await get<{ presence: Array<Dict> }>('agents/presence');
      const status = await get<{ agents: Array<Dict> }>('agent-status');
      const dept = await get<{ agents: Array<Dict> }>(`departments/${DEPT}/agents`);
      const directory = await as(viewer, 'workspace-departments').get<{ departments: Array<{ member_ids: string[] }> }>(`/api/workspace-departments/${WS}/directory`);
      for (const r of [presence, status, dept, directory]) expect(r.status).toBe(200);
      const texts = [presence, status, dept, directory].map((r) => r.text);
      return {
        lists: [
          presence.body.presence.map((p) => p.user_id), status.body.agents.map((p) => p.user_id),
          dept.body.agents.map((p) => p.user_id), directory.body.departments[0].member_ids,
        ].map((ids) => [...ids].sort()),
        texts,
      };
    };
    for (const [viewer, other, mail] of [[ANN, BOB, 'bob@shop.example'], [BOB, ANN, 'ann@shop.example']]) {
      const { lists, texts } = await seen(viewer);
      expect(lists).toEqual([[viewer], [viewer], [viewer], [viewer]]);
      for (const text of texts) { expect(text).not.toContain(other); expect(text).not.toContain(mail); }
    }
    expect((await seen(OWNER)).lists).toEqual([[ANN, BOB], [ANN, BOB], [ANN, BOB], [ANN, BOB]]);
  });

  it('a call is not handed to the hidden colleague by name, as if they were not a member', async () => {
    const id = waitingCall({ state: 'active', assigned_agent_id: ANN });
    for (const [path, body] of [['transfer', { to_agent_id: BOB }], ['assign', { agent_id: BOB }]] as Array<[string, Dict]>) {
      const r = await as(ANN).post<Dict>(`/api/call-center/calls/${id}/${path}?workspaceId=${WS}`, body);
      expect(r.status, path).toBe(404);
      expect(r.body.error, path).toBe('agent_not_found');
    }
    expect(callRow(id).assigned_agent_id).toBe(ANN);
    expect((await as(OWNER).post(`/api/call-center/calls/${id}/transfer?workspaceId=${WS}`, { to_agent_id: BOB })).status).toBe(200);
  });

  it('a failed read of the pairs answers an error, never the full list', async () => {
    const real = client.from;
    client.from = (table: string) => (table === 'workspace_member_hidden_pairs'
      ? ({ select: () => ({ eq: async () => ({ data: null, error: { code: '08006', message: 'connection failure' } }) }) } as never)
      : real(table));
    try {
      for (const path of ['agents/presence', 'agent-status', `departments/${DEPT}/agents`]) {
        const r = await as(ANN).get(`/api/call-center/${path}?workspaceId=${WS}`);
        expect(r.status, path).toBe(500);
        expect(r.text, path).not.toContain(BOB);
      }
      const r = await as(ANN, 'workspace-departments').get(`/api/workspace-departments/${WS}/directory`);
      expect(r.status).toBe(500);
    } finally { client.from = real; }
  });

  it('a status change tells the desks to read again, and names nobody', async () => {
    expect((await as(BOB).post(`/api/call-center/agent-status?workspaceId=${WS}`, { status: 'away' })).status).toBe(200);
    expect(h.events).toEqual([{ type: 'agent_status_changed', payload: {} }]);
  });
});

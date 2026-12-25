/**
 * Whom a call-centre call goes to, through the real routes, router and
 * ticker step:
 *
 *   - "Round robin" takes turns, for a call without a department too;
 *   - a call routed to one operator who does not answer is anyone's to
 *     answer, and after the offer time it rings for everyone;
 *   - a call in progress handed over is in the line of whoever it went to
 *     until they answer it, and leaves it when the call ends.
 *
 * The database is ../callWidget/fakeDb.ts (filters applied for real, no
 * ordering: queue entries are kept newest first here, as the one ordered
 * read of them asks); push is recorded, never sent; LiveKit is a provider
 * whose rooms are local. callCenterRouting.pg.test.ts runs the same flows on
 * PostgreSQL.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient, type FakeQuery } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
type Dict = Record<string, unknown>;

const h = vi.hoisted(() => ({
  rung: [] as Array<{ token: string; data: Record<string, string> }>,
  closed: [] as string[],
  /** Runs each time a request reads the caller's role: an accept does before and after it reads the call. */
  onRoleRead: null as (() => void) | null,
  /** Runs once, while the next accept makes the call's room. */
  onCreateRoom: null as (() => Promise<void>) | null,
  passedOn: -1,
}));

/** A read's rows (and `count: 'exact'`) as the real client gives them: copies, not the rows the next write changes. */
function reading(table: string): FakeQuery {
  const q = fakeClient.from(table);
  const { then, maybeSingle } = q;
  const one = async () => { const r = await maybeSingle(); return { ...r, data: r.data && { ...r.data } }; };
  return Object.assign(q, {
    maybeSingle: one,
    single: one,
    then: ((ok, fail) => then((r) => ({ ...r, count: r.data.length, data: r.data.map((row) => ({ ...row })) })).then(ok, fail)) as FakeQuery['then'],
  });
}
const client = {
  from: reading,
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === 'get_workspace_role') {
      h.onRoleRead?.();
      const m = (db.workspace_members || []).find((r) => r.workspace_id === args._workspace_id && r.user_id === args._user_id);
      return { data: m ? m.role : null, error: null };
    }
    if (fn === 'check_workspace_entitlement' || fn === 'check_module_access' || fn === 'check_channel_access') {
      return { data: { allowed: true, limit: -1 }, error: null };
    }
    return fakeClient.rpc(fn);
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/push/fcm.js', () => ({
  isPushConfigured: () => true,
  sendFcmMessage: async () => ({ ok: true }),
  sendFcmData: async (msg: { token: string; data: Record<string, string> }) => {
    if (msg.data.type !== 'call_cancel') h.rung.push(msg);
    return { ok: true };
  },
}));
vi.mock('../../../server/services/mobileApp/planGate.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/mobileApp/planGate.js')>()),
  mobileAppAllowed: async () => true,
  mobileAppRingMayBeLive: async () => true,
}));
vi.mock('../../../server/services/calls/providerResolver.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../server/services/calls/providerResolver.js')>();
  const wrap = <P extends object>(p: P) => ({
    ...p,
    createRoom: async (_c: unknown, input: { callSessionId: string }) => {
      const hook = h.onCreateRoom;
      h.onCreateRoom = null;
      await hook?.();
      return { providerRoomId: `room-${input.callSessionId}` };
    },
    closeRoom: async (_c: unknown, room: string) => { h.closed.push(room); },
  });
  return {
    ...real,
    resolveCallProvider: (id: Parameters<typeof real.resolveCallProvider>[0]) => wrap(real.resolveCallProvider(id)),
    resolveEffectiveCallProvider: async (...args: Parameters<typeof real.resolveEffectiveCallProvider>) => {
      const r = await real.resolveEffectiveCallProvider(...args);
      return { ...r, provider: wrap(r.provider) };
    },
  };
});
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'member' }),
  requirePlatformAdmin: async (req: { authUser?: { id: string } }) => (req.authUser?.id === PLATFORM_ADMIN ? PLATFORM_ADMIN : null),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

const WS = '22222222-2222-4222-8222-222222222222';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const CAN = '00000000-0000-4000-8000-00000000000c';
const LEAD = '00000000-0000-4000-8000-00000000000d';
const PLATFORM_ADMIN = '00000000-0000-4000-8000-0000000000ff';
const DEPT = 'dddddddd-0000-4000-8000-000000000001';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const routing = await import('../../../server/services/callCenter/routing.js');
const { expireStaleEntries, reapStaleOffers } = await import('../../../server/services/calls/queue.js');
const { invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');
const { invalidateCallControlPlaneCache } = await import('../../../server/services/calls/controlPlane.js');
const { invalidateLiveKitConfigCache } = await import('../../../server/services/calls/livekitConfig.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');

const servers = new Map<string, TestServer>();
function as(user: string): TestServer {
  if (!servers.has(user)) servers.set(user, startTestServer('/api/call-center', callCenterRouter, CONFIG, { authUserId: user }));
  return servers.get(user)!;
}
afterAll(() => { for (const s of servers.values()) s.close(); });

let seq = 0;
const callRow = (id: string) => db.call_sessions.find((r) => r.id === id)!;
const entryOf = (id: string) => db.call_queue_entries.find((r) => r.call_session_id === id)!;
/** A widget call waiting in the line, as `calls/request` makes it. */
function waitingCall(extra: Row = {}): string {
  const id = `c0ffee00-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  db.call_sessions.push({
    id, workspace_id: WS, entry_source: 'call_widget', state: 'pending', call_type: 'audio', provider: 'livekit', provider_room_id: null,
    assigned_agent_id: null, department_id: null, recording_enabled: false, recording_state: 'disabled', started_at: null,
    connected_at: null, ended_at: null, end_reason: null, duration_seconds: null, created_at: new Date().toISOString(), metadata: {}, ...extra,
  });
  db.call_queue_entries.unshift({
    id: `qe-${id}`, workspace_id: WS, entry_source: 'call_widget', channel: 'audio', state: 'queued', call_session_id: id, priority: 100,
    metadata: {}, assigned_agent_id: null, offered_to_user_id: null, accepted_at: null, created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 15 * 60_000).toISOString(),
    // What the queue's join (`call_session:call_session_id(*)`) returns.
    get call_session() { return callRow(id); },
  });
  return id;
}
const route = (callSessionId: string, opts: { departmentId?: string; ring?: boolean } = {}) =>
  routing.routeIncomingCall(CONFIG as never, { workspaceId: WS, callSessionId, ring: false, ...opts });
/** A new call, routed: whom it went to. */
async function pickOf(departmentId?: string): Promise<unknown> {
  const id = waitingCall();
  await route(id, { departmentId });
  return callRow(id).assigned_agent_id;
}
const setStatus = (user: string, status: string) => { db.call_center_agent_presence.find((p) => p.user_id === user)!.status = status; };

beforeEach(() => {
  h.rung.length = 0; h.closed.length = 0; h.onRoleRead = null; h.onCreateRoom = null; h.passedOn = -1;
  db.platform_call_center_settings = [{ singleton: true, call_center_enabled: true }];
  db.app_runtime_config = [
    { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit' } },
    { key: 'call_livekit_config', value: { enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example' } },
  ];
  db.call_center_settings = [{ id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', routing_mode: 'round_robin' }];
  db.workspace_members = [
    { workspace_id: WS, user_id: ANN, role: 'agent' },
    { workspace_id: WS, user_id: BOB, role: 'agent' },
    { workspace_id: WS, user_id: CAN, role: 'support_agent' },
    { workspace_id: WS, user_id: LEAD, role: 'team_lead' },
  ];
  // The lead is not at the desk.
  db.call_center_agent_presence = [ANN, BOB, CAN, LEAD].map((user_id) => ({
    workspace_id: WS, user_id, status: user_id === LEAD ? 'away' : 'available', active_call_count: 0, last_seen_at: null,
  }));
  db.workspace_departments = [{
    id: DEPT, workspace_id: WS, name: 'Sales', enabled: true, sort_order: 1, cc_voice_enabled: true, cc_video_enabled: true,
    cc_routing_mode: 'round_robin', cc_routing_state: null,
  }];
  db.workspace_department_members = [ANN, BOB, CAN].map((user_id) => ({
    workspace_id: WS, department_id: DEPT, user_id, call_center_enabled: true, call_center_priority: 100, call_center_max_concurrent_calls: null,
  }));
  db.profiles = [ANN, BOB, CAN, LEAD].map((id) => ({ id, full_name: `Member ${id.slice(-1)}` }));
  db.mobile_push_devices = [ANN, BOB, CAN].map((user_id) => ({
    id: `d-${user_id}`, user_id, platform: 'android', transport: 'fcm', enabled: true, push_token: `token-${user_id}`,
  }));
  db.call_sessions = [];
  db.call_queue_entries = [];
  db.call_events = [];
  invalidatePlatformCallCenterCache();
  invalidateCallControlPlaneCache();
  invalidateLiveKitConfigCache();
  clearEntitlementCache();
});

describe('round robin takes turns', () => {
  for (const [where, departmentId] of [['a call without a department', undefined], ['a department\'s call', DEPT]] as const) {
    it(`${where}: each available operator in turn`, async () => {
      const picks = [];
      for (let i = 0; i < 6; i++) picks.push(await pickOf(departmentId));
      expect(picks).toEqual([ANN, BOB, CAN, ANN, BOB, CAN]);
    });

    it(`${where}: the turn goes on after the last one picked, away since or not`, async () => {
      expect(await pickOf(departmentId)).toBe(ANN);
      expect(await pickOf(departmentId)).toBe(BOB);
      setStatus(BOB, 'away');
      expect(await pickOf(departmentId)).toBe(CAN);
      expect(await pickOf(departmentId)).toBe(ANN);
      expect(await pickOf(departmentId)).toBe(CAN);
      setStatus(BOB, 'available');
      expect(await pickOf(departmentId)).toBe(ANN);
      expect(await pickOf(departmentId)).toBe(BOB);
    });
  }

  it('the last one picked left the workspace: the turn goes to the next one', async () => {
    expect(await pickOf()).toBe(ANN);
    expect(await pickOf()).toBe(BOB);
    db.workspace_members = db.workspace_members.filter((m) => m.user_id !== BOB);
    expect(await pickOf()).toBe(CAN);
  });

  it('nobody available: the call is everyone\'s, and the turn stays where it was', async () => {
    expect(await pickOf()).toBe(ANN);
    for (const user of [ANN, BOB, CAN]) setStatus(user, 'offline');
    expect(await pickOf()).toBeNull();
    for (const user of [ANN, BOB, CAN]) setStatus(user, 'available');
    expect(await pickOf()).toBe(BOB);
  });
});

const accept = (user: string, id: string) => as(user).post<Dict>(`/api/call-center/calls/${id}/accept?workspaceId=${WS}`, {});
const rungUsers = () => h.rung.map((m) => m.token.replace('token-', '')).sort();
/** The phones are rung after the answer: let that finish. */
const settle = () => new Promise((r) => setTimeout(r, 30));

describe('a call routed to one operator, unanswered', () => {
  /** A call the router gave to Ann [ageSeconds] ago. */
  async function routedToAnn(ageSeconds = 0): Promise<string> {
    const id = waitingCall();
    await route(id);
    expect(callRow(id).assigned_agent_id).toBe(ANN);
    entryOf(id).last_routing_at = new Date(Date.now() - ageSeconds * 1000).toISOString();
    return id;
  }
  it('another available operator may answer it, and it is theirs then', async () => {
    const id = await routedToAnn();
    const r = await accept(BOB, id);
    expect(r.status).toBe(200);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: BOB });
    expect(entryOf(id)).toMatchObject({ state: 'accepted', assigned_agent_id: BOB });
    const events = db.call_events.filter((e) => e.call_session_id === id).map((e) => e.event_type);
    expect(events).toContain('call_assigned_on_accept');
    expect(events).not.toContain('call_takeover');
  });

  it('answered, it is its operator\'s: nobody else answers it', async () => {
    const id = await routedToAnn();
    expect((await accept(ANN, id)).status).toBe(200);
    expect((await accept(BOB, id)).status).toBe(403);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: ANN });
  });

  it('a colleague is answering it at this moment: refused, theirs goes on', async () => {
    const id = await routedToAnn();
    callRow(id).assigned_agent_id = BOB; // Bob's accept claimed the call; its entry follows.
    expect((await accept(CAN, id)).status).toBe(403);
    expect(callRow(id).assigned_agent_id).toBe(BOB);
  });

  it('answered while a colleague\'s request was on its way: that request is refused', async () => {
    const id = await routedToAnn();
    let reads = 0;
    h.onRoleRead = () => { if (++reads === 2) callRow(id).state = 'active'; };
    const r = await accept(BOB, id);
    expect(r.status).toBe(409);
    expect(r.body.error).toBe('call_already_accepted');
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: ANN });
  });

  it('past the offer time it is everyone\'s, and every other available phone rings', async () => {
    const id = await routedToAnn(26);
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(1);
    await settle();
    expect(callRow(id)).toMatchObject({ state: 'pending', assigned_agent_id: null });
    expect(entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: null });
    expect(rungUsers()).toEqual([BOB, CAN]);
    // Once: it belongs to nobody now.
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(0);
    // The turn still goes on after Ann.
    expect(await pickOf()).toBe(BOB);
  });

  it('within the offer time, answered, or being answered, it stays where it is', async () => {
    const fresh = await routedToAnn(10);
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(0);
    expect(callRow(fresh).assigned_agent_id).toBe(ANN);
    db.call_sessions = []; db.call_queue_entries = [];

    const held = await routedToAnn();
    expect((await accept(ANN, held)).status).toBe(200);
    entryOf(held).last_routing_at = new Date(Date.now() - 60_000).toISOString();
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(0);
    expect(callRow(held).assigned_agent_id).toBe(ANN);
    db.call_sessions = []; db.call_queue_entries = [];

    const claimed = await routedToAnn(26);
    callRow(claimed).assigned_agent_id = BOB; // Bob's accept claimed it, its entry follows.
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(0);
    expect(callRow(claimed).assigned_agent_id).toBe(BOB);
    expect(entryOf(claimed).assigned_agent_id).toBe(ANN);
    expect(h.rung).toEqual([]);
  });

  it('the operator it rings for starts answering late: their time starts again', async () => {
    const id = await routedToAnn(40);
    h.onCreateRoom = async () => { h.passedOn = await routing.passOnUnansweredPicks(CONFIG as never); };
    expect((await accept(ANN, id)).status).toBe(200);
    expect(h.passedOn).toBe(0);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: ANN });
  });
});

describe('a call in progress handed over', () => {
  /** A call Ann answered 5 minutes ago. */
  async function heldByAnn(): Promise<string> {
    db.call_center_settings[0].routing_mode = 'broadcast';
    const id = waitingCall();
    expect((await accept(ANN, id)).status).toBe(200);
    const since = new Date(Date.now() - 5 * 60_000).toISOString();
    Object.assign(callRow(id), { connected_at: since });
    Object.assign(entryOf(id), { accepted_at: since });
    await settle();
    h.rung.length = 0;
    return id;
  }
  const transfer = (user: string, id: string, body: Row) =>
    as(user).post<Dict>(`/api/call-center/calls/${id}/transfer?workspaceId=${WS}`, body);
  type Queue = { queue: Row[]; handed_over: Row[] };
  /** The calls a member's desk offers to answer, new ones and those handed to them. */
  async function desk(user: string) {
    const { status, body } = await as(user).get<Queue>(`/api/call-center/queue?workspaceId=${WS}`);
    expect(status).toBe(200);
    const ids = (rows: Row[]) => rows.map((r) => r.call_session_id);
    return { queue: ids(body.queue), handed: ids(body.handed_over) };
  }
  const NOTHING = { queue: [], handed: [] };

  it('to a colleague by name: only their desk has it, their phone rings, and answering takes it over', async () => {
    const id = await heldByAnn();
    const answeredAt = entryOf(id).accepted_at;
    const r = await transfer(ANN, id, { to_agent_id: BOB });
    expect(r.status).toBe(200);
    expect(r.body.assigned_agent_id).toBe(BOB);
    await settle();
    expect(rungUsers()).toEqual([BOB]);
    expect(await desk(BOB)).toEqual({ queue: [], handed: [id] });
    for (const other of [ANN, CAN, LEAD]) expect(await desk(other), other).toEqual(NOTHING);

    expect((await accept(CAN, id)).status).toBe(403);
    expect((await accept(BOB, id)).status).toBe(200);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: BOB });
    expect(entryOf(id)).toMatchObject({ state: 'accepted', assigned_agent_id: BOB, accepted_at: answeredAt });
    expect(await desk(BOB)).toEqual(NOTHING);
  });

  it('to a department that rings everyone: every other desk and phone has it, and the first to answer gets it', async () => {
    db.workspace_departments[0].cc_routing_mode = 'broadcast';
    const id = await heldByAnn();
    const r = await transfer(ANN, id, { to_department_id: DEPT });
    expect(r.status).toBe(200);
    expect(r.body.assigned_agent_id).toBeNull();
    await settle();
    expect(rungUsers()).toEqual([BOB, CAN]);
    for (const other of [BOB, CAN]) expect(await desk(other), other).toEqual({ queue: [id], handed: [] });
    expect(await desk(ANN)).toEqual(NOTHING);

    expect((await accept(CAN, id)).status).toBe(200);
    expect((await accept(BOB, id)).status).toBe(403);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: CAN });
    expect(await desk(BOB)).toEqual(NOTHING);
  });

  it('to a department whose turn is the operator handing it over: a colleague gets it', async () => {
    const id = await heldByAnn();
    const r = await transfer(ANN, id, { to_department_id: DEPT });
    expect(r.body.assigned_agent_id).toBe(BOB);
    await settle();
    expect(rungUsers()).toEqual([BOB]);
    expect((await desk(BOB)).handed).toEqual([id]);
  });

  it('to a department whose least busy operator is the one handing it over: a colleague gets it', async () => {
    db.workspace_departments[0].cc_routing_mode = 'least_busy';
    const id = await heldByAnn();
    const busy = { [ANN]: 1, [BOB]: 3, [CAN]: 2 } as Record<string, number>;
    for (const p of db.call_center_agent_presence) p.active_call_count = busy[p.user_id as string] ?? 0;
    const r = await transfer(ANN, id, { to_department_id: DEPT });
    expect(r.body.assigned_agent_id).toBe(CAN);
    await settle();
    expect(rungUsers()).toEqual([CAN]);
  });

  for (const mode of ['least_busy', 'round_robin']) {
    it(`to a department where nobody else is available (${mode}): it is everyone's, never back to the operator who handed it over`, async () => {
      db.workspace_departments[0].cc_routing_mode = mode;
      const id = await heldByAnn();
      for (const user of [BOB, CAN]) setStatus(user, 'away');
      const r = await transfer(ANN, id, { to_department_id: DEPT });
      expect(r.status).toBe(200);
      expect(r.body.assigned_agent_id).toBeNull();
      setStatus(BOB, 'available');
      expect((await desk(BOB)).queue).toEqual([id]);
    });
  }

  it('is not a new call in the line: not counted as waiting, and no offer time runs on it', async () => {
    const id = await heldByAnn();
    await transfer(ANN, id, { to_agent_id: BOB });
    entryOf(id).last_routing_at = new Date(Date.now() - 60_000).toISOString();
    expect(await routing.passOnUnansweredPicks(CONFIG as never)).toBe(0);
    expect(await reapStaleOffers(CONFIG as never)).toEqual({ requeued: 0, missed: 0 });
    expect(await expireStaleEntries(CONFIG as never)).toBe(0);
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: BOB });

    // The workspace's overview and the platform's counters: one call in progress, one waiting.
    waitingCall();
    const overview = await as(LEAD).get<Dict>(`/api/call-center/overview?workspaceId=${WS}`);
    expect(overview.body).toMatchObject({ active_calls: 1, waiting_calls: 1 });
    const platform = await as(PLATFORM_ADMIN).get<{ stats: Dict }>('/api/call-center/admin/platform');
    expect(platform.body.stats).toMatchObject({ active_calls: 1, waiting_calls: 1 });
  });

  it('nobody has taken it yet: the operator who handed it over may still end it, others not', async () => {
    db.workspace_departments[0].cc_routing_mode = 'broadcast';
    const id = await heldByAnn();
    await transfer(ANN, id, { to_department_id: DEPT });
    const end = (user: string) => as(user).post<Dict>(`/api/call-center/calls/${id}/end?workspaceId=${WS}`, {});
    expect((await end(BOB)).status).toBe(403);
    expect((await end(ANN)).status).toBe(200);
    expect(callRow(id)).toMatchObject({ state: 'ended', end_reason: 'operator_ended' });
    expect(entryOf(id)).toMatchObject({ state: 'cancelled', ended_reason: 'call_ended' });
    expect(await desk(BOB)).toEqual(NOTHING);
  });

  it('a call that is over is on no desk, whatever its entry says', async () => {
    const id = await heldByAnn();
    await transfer(ANN, id, { to_agent_id: BOB });
    callRow(id).state = 'ended';
    expect(await desk(BOB)).toEqual(NOTHING);
    const waiting = waitingCall();
    expect((await desk(BOB)).queue).toEqual([waiting]);
    callRow(waiting).state = 'missed';
    expect(await desk(BOB)).toEqual(NOTHING);
  });

  it('assigned to a colleague by a lead: the colleague\'s desk has it', async () => {
    const id = await heldByAnn();
    const r = await as(LEAD).post<Dict>(`/api/call-center/calls/${id}/assign?workspaceId=${WS}`, { agent_id: BOB });
    expect(r.status).toBe(200);
    expect((await desk(BOB)).handed).toEqual([id]);
    await settle();
    expect(rungUsers()).toEqual([BOB]);
  });

  // Until a colleague answers, whoever was on the call is alone with the
  // visitor, whoever moved it and however often.
  const move = (user: string, id: string, body: Row) =>
    as(user).post<Dict>(`/api/call-center/calls/${id}/${'agent_id' in body ? 'assign' : 'transfer'}?workspaceId=${WS}`, body);
  const TEAM = { to_department_id: DEPT };
  const MOVES: Array<{ name: string; moves: Array<[by: string, to: Row]>; rung: string[] }> = [
    { name: 'their own transfer', moves: [[ANN, TEAM]], rung: [BOB, CAN] },
    { name: 'a lead\'s transfer of their call', moves: [[LEAD, TEAM]], rung: [BOB, CAN] },
    { name: 'passed on again by a colleague while it waits', moves: [[ANN, TEAM], [BOB, TEAM]], rung: [CAN] },
    { name: 'passed on by the colleague it was given to by name', moves: [[ANN, { to_agent_id: BOB }], [BOB, TEAM]], rung: [CAN] },
    { name: 'moved on by a lead from a colleague who did not answer', moves: [[ANN, { to_agent_id: BOB }], [LEAD, TEAM]], rung: [CAN] },
    { name: 'assigned to a colleague by a lead, who passes it on', moves: [[LEAD, { agent_id: BOB }], [BOB, TEAM]], rung: [CAN] },
    { name: 'taken from them without naming anyone', moves: [[LEAD, { agent_id: null }], [LEAD, TEAM]], rung: [BOB, CAN] },
  ];
  for (const { name, moves, rung } of MOVES) {
    it(`the operator on the call stays the one on it: ${name}`, async () => {
      db.workspace_departments[0].cc_routing_mode = 'broadcast';
      const id = await heldByAnn();
      for (const [by, to] of moves) {
        await settle();
        h.rung.length = 0;
        expect((await move(by, id, to)).status).toBe(200);
      }
      await settle();
      expect(rungUsers()).toEqual(rung);
      expect(callRow(id)).toMatchObject({ assigned_agent_id: null, transfer_from_agent_id: ANN });
      expect(await desk(ANN)).toEqual(NOTHING);
      for (const other of [BOB, CAN, LEAD]) expect((await desk(other)).queue, other).toEqual([id]);

      const end = (user: string) => as(user).post<Dict>(`/api/call-center/calls/${id}/end?workspaceId=${WS}`, {});
      expect((await end(BOB)).status).toBe(403);
      expect((await end(ANN)).status).toBe(200);
      expect(callRow(id).state).toBe('ended');
    });
  }

  it('passed on unanswered, the next pick is neither the operator on the call nor the one passing it on', async () => {
    db.workspace_departments[0].cc_routing_mode = 'least_busy';
    const id = await heldByAnn();
    await transfer(ANN, id, { to_agent_id: BOB });
    const busy = { [ANN]: 0, [BOB]: 1, [CAN]: 5 } as Record<string, number>;
    for (const p of db.call_center_agent_presence) p.active_call_count = busy[p.user_id as string] ?? 0;
    const r = await transfer(BOB, id, TEAM);
    expect(r.body.assigned_agent_id).toBe(CAN);
    expect(callRow(id).transfer_from_agent_id).toBe(ANN);
  });

  it('once a colleague answered, they are the one on the call', async () => {
    db.workspace_departments[0].cc_routing_mode = 'broadcast';
    const id = await heldByAnn();
    await transfer(ANN, id, { to_agent_id: BOB });
    expect((await accept(BOB, id)).status).toBe(200);
    expect((await transfer(LEAD, id, TEAM)).status).toBe(200);
    expect(callRow(id).transfer_from_agent_id).toBe(BOB);
    expect(await desk(BOB)).toEqual(NOTHING);
    expect((await desk(ANN)).queue).toEqual([id]);
  });

  it('a waiting call passed on stays a waiting call', async () => {
    db.call_center_settings[0].routing_mode = 'broadcast';
    const id = waitingCall();
    expect((await transfer(ANN, id, { to_agent_id: BOB })).status).toBe(200);
    expect(entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: BOB, accepted_at: null });
    expect((await desk(CAN)).queue).toEqual([id]);
    expect((await accept(CAN, id)).status).toBe(200);
    // Nobody was on it; the one who answered it is.
    db.workspace_departments[0].cc_routing_mode = 'broadcast';
    expect((await transfer(LEAD, id, TEAM)).status).toBe(200);
    expect(callRow(id).transfer_from_agent_id).toBe(CAN);
  });
});

describe('the platform limits', () => {
  it('a number the field does not hold is refused with the field, before it is stored', async () => {
    const save = (body: Dict) => as(PLATFORM_ADMIN).put<Dict>('/api/call-center/admin/platform', body);
    const big = await save({ max_callback_requests_per_month: 9_000_000_000 });
    expect([big.status, big.body.fields]).toEqual([400, [{ field: 'max_callback_requests_per_month', code: 'too_big', limit: 2_147_483_647 }]]);
    const minus = await save({ max_queue_size_per_workspace: -1 });
    expect([minus.status, minus.body.fields]).toEqual([400, [{ field: 'max_queue_size_per_workspace', code: 'too_small', limit: 0 }]]);
  });
});

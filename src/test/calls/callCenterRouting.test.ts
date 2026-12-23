/**
 * Whom a call-centre call goes to, through the real routes, router and
 * ticker step:
 *
 *   - "Round robin" takes turns, for a call without a department too.
 *
 * The database is ../callWidget/fakeDb.ts (filters applied for real, no
 * ordering: queue entries are kept newest first here, as the one ordered
 * read of them asks); push is recorded, never sent; LiveKit is a provider
 * whose rooms are local. callCenterRouting.pg.test.ts runs the same flows on
 * PostgreSQL.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
type Dict = Record<string, unknown>;

const h = vi.hoisted(() => ({
  rung: [] as Array<{ token: string; data: Record<string, string> }>,
  closed: [] as string[],
  /** Runs once, when the next request reads the caller's role (after it read the call). */
  onRoleRead: null as (() => void) | null,
}));

const client = {
  from: (table: string) => fakeClient.from(table),
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === 'get_workspace_role') {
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
  sendFcmData: async (msg: { token: string; data: Record<string, string> }) => { h.rung.push(msg); return { ok: true }; },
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
    createRoom: async (_c: unknown, input: { callSessionId: string }) => ({ providerRoomId: `room-${input.callSessionId}` }),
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
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => false }));

const WS = '22222222-2222-4222-8222-222222222222';
const ANN = '00000000-0000-4000-8000-00000000000a';
const BOB = '00000000-0000-4000-8000-00000000000b';
const CAN = '00000000-0000-4000-8000-00000000000c';
const LEAD = '00000000-0000-4000-8000-00000000000d';
const DEPT = 'dddddddd-0000-4000-8000-000000000001';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const routing = await import('../../../server/services/callCenter/routing.js');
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
  h.rung.length = 0; h.closed.length = 0; h.onRoleRead = null;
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

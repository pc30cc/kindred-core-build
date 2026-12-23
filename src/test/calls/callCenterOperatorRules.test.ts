/**
 * What an operator may do to a call-centre call, through the real routes:
 *
 *   - recording follows every switch above it (Super Admin's Voice & Video
 *     and Call Center switches, the plan, the workspace's own two), whether
 *     it starts by itself on answer or from the button;
 *   - Decline is for a call nobody has answered yet;
 *   - starting and stopping a recording belongs to whoever holds the call.
 *
 * The database is ../callWidget/fakeDb.ts (filters applied for real); LiveKit
 * is a provider whose rooms, tokens and egress are local and recorded.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
type Dict = Record<string, unknown>;
type StartInput = { onStarted?: (h: { recordingId: string; status: string }) => Promise<void> };

const h = vi.hoisted(() => ({ closed: [] as string[], started: [] as string[], stopped: [] as string[], denied: new Set<string>() }));

/** Plan keys in `h.denied` are off; everything else is allowed without a limit. */
const planAnswer = (key: unknown) => (h.denied.has(String(key)) ? { allowed: false, reason: 'plan' } : { allowed: true, limit: -1 });
const client = {
  from: (table: string) => fakeClient.from(table),
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    if (fn === 'get_workspace_role') {
      const m = (db.workspace_members || []).find((r) => r.workspace_id === args._workspace_id && r.user_id === args._user_id);
      return { data: m ? m.role : null, error: null };
    }
    if (fn === 'check_workspace_entitlement') return { data: planAnswer(args._feature ?? args._feature_key ?? args._key), error: null };
    if (fn === 'check_module_access') return { data: planAnswer(args._module_key), error: null };
    if (fn === 'check_channel_access') return { data: { allowed: true }, error: null };
    return fakeClient.rpc(fn);
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/push/callRing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/push/callRing.js')>()),
  ringOperators: async () => {},
  cancelRing: async () => {},
}));
vi.mock('../../../server/services/calls/providerResolver.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../server/services/calls/providerResolver.js')>();
  const wrap = <P extends object>(p: P) => ({
    ...p,
    createRoom: async (_c: unknown, input: { callSessionId: string }) => ({ providerRoomId: `room-${input.callSessionId}` }),
    closeRoom: async (_c: unknown, room: string) => { h.closed.push(room); },
    startRecording: async (_c: unknown, room: string, input: StartInput) => {
      h.started.push(room);
      const handle = { recordingId: `EG_${room}`, status: 'recording' };
      await input.onStarted?.(handle);
      return handle;
    },
    stopRecording: async (_c: unknown, id: string) => { h.stopped.push(id); return { recordingId: id, status: 'stopping' }; },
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
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async (_c: unknown, userId: string) => userId === PLATFORM_ADMIN }));

const WS = '22222222-2222-4222-8222-222222222222';
const A = '00000000-0000-4000-8000-00000000000a';
const B = '00000000-0000-4000-8000-00000000000b';
const LEAD = '00000000-0000-4000-8000-00000000000c';
const PLATFORM_ADMIN = '00000000-0000-4000-8000-0000000000ff';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };

const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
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
/** A widget call waiting in the line, as `calls/request` makes it. */
function waitingCall(extra: Row = {}): string {
  const id = `c0ffee00-0000-4000-8000-${String(++seq).padStart(12, '0')}`;
  db.call_sessions.push({
    id, workspace_id: WS, entry_source: 'call_widget', state: 'pending', call_type: 'audio', provider: 'livekit', provider_room_id: null,
    assigned_agent_id: null, department_id: null, recording_enabled: false, recording_state: 'disabled', started_at: null,
    connected_at: null, ended_at: null, end_reason: null, duration_seconds: null, created_at: new Date().toISOString(),
    updated_at: `v-${id}`, metadata: { call_center: true }, ...extra,
  });
  db.call_queue_entries.push({ id: `qe-${id}`, workspace_id: WS, entry_source: 'call_widget', channel: 'audio', state: 'queued', call_session_id: id });
  return id;
}
const callRow = (id: string) => db.call_sessions.find((r) => r.id === id)!;
const post = (user: string, id: string, path: string) => as(user).post<Dict>(`/api/call-center/calls/${id}/${path}?workspaceId=${WS}`, {});
/** The recorder starts after the accept's answer: let it finish. */
const settle = () => new Promise((r) => setTimeout(r, 30));

function controlPlane(value: Row) {
  db.app_runtime_config = [
    { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit', ...value } },
    { key: 'call_livekit_config', value: {
      enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: true,
      recording_storage: { vendor: 's3', bucket: 'b', region: 'r', access_key: 'ak', secret_key: 'sk' },
    } },
  ];
  invalidateCallControlPlaneCache();
}
function workspaceSwitch(on: boolean) {
  db.workspace_provider_settings = [{ workspace_id: WS, provider_type: 'call', enabled: true, config: { call_recording_enabled: on } }];
}

beforeEach(() => {
  h.closed.length = 0; h.started.length = 0; h.stopped.length = 0; h.denied.clear();
  db.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, call_recording_enabled: true }];
  controlPlane({ call_recording_enabled_global: true });
  workspaceSwitch(true);
  db.call_center_settings = [{ id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', recording_enabled: true, recording_consent_required: false, routing_mode: 'broadcast' }];
  db.workspace_members = [
    { workspace_id: WS, user_id: A, role: 'agent' },
    { workspace_id: WS, user_id: B, role: 'agent' },
    { workspace_id: WS, user_id: LEAD, role: 'team_lead' },
  ];
  db.call_center_agent_presence = [A, B, LEAD].map((user_id) => ({ workspace_id: WS, user_id, status: 'available', active_call_count: 0, last_seen_at: null }));
  db.profiles = [{ id: A, full_name: 'Sara' }, { id: B, full_name: 'Reza' }, { id: LEAD, full_name: 'Lead' }];
  db.call_sessions = [];
  db.call_queue_entries = [];
  db.call_events = [];
  db.call_recordings = [];
  invalidatePlatformCallCenterCache();
  invalidateLiveKitConfigCache();
  clearEntitlementCache();
});

describe('recording follows every switch above it', () => {
  it('every switch on: answering starts it', async () => {
    const id = waitingCall();
    expect((await post(A, id, 'accept')).status).toBe(200);
    await settle();
    expect(h.started).toEqual([`room-${id}`]);
    expect(callRow(id).recording_state).toBe('recording');
  });

  const off: Array<[string, () => void]> = [
    ['the platform\'s Voice & Video recording switch', () => controlPlane({ call_recording_enabled_global: false })],
    ['the workspace\'s Voice & Video recording switch', () => workspaceSwitch(false)],
  ];
  for (const [name, turnOff] of off) {
    it(`${name} off: answering records nothing, the button says recording is off, and the page says which switch`, async () => {
      turnOff();
      const id = waitingCall();
      expect((await post(A, id, 'accept')).status).toBe(200);
      await settle();
      expect(h.started).toEqual([]);
      expect(callRow(id).recording_state).toBe('disabled');

      // The plan has recording: this is a switch, not an upgrade.
      const start = await post(A, id, 'recording/start');
      expect(start.status).toBe(409);
      expect(start.body).toEqual({ error: 'recording_disabled' });
      expect(h.started).toEqual([]);

      const settings = await as(LEAD).get<{ recording: Dict }>(`/api/call-center/settings?workspaceId=${WS}`);
      expect(settings.body.recording).toMatchObject({
        effective_enabled: false, enabled_by_platform: true, enabled_by_plan: true, enabled_by_workspace: true,
        enabled_by_channels: false, reason: 'channel_disabled',
      });
    });
  }

  it('a plan without calls or without recording: nothing starts, and the button offers the upgrade', async () => {
    for (const key of ['voice_video', 'call_recording']) {
      h.denied.clear(); h.denied.add(key);
      clearEntitlementCache();
      const id = waitingCall();
      expect((await post(A, id, 'accept')).status, key).toBe(200);
      await settle();
      expect(h.started, key).toEqual([]);
      const start = await post(A, id, 'recording/start');
      expect(start.status, key).toBe(403);
      expect(start.body, key).toMatchObject({ error: 'plan_forbidden', capability: 'call_recording' });
    }
  });
});

describe('Decline is for a call nobody has answered', () => {
  it('a call in progress is not declined, by its operator or an elevated colleague: it goes on, and End ends it', async () => {
    const id = waitingCall();
    expect((await post(A, id, 'accept')).status).toBe(200);
    callRow(id).connected_at = new Date(Date.now() - 45 * 60_000).toISOString();
    for (const user of [LEAD, A]) {
      const r = await post(user, id, 'reject');
      expect(r.status, user).toBe(409);
      expect(r.body.error, user).toBe('call_already_accepted');
    }
    expect(callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: A, ended_at: null });
    expect(db.call_queue_entries.find((q) => q.call_session_id === id)!.state).toBe('accepted');
    expect(h.closed).toEqual([]);

    expect((await post(A, id, 'end')).status).toBe(200);
    expect(callRow(id)).toMatchObject({ state: 'ended', duration_seconds: 45 * 60 });
    expect(h.closed).toEqual([`room-${id}`]);
  });

  it('answered, the visitor not in it yet: still not declined', async () => {
    const id = waitingCall();
    expect((await post(A, id, 'accept')).status).toBe(200);
    expect((await post(LEAD, id, 'reject')).status).toBe(409);
    expect(callRow(id).state).toBe('active');
  });

  it('a waiting call is declined as before, and a room it already had is closed', async () => {
    const id = waitingCall();
    expect((await post(LEAD, id, 'reject')).status).toBe(200);
    expect(callRow(id)).toMatchObject({ state: 'cancelled', ended_by: 'operator' });
    expect(h.closed).toEqual([]);
    const roomed = waitingCall({ provider_room_id: 'room-early' });
    expect((await post(LEAD, roomed, 'reject')).status).toBe(200);
    expect(h.closed).toEqual(['room-early']);
  });
});

describe('a recording is started and stopped by whoever holds the call', () => {
  beforeEach(() => {
    // Nothing starts by itself: the button only.
    db.call_center_settings[0].recording_consent_required = true;
  });
  /** A call [user] answered, whose visitor agreed to be recorded. */
  async function heldBy(user: string): Promise<string> {
    const id = waitingCall();
    expect((await post(user, id, 'accept')).status).toBe(200);
    await settle();
    callRow(id).metadata = { call_center: true, recording: { consent_given: true } };
    return id;
  }

  it('another agent neither starts nor stops it', async () => {
    const id = await heldBy(A);
    const start = await post(B, id, 'recording/start');
    expect(start.status).toBe(403);
    expect(start.body.error).toBe('call_assigned_to_another_operator');
    expect(h.started).toEqual([]);

    expect((await post(A, id, 'recording/start')).status).toBe(200);
    expect(h.started).toEqual([`room-${id}`]);
    const stop = await post(B, id, 'recording/stop');
    expect(stop.status).toBe(403);
    expect(stop.body.error).toBe('call_assigned_to_another_operator');
    expect(h.stopped).toEqual([]);
    expect(callRow(id).recording_state).toBe('recording');
    expect((await post(A, id, 'recording/stop')).status).toBe(200);
    expect(h.stopped).toEqual([`EG_room-${id}`]);
  });

  it('a team lead and a platform admin may; a call that is not here is not found', async () => {
    const id = await heldBy(A);
    expect((await post(LEAD, id, 'recording/start')).status).toBe(200);
    expect((await post(PLATFORM_ADMIN, id, 'recording/stop')).status).toBe(200);
    const missing = await post(A, 'c0ffee00-0000-4000-8000-ffffffffffff', 'recording/start');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBe('not_found');
  });
});

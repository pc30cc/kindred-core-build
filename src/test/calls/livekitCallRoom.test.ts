/**
 * One room, one call: LiveKit sends a room's metadata back with every event,
 * so what that metadata says of the call is the server's alone, and an event
 * moves a call only when its room is that call's. And one recording at a
 * time: a start claims the call's recording_state before LiveKit is asked.
 *
 * The real routers, provider and webhook over ../callWidget/fakeDb.ts; only
 * LiveKit's own HTTP call (twirp) is replaced.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

type Row = Record<string, unknown>;
type TwirpCall = { service: string; method: string; body: Row };

const h = vi.hoisted(() => ({
  twirp: [] as Array<{ service: string; method: string; body: Record<string, unknown> }>,
  /** Runs inside LiveKit's StartRoomCompositeEgress, before it answers. */
  whileStarting: null as null | (() => Promise<void>),
  startFails: false,
  roomFails: false,
  /** The write that stores the room on its call fails, as the data layer tells it: an `error`, no throw. */
  roomNotStored: false,
  stopCode: null as string | null,
  egress: 0,
}));

const client = {
  from: (table: string) => {
    const query = fakeClient.from(table);
    const update = query.update;
    query.update = (patch) => {
      if (!h.roomNotStored || !('provider_room_id' in patch)) return update(patch);
      return { eq: async () => ({ data: null, error: { message: 'connection lost' } }) } as never;
    };
    return query;
  },
  rpc: async (fn: string) => {
    if (fn === 'get_workspace_role') return { data: 'agent', error: null };
    if (fn === 'acquire_owner_write_lease') return { data: { ok: true, lease_id: 'l1', lease_token: 't1' }, error: null };
    if (fn === 'release_owner_write_lease') return { data: { ok: true }, error: null };
    return fakeClient.rpc(fn);
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/calls/livekitTwirp.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../../server/services/calls/livekitTwirp.js')>();
  return {
    ...real,
    twirp: async (call: TwirpCall) => {
      h.twirp.push({ service: call.service, method: call.method, body: call.body });
      if (call.method === 'CreateRoom' && h.roomFails) throw new real.LiveKitTwirpError('unavailable', 'no node', 503);
      if (call.method === 'StartRoomCompositeEgress') {
        await h.whileStarting?.();
        if (h.startFails) throw new real.LiveKitTwirpError('unavailable', 'no egress worker', 503);
        return { egress_id: `EG_${++h.egress}`, status: 'EGRESS_ACTIVE' };
      }
      if (call.method === 'StopEgress' && h.stopCode) throw new real.LiveKitTwirpError(h.stopCode, h.stopCode, 404);
      return {};
    },
  };
});
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'agent' }),
}));
vi.mock('../../../server/services/calls/entitlementComposer.js', () => ({
  loadEffectiveCallEntitlements: async () => ({ voice_enabled: true, video_enabled: true, recording_enabled: true, plan: {}, runtime: {} }),
}));
vi.mock('../../../server/services/calls/monthlyMinutesLimit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/monthlyMinutesLimit.js')>()),
  checkPlanMonthlyMinutesCeiling: async () => ({ allowed: true, limit: -1 }),
}));
vi.mock('../../../server/services/calls/concurrencyLimit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/concurrencyLimit.js')>()),
  checkPlanConcurrencyCeiling: async () => ({ allowed: true, limit: -1 }),
  insertCallSessionWithinCeiling: async (_sb: unknown, row: Row) => {
    const call = { ...row, id: NEW_CALL, provider_room_id: null, entry_source: 'chat' };
    db.call_sessions.push(call);
    return { verdict: 'created', call };
  },
}));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {} }));

const WS = '22222222-2222-4222-8222-222222222222';
const OTHER_WS = '99999999-9999-4999-8999-999999999999';
const NEW_CALL = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER_CALL = 'bbbbbbbb-0000-4000-8000-000000000002';
const CHAT = 'dddddddd-0000-4000-8000-000000000004';
const OTHER_CHAT = 'eeeeeeee-0000-4000-8000-000000000005';
const A = '00000000-0000-4000-8000-00000000000a';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };

const { callsRouter } = await import('../../../server/routes/calls.js');
const { applyEvent } = await import('../../../server/routes/livekitWebhook.js');
const { livekitProvider, livekitRoomName } = await import('../../../server/services/calls/providers/livekitProvider.js');
const { invalidateLiveKitConfigCache } = await import('../../../server/services/calls/livekitConfig.js');

const api = startTestServer('/api/calls', callsRouter, CONFIG, { authUserId: A });
afterAll(() => api.close());

const callOf = (id: string) => db.call_sessions.find((r) => r.id === id)!;
const sent = (method: string) => h.twirp.filter((t) => t.method === method);
const roomOf = (call: TwirpCall) => ({ name: call.body.name as string, metadata: call.body.metadata as string });
const live = (id: string, workspace: string, extra: Row = {}): Row => ({
  id, workspace_id: workspace, provider: 'livekit', provider_room_id: livekitRoomName(workspace, id), call_type: 'audio',
  context_type: 'internal', context_id: null, entry_source: 'chat', state: 'ringing', recording_enabled: false, recording_state: 'disabled',
  connected_at: null, started_at: null, ended_at: null, metadata: {}, updated_at: 't0', ...extra,
});

beforeEach(() => {
  h.twirp.length = 0; h.whileStarting = null; h.startFails = false; h.roomFails = false; h.roomNotStored = false; h.stopCode = null; h.egress = 0;
  invalidateLiveKitConfigCache();
  db.workspace_members = [WS, OTHER_WS].map((workspace_id) => ({ workspace_id, user_id: A, role: 'agent' }));
  db.app_runtime_config = [
    { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit' } },
    { key: 'call_livekit_config', value: {
      enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: true,
      recording_storage: { bucket: 'b', access_key: 'k', secret_key: 's' },
    } },
  ];
  db.workspace_provider_settings = [{ workspace_id: WS, provider_type: 'call', enabled: true, config: { allow_recording: true } }];
  db.conversations = [{ id: CHAT, workspace_id: WS }, { id: OTHER_CHAT, workspace_id: OTHER_WS }];
  db.call_sessions = [];
  db.call_events = [];
  db.call_participants = [];
  db.call_recordings = [];
  db.call_queue_entries = [];
  db.operator_call_availability = [];
});

describe('the room a call is made in', () => {
  const create = (metadata: Row) => api.post('/api/calls/create', {
    workspace_id: WS, call_type: 'audio', context_type: 'conversation', context_id: CHAT, metadata,
  });

  it('says whose call it is with the server\'s own ids, whatever metadata the caller sends', async () => {
    const res = await create({ order: 'A-17', workspace_id: OTHER_WS, call_session_id: OTHER_CALL, call_type: 'video', recording_enabled: true });
    expect(res.status).toBe(200);
    expect(JSON.parse(roomOf(sent('CreateRoom')[0] as TwirpCall).metadata)).toEqual({
      order: 'A-17', workspace_id: WS, call_session_id: NEW_CALL, call_type: 'audio', recording_enabled: false,
    });
    expect(callOf(NEW_CALL).metadata).toEqual({ order: 'A-17' });
  });

  it('createRoom keeps its own keys last for every caller', async () => {
    await livekitProvider.createRoom(CONFIG as never, {
      workspaceId: WS, callSessionId: NEW_CALL, callType: 'audio', maxParticipants: 2, recordingEnabled: false,
      metadata: { call_session_id: OTHER_CALL, note: 'x' },
    });
    expect(JSON.parse(roomOf(sent('CreateRoom')[0] as TwirpCall).metadata)).toMatchObject({ call_session_id: NEW_CALL, workspace_id: WS, note: 'x' });
  });

  it('createRoom tells a LiveKit that does not answer from one that refuses', async () => {
    const { CallProviderUnreachableError } = await import('../../../server/services/calls/providers/types.js');
    h.roomFails = true;
    await expect(livekitProvider.createRoom(CONFIG as never, {
      workspaceId: WS, callSessionId: NEW_CALL, callType: 'audio', maxParticipants: 2, recordingEnabled: false,
    })).rejects.toBeInstanceOf(CallProviderUnreachableError);
  });

  it('a recording id the caller sends is no recording of the call', async () => {
    await create({ recording: { recording_id: 'EG_someone_elses' } });
    const res = await api.post(`/api/calls/${NEW_CALL}/recording/stop`, { recording_id: 'EG_someone_elses' });
    expect(res.status).toBe(404);
    expect(sent('StopEgress')).toHaveLength(0);
  });
});

describe('a call made for a chat (POST /api/calls/create)', () => {
  const create = (context_id: string) => api.post<Row>('/api/calls/create', {
    workspace_id: WS, call_type: 'audio', context_type: 'conversation', context_id,
  });

  it.each([['of another workspace', OTHER_CHAT], ['that is not there', 'eeeeeeee-0000-4000-8000-0000000000ff']])(
    'a chat %s has no call: nothing is made', async (_name, chat) => {
      expect(await create(chat)).toMatchObject({ status: 404, body: { error: 'conversation_not_found' } });
      expect(db.call_sessions).toEqual([]);
      expect(h.twirp).toEqual([]);
    });

  it('whose room could not be made is over: it does not wait among the workspace\'s live calls', async () => {
    h.roomFails = true;
    expect(await create(CHAT)).toMatchObject({ status: 503, body: { error: 'provider_not_ready' } });
    expect(callOf(NEW_CALL)).toMatchObject({ state: 'failed', end_reason: 'failed', ended_by: 'system', ended_at: expect.any(String) });
  });

  it('whose room could not be stored on it is over too: nobody could join it', async () => {
    h.roomNotStored = true;
    expect((await create(CHAT)).status).toBe(500);
    expect(callOf(NEW_CALL).state).toBe('failed');
  });
});

describe('an event moves the call whose room it names', () => {
  const event = (name: string, room: Row, extra: Row = {}) => applyEvent(CONFIG as never, {
    event: name, id: `ev-${name}`, room, ...extra,
  } as never);
  const events = async (room: Row) => {
    await event('room_started', room);
    await event('participant_joined', room, { participant: { identity: 'visitor:v1' } });
    await event('room_finished', room);
  };

  it('a room whose metadata names another call moves its own', async () => {
    db.call_sessions = [live(NEW_CALL, WS), live(OTHER_CALL, OTHER_WS)];
    await events({ name: livekitRoomName(WS, NEW_CALL), metadata: JSON.stringify({ workspace_id: OTHER_WS, call_session_id: OTHER_CALL }) });
    expect(callOf(NEW_CALL)).toMatchObject({ state: 'ended', connected_at: expect.any(String) });
    expect(callOf(OTHER_CALL)).toMatchObject({ state: 'ringing', connected_at: null, ended_at: null });
    expect(db.call_participants.map((p) => p.call_session_id)).toEqual([NEW_CALL]);
  });

  it('a room of no call moves none, whatever its metadata says', async () => {
    db.call_sessions = [live(OTHER_CALL, OTHER_WS)];
    const answer = await event('room_finished', { name: 'gs_unknown', metadata: JSON.stringify({ call_session_id: OTHER_CALL }) });
    expect(answer).toEqual({ applied: false, reason: 'session_not_found' });
    expect(callOf(OTHER_CALL).state).toBe('ringing');
  });

  it('before its room is stored on it, a call is found by its id and its own room only', async () => {
    db.call_sessions = [live(NEW_CALL, WS, { provider_room_id: null })];
    const metadata = JSON.stringify({ call_session_id: NEW_CALL });
    expect(await event('room_started', { name: 'gs_another', metadata })).toEqual({ applied: false, reason: 'session_not_found' });
    expect(await event('room_started', { name: livekitRoomName(WS, NEW_CALL), metadata })).toEqual({ applied: true });
    expect(callOf(NEW_CALL).state).toBe('active');
  });
});

describe('an operator is in the call they took last', () => {
  const OLD = NEW_CALL;
  const NEWER = OTHER_CALL;
  const roomOfCall = (id: string) => ({ name: livekitRoomName(WS, id), metadata: JSON.stringify({ call_session_id: id }) });
  const ends: Array<[string, (id: string) => Promise<unknown>]> = [
    ['its room closes', (id) => applyEvent(CONFIG as never, { event: 'room_finished', id: `rf-${id}`, room: roomOfCall(id) } as never)],
    ['the operator leaves its room', (id) => applyEvent(CONFIG as never, {
      event: 'participant_left', id: `pl-${id}`, room: roomOfCall(id), participant: { identity: `operator:${A}` },
    } as never)],
    ['it is ended from the panel', (id) => api.post(`/api/calls/${id}/end`, {})],
    ['it is refused from the panel', (id) => api.post(`/api/calls/${id}/reject`, {})],
  ];
  const marker = () => db.operator_call_availability[0];
  beforeEach(() => {
    db.call_sessions = [live(OLD, WS, { state: 'active' }), live(NEWER, WS, { state: 'active' })];
    db.call_participants = [OLD, NEWER].map((call_session_id) => ({
      call_session_id, participant_type: 'operator', participant_id: A, provider_participant_id: `operator:${A}`,
    }));
    db.operator_call_availability = [{ workspace_id: WS, user_id: A, status: 'busy', in_call: true, active_call_session_id: NEWER }];
  });

  it.each(ends)('an earlier call leaves their marker alone when %s; the call they are in takes it off', async (_name, end) => {
    await end(OLD);
    await new Promise((r) => setTimeout(r, 0));
    expect(marker()).toMatchObject({ in_call: true, active_call_session_id: NEWER });
    await end(NEWER);
    await vi.waitFor(() => expect(marker()).toMatchObject({ in_call: false, active_call_session_id: null }));
  });
});

describe('a call refused from the panel (POST /api/calls/:id/reject)', () => {
  it('leaves the line with it; another call\'s place stays', async () => {
    db.call_sessions = [live(NEW_CALL, WS), live(OTHER_CALL, WS)];
    db.call_queue_entries = [NEW_CALL, OTHER_CALL].map((call_session_id) => ({ id: `q-${call_session_id}`, workspace_id: WS, call_session_id, state: 'queued' }));
    expect((await api.post(`/api/calls/${NEW_CALL}/reject`, {})).status).toBe(200);
    expect(callOf(NEW_CALL).state).toBe('ended');
    expect(db.call_queue_entries.map((e) => e.state)).toEqual(['cancelled', 'queued']);
  });
});

describe('one recording at a time (POST /api/calls/:id/recording/start)', () => {
  const start = (id = NEW_CALL) => api.post<Row>(`/api/calls/${id}/recording/start`, {});
  const stop = (recordingId: string) => api.post<Row>(`/api/calls/${NEW_CALL}/recording/stop`, { recording_id: recordingId });

  it('a start asked while another is on its way answers with it, and LiveKit is asked once', async () => {
    db.call_sessions = [live(NEW_CALL, WS, { state: 'active' })];
    let second: { status: number; body: Row } | null = null;
    h.whileStarting = async () => { h.whileStarting = null; second = await start(); };
    const first = await start();
    expect(first).toMatchObject({ status: 200, body: { recording_id: 'EG_1', status: 'recording' } });
    expect(second).toMatchObject({ status: 200, body: { recording_id: null, status: 'pending', idempotent: true } });
    expect(sent('StartRoomCompositeEgress')).toHaveLength(1);
    // Once it runs, its id is known.
    expect((await start()).body).toEqual({ recording_id: 'EG_1', status: 'recording', idempotent: true });
  });

  it('while a stopped recording is being saved a start waits (409)', async () => {
    db.call_sessions = [live(NEW_CALL, WS, { state: 'active' })];
    await start();
    await stop('EG_1');
    expect(callOf(NEW_CALL).recording_state).toBe('finalizing');
    expect(await start()).toMatchObject({ status: 409, body: { error: 'recording_finalizing' } });
  });

  it.each(['disabled', 'failed', 'available'])('starts from %s; the earlier recording\'s id is not taken for the new one\'s', async (state) => {
    db.call_sessions = [live(NEW_CALL, WS, { state: 'active', recording_state: state, metadata: { note: 'n', recording: { recording_id: 'EG_old' } } })];
    let meanwhile: Row | null = null;
    h.whileStarting = async () => { h.whileStarting = null; meanwhile = (await start()).body; };
    expect((await start()).body).toEqual({ recording_id: 'EG_1', status: 'recording' });
    expect(meanwhile).toEqual({ recording_id: null, status: 'pending', idempotent: true });
    expect(callOf(NEW_CALL)).toMatchObject({ recording_state: 'recording', metadata: { note: 'n', recording: { recording_id: 'EG_1' } } });
  });

  it('a start LiveKit refuses gives its claim back, and the next one may start', async () => {
    db.call_sessions = [live(NEW_CALL, WS, { state: 'active' })];
    h.startFails = true;
    expect((await start()).status).toBeGreaterThanOrEqual(400);
    expect(callOf(NEW_CALL).recording_state).toBe('failed');
    h.startFails = false;
    expect((await start()).status).toBe(200);
  });

  it('a call created with recording asked for is not recorded until a start', async () => {
    await api.post('/api/calls/create', { workspace_id: WS, call_type: 'audio', context_type: 'conversation', context_id: CHAT, recording_enabled: true });
    expect(callOf(NEW_CALL)).toMatchObject({ recording_enabled: true, recording_state: 'disabled' });
    expect((await start()).body).toEqual({ recording_id: 'EG_1', status: 'recording' });
  });

  it('a stop does not undo an end LiveKit told already, nor wait for one it no longer has', async () => {
    db.call_sessions = [live(NEW_CALL, WS, { state: 'active', recording_state: 'available', metadata: { recording: { recording_id: 'EG_1' } } })];
    await stop('EG_1');
    expect(callOf(NEW_CALL).recording_state).toBe('available');
    callOf(NEW_CALL).recording_state = 'recording';
    h.stopCode = 'not_found';
    await stop('EG_1');
    expect(callOf(NEW_CALL).recording_state).toBe('available');
  });
});

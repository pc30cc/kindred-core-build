/**
 * Calls with a screen in them, for the server's tests of sharing
 * (docs/visitor-widget/P7.md §6): the database is ../callWidget/fakeDb.ts,
 * its answers copies as a real client's are, and LiveKit keeps its rooms in
 * memory. Services, provider, webhook and routes are the real ones. A test
 * file puts these in their place, before it imports any of the server:
 *
 *   vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
 *   vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
 *   vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
 *
 * Nothing of the server is imported here before a test asks for it: the
 * replaced modules would wait for this one, and it for them.
 */
import jwt from 'jsonwebtoken';
import { db, fakeClient, type FakeQuery, type Row } from '../callWidget/fakeDb';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';
import { allowAllRpc } from '../widget/widgetConfigFakeDb';

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-screen-share';
process.env.WIDGET_VISITOR_SECRET ||= 'test-visitor-secret-screen-share';

export { db } from '../callWidget/fakeDb';
export type { Row } from '../callWidget/fakeDb';

export const WS = '22222222-2222-4222-8222-222222222222';
export const OTHER_WS = '33333333-3333-4333-8333-333333333333';
/** Three who take calls, one who does not, and one of another workspace. */
export const ANN = '00000000-0000-4000-8000-00000000000a';
export const BOB = '00000000-0000-4000-8000-00000000000b';
export const LEAD = '00000000-0000-4000-8000-00000000000c';
export const VIEWER = '00000000-0000-4000-8000-00000000000d';
export const STRANGER = '00000000-0000-4000-8000-00000000000e';
export const VISITOR = '66666666-6666-4666-8666-666666666666';
export const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
export const config = CONFIG as never;

// ─── The database ─────────────────────────────────────────────────────────

const OVER = ['ended', 'failed', 'cancelled', 'missed'];
const failed = (message: string, code = '08006') => ({ data: null, error: { message, code } });

export const world = {
  /** What the plan's own read of sharing answers, and whether it has recording. */
  plan: 'yes' as 'yes' | 'no' | 'unreadable',
  planRecords: true,
  /** Tables whose every read and write fails. */
  down: new Set<string>(),
  /** The call_sessions of before migration 466: no `screen_share`, and naming it is an error. */
  before466: false,
  /** Each runs once: right before the next write of a call, and right after the next read of one. */
  beforeCallWrite: null as (() => void) | null,
  afterCallRead: null as (() => void) | null,
  callReads: 0,
};

let ticks = 0;
/** A call's row as PostgreSQL leaves it after a write: `updated_at` moves, and a call that is over shows nothing (466). */
function settled(row: Row): void {
  row.updated_at = new Date(Date.UTC(2026, 11, 1) + ++ticks).toISOString();
  if ('screen_share' in row && OVER.includes(String(row.state))) row.screen_share = null;
}

function from(table: string): FakeQuery {
  const q = fakeClient.from(table);
  const run = { then: q.then, maybeSingle: q.maybeSingle };
  let writes = false;
  let refused: ReturnType<typeof failed> | null = null;
  const naming = (column: unknown) => {
    if (table === 'call_sessions' && world.before466 && /\bscreen_share\b/.test(String(column))) refused = failed('column call_sessions.screen_share does not exist', '42703');
  };
  for (const op of ['eq', 'neq', 'is', 'not', 'in', 'select'] as const) {
    const real = q[op] as (...args: unknown[]) => FakeQuery;
    (q as unknown as Row)[op] = (...args: unknown[]) => { naming(args[0]); return real(...args); };
  }
  for (const op of ['update', 'insert', 'upsert', 'delete'] as const) {
    const real = q[op] as (...args: unknown[]) => FakeQuery;
    (q as unknown as Row)[op] = (payload?: Row) => { writes = true; Object.keys(payload ?? {}).forEach(naming); return real(payload); };
  }
  const answer = async (many: boolean): Promise<{ data: unknown; error: unknown }> => {
    if (world.down.has(table)) return failed('connection lost');
    if (refused) return refused;
    if (table === 'call_sessions' && writes) {
      const before = world.beforeCallWrite;
      world.beforeCallWrite = null;
      before?.();
    }
    const got = many ? await run.then((r) => r) : await run.maybeSingle();
    const rows = ([] as Row[]).concat(got.data ?? []);
    if (table === 'call_sessions' && writes) rows.forEach(settled);
    const copy = { ...got, data: got.data && structuredClone(got.data) };
    if (table === 'call_sessions' && !writes) {
      world.callReads += 1;
      const after = world.afterCallRead;
      world.afterCallRead = null;
      after?.();
    }
    return copy;
  };
  return Object.assign(q, {
    maybeSingle: () => answer(false),
    single: () => answer(false),
    then: ((ok, fail) => answer(true).then(ok as never, fail)) as FakeQuery['then'],
  });
}

export const client = {
  from,
  rpc: async (fn: string, args: Row = {}) => {
    if (fn === 'check_workspace_entitlement' && args._feature === 'call_screen_share') {
      if (world.plan === 'unreadable') return failed('timeout', '57014');
      if (world.plan === 'no') return { data: { allowed: false, plan: 'free', reason: 'feature_disabled' }, error: null };
    }
    if (fn === 'check_workspace_entitlement' && args._feature === 'call_recording' && !world.planRecords) {
      return { data: { allowed: false, plan: 'free', reason: 'feature_disabled' }, error: null };
    }
    if (fn === 'get_workspace_role') {
      const member = (db.workspace_members ?? []).find((m) => m.workspace_id === args._workspace_id && m.user_id === args._user_id);
      return { data: member?.role ?? null, error: null };
    }
    if (fn === 'has_role') return { data: false, error: null };
    // A new call within the plan's concurrency (migration 302), as the database completes the row.
    if (fn === 'call_session_create') {
      const call = chatCall({ provider_room_id: null, connected_at: null, entry_source: null, ...(args.p_row as Row) });
      return { data: { verdict: 'created', call: structuredClone(rowOf(call)) }, error: null };
    }
    if (fn === 'acquire_owner_write_lease') return { data: { ok: true, lease_id: 'l1', lease_token: 't1' }, error: null };
    if (fn === 'release_owner_write_lease') return { data: { ok: true }, error: null };
    return allowAllRpc(fn, args);
  },
};
export const supabaseModule = { getServiceClient: () => client };
export const supabaseJsModule = { createClient: () => client };

// ─── LiveKit ──────────────────────────────────────────────────────────────

export type Source = 'CAMERA' | 'MICROPHONE' | 'SCREEN_SHARE' | 'SCREEN_SHARE_AUDIO';
export interface Person {
  identity: string;
  sid: string;
  state: string | number;
  kind: string | number;
  attributes: Record<string, string>;
  hidden: boolean;
  /** What they may publish. */
  sources: Source[];
  tracks: Array<{ sid: string; source: string | number; muted: boolean }>;
}
type TwirpCall = { service: string; method: string; body: Row; room?: string; timeoutMs?: number };
type TwirpError = new (code: string, message: string, status: number) => Error;

export const livekit = {
  rooms: {} as Record<string, Person[]>,
  asked: [] as TwirpCall[],
  /** Methods that fail, each with LiveKit's code for it; and those that fail the next time only. */
  fails: {} as Record<string, string>,
  failsOnce: {} as Record<string, string>,
  /** Each runs once, inside that method, before it does anything. */
  during: {} as Record<string, () => unknown>,
  /** Runs once, when that method is done and its answer is on the way. */
  after: {} as Record<string, () => unknown>,
  /** One that leaves a published screen in the room when the right to it goes. */
  leavesScreens: false,
  egress: 0,
  /** The methods asked since the last reset, in order, without the body. */
  methods: () => livekit.asked.map((a) => a.method),
  of: (method: string) => livekit.asked.filter((a) => a.method === method),
};

const once = async (hooks: Record<string, () => unknown>, method: string) => {
  const hook = hooks[method];
  delete hooks[method];
  await hook?.();
};

export function livekitModule<T extends object>(real: T) {
  const { LiveKitTwirpError } = real as unknown as { LiveKitTwirpError: TwirpError };
  const refuse = (code: string): never => { throw new LiveKitTwirpError(code, `${code}: visitor:visitor:somebody`, code === 'not_found' ? 404 : 503); };
  const answer = (call: TwirpCall): unknown => {
    const room = livekit.rooms[String(call.body.room)];
    const one = room?.find((p) => p.identity === call.body.identity) ?? null;
    const told = (p: Person) => ({
      sid: p.sid, identity: p.identity, state: p.state, kind: p.kind, attributes: p.attributes,
      permission: { can_subscribe: true, can_publish: true, can_publish_data: true, can_publish_sources: p.sources, hidden: p.hidden },
      tracks: p.tracks.map((t) => ({ sid: t.sid, type: 'VIDEO', source: t.source, muted: t.muted })),
    });
    switch (call.method) {
      case 'ListParticipants':
        return room ? { participants: room.map(told) } : refuse('not_found');
      case 'GetParticipant':
        return one ? told(one) : refuse('not_found');
      case 'UpdateParticipant': {
        // As LiveKit 1.8.4 says it (measured): nobody answers for somebody who is not there.
        if (!one) return refuse('unavailable');
        one.sources = (call.body.permission as { can_publish_sources: Source[] }).can_publish_sources;
        if (!livekit.leavesScreens) one.tracks = one.tracks.filter((t) => one.sources.includes(t.source as Source));
        return told(one);
      }
      case 'MutePublishedTrack': {
        if (!one) return refuse('unavailable');
        const track = one.tracks.find((t) => t.sid === call.body.track_sid);
        if (!track) return refuse('not_found');
        track.muted = call.body.muted === true;
        return { track };
      }
      case 'RemoveParticipant':
        if (!one) return refuse('not_found');
        livekit.rooms[String(call.body.room)] = room.filter((p) => p !== one);
        return {};
      case 'StartRoomCompositeEgress':
        return { egress_id: `EG_${++livekit.egress}`, status: 'EGRESS_ACTIVE' };
      case 'CreateRoom':
        livekit.rooms[String(call.body.name)] ??= [];
        return {};
      case 'DeleteRoom':
        delete livekit.rooms[String(call.body.room)];
        return {};
      default:
        return {};
    }
  };
  return {
    ...real,
    twirp: async (call: TwirpCall) => {
      livekit.asked.push({ service: call.service, method: call.method, body: call.body, room: call.room, timeoutMs: call.timeoutMs });
      await once(livekit.during, call.method);
      const code = livekit.failsOnce[call.method] ?? livekit.fails[call.method];
      delete livekit.failsOnce[call.method];
      if (code) refuse(code);
      const said = structuredClone(answer(call));
      await once(livekit.after, call.method);
      return said;
    },
  };
}

// ─── Calls and who is in them ─────────────────────────────────────────────

let seq = 0;
/** Ids that differ from their first letters on: a room is named after its call's. */
const nextId = () => `${(++seq).toString(16).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const rowOf = (call: string) => db.call_sessions.find((r) => r.id === call)!;
export const roomOf = (call: string) => String(rowOf(call).provider_room_id);
export const shareOf = (call: string) => rowOf(call).screen_share as (Row & { id: string; sid: string; identity: string; state: string; at: string }) | null;
export const entryOf = (call: string) => db.call_queue_entries.find((r) => r.call_session_id === call)!;
export const people = (call: string) => livekit.rooms[roomOf(call)] ?? [];
export const personOf = (call: string, sid: string) => people(call).find((p) => p.sid === sid)!;
export const mayShow = (call: string) => people(call).filter((p) => p.sources.includes('SCREEN_SHARE')).map((p) => p.identity);
const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();

/** A running call of a chat; its room is there and empty. */
export function chatCall(extra: Row = {}): string {
  const id = nextId();
  const workspace = String(extra.workspace_id ?? WS);
  db.call_sessions.push({
    // The room as livekitProvider.ts names it: the webhook knows the call by it.
    id, workspace_id: WS, entry_source: 'chat', context_type: 'conversation', context_id: null, provider: 'livekit', provider_room_id: `gs_${workspace.slice(0, 8)}_${id.slice(0, 12)}`,
    call_type: 'video', state: 'active', recording_enabled: false, recording_state: 'disabled', metadata: {}, visitor_session_id: null,
    initiated_by: ANN, initiated_by_type: 'operator', assigned_agent_id: null, transfer_from_agent_id: null, transfer_to_agent_id: null, department_id: null,
    started_at: minutesAgo(5), connected_at: minutesAgo(5), created_at: minutesAgo(6), ended_at: null, end_reason: null, ended_by: null, duration_seconds: null,
    updated_at: minutesAgo(5), ...(world.before466 ? {} : { screen_share: null }), ...extra,
  });
  if (rowOf(id).provider_room_id) livekit.rooms[roomOf(id)] = [];
  return id;
}

/** A call of the call center, answered by ANN five minutes ago. */
export function deskCall(extra: Row = {}, entry: Row = {}): string {
  const id = chatCall({ entry_source: 'call_widget', context_type: 'internal', initiated_by: null, initiated_by_type: 'visitor', assigned_agent_id: ANN, metadata: { call_center: true }, ...extra });
  db.call_queue_entries.push({
    id: `entry-${id}`, workspace_id: WS, entry_source: 'call_widget', channel: 'video', state: 'accepted', priority: 100, call_session_id: id,
    assigned_agent_id: ANN, offered_to_user_id: ANN, accepted_at: minutesAgo(5), last_routing_at: minutesAgo(5), created_at: minutesAgo(6), metadata: {},
    get call_session() { return rowOf(id); }, ...entry,
  });
  return id;
}

export const VIEWS = { share_view: '1' };
export const STARTS = { share_view: '1', share_start: '1' };

/** Somebody comes into the call's room, on a page that knows sharing unless `one` says otherwise. The connection they had is gone, as LiveKit does. */
export function enter(call: string, identity: string, one: Partial<Person> = {}): string {
  const sid = `PA_${++seq}`;
  livekit.rooms[roomOf(call)] = [
    ...people(call).filter((p) => p.identity !== identity),
    { identity, sid, state: 'ACTIVE', kind: 'STANDARD', attributes: STARTS, hidden: false, sources: ['CAMERA', 'MICROPHONE'], tracks: [], ...one },
  ];
  return sid;
}
export const leave = (call: string, sid: string) => { livekit.rooms[roomOf(call)] = people(call).filter((p) => p.sid !== sid); };
/** Their screen is in the room now. */
export const publishScreen = (call: string, sid: string) => { personOf(call, sid).tracks.push({ sid: `TR_${++seq}`, source: 'SCREEN_SHARE', muted: false }); };

export const visitorOf = (call: string) => `visitor:visitor:${call}`;
/** A member's identity on this call, as the server itself writes it. */
export async function memberOf(call: string, user: string, type: 'operator' | 'admin' | 'internal' = 'operator'): Promise<string> {
  const { memberParticipantIdentity } = await import('../../../server/services/calls/operatorIdentity.js');
  return memberParticipantIdentity(config, call, type, user);
}

/** The visitor and ANN in the room, both on pages that know sharing. */
export async function bothIn(call: string, one: { visitor?: Partial<Person>; operator?: Partial<Person> } = {}) {
  return { visitor: enter(call, visitorOf(call), one.visitor), operator: enter(call, await memberOf(call, ANN), one.operator) };
}

export const VISITOR_ASKS = { side: 'visitor' } as const;
export const asks = (userId: string) => ({ side: 'operator', userId }) as const;
export const share = () => import('../../../server/services/calls/screenShare.js');

/** The visitor shows their screen: claimed as they do it, the picture in the room and, unless told not to, known to be. */
export async function shown(call: string, sid: string, { who = VISITOR_ASKS as { side: 'visitor' } | { side: 'operator'; userId: string }, live = true } = {}) {
  const view = await (await share()).claimShare(config, call, who, sid);
  if (typeof view === 'string') throw new Error(`the screen of ${sid} was refused: ${view}`);
  publishScreen(call, sid);
  if (live) rowOf(call).screen_share = { ...shareOf(call), state: 'live' };
  livekit.asked.length = 0;
  return shareOf(call)!;
}
/** The claim happened this long ago. */
export const aged = (call: string, ms: number) => { rowOf(call).screen_share = { ...shareOf(call), at: new Date(Date.now() - ms).toISOString() }; };

/** The history lines of a share, as they were written: [what, side of the actor, the rest]. */
export const toldOf = (call: string) => (db.call_events ?? [])
  .filter((e) => e.call_session_id === call && String(e.event_type).startsWith('screen_share_'))
  .map((e) => [e.event_type, e.actor_type, e.payload]);

// ─── Over HTTP ────────────────────────────────────────────────────────────

export const SHOP = 'https://shop.example';
/** `server/services/auth/sessions.js` in which a member's session is their own id (`Authorization: Bearer <id>`). */
export const sessionsModule = <T extends object>(real: T) => ({
  ...real,
  validateSessionToken: async (_config: unknown, token: string | undefined) => (token ? { sessionId: 's', userId: token, email: null } : null),
  renewMobileSessionIfDue: async () => undefined,
});
/** Modules that ring phones or tell other tabs: nobody listens here. */
export const silent = (real: unknown) => Object.fromEntries(
  Object.entries(real as object).map(([name, value]) => [name, typeof value === 'function' ? async () => undefined : value]),
);
export const as = (user: string) => ({ authorization: `Bearer ${user}` });

const servers: TestServer[] = [];
export const closeServers = () => servers.splice(0).forEach((s) => s.close());
export function serve(mount: string, router: Parameters<typeof startTestServer>[1], origin?: string): TestServer {
  const server = startTestServer(mount, router, CONFIG, { origin });
  servers.push(server);
  return server;
}
/** The operators' routes, and the two visitors' as their pages on the shop's site ask them. */
export async function openServers() {
  const [{ callsRouter }, { callCenterRouter }, { callWidgetRouter }, { widgetCallInvitationsRouter }] = await Promise.all([
    import('../../../server/routes/calls.js'),
    import('../../../server/routes/callCenter.js'),
    import('../../../server/routes/callWidget.js'),
    import('../../../server/routes/widgetCallInvitations.js'),
  ]);
  return {
    calls: serve('/api/calls', callsRouter),
    desk: serve('/api/call-center', callCenterRouter),
    callWidget: serve('/api/call-widget', callWidgetRouter, SHOP),
    chat: serve('/api/widget/call-invitations', widgetCallInvitationsRouter, SHOP),
  };
}

/** The headers of the chat's visitor: the page's session of this workspace and the signed visitor. */
export async function chatVisitor({ visitor = VISITOR, workspace = WS, origin = SHOP } = {}): Promise<Record<string, string>> {
  const [{ createSessionToken }, { issueVisitorCredential, VISITOR_CREDENTIAL_HEADER }] = await Promise.all([
    import('../../../server/services/widget/security.js'),
    import('../../../server/services/widget/visitorIdentity.js'),
  ]);
  const now = Math.floor(Date.now() / 1000);
  return { 'x-widget-token': createSessionToken(workspace, origin), [VISITOR_CREDENTIAL_HEADER]: issueVisitorCredential({ v: visitor, w: workspace, iat: now, exp: now + 3600 }) };
}
/** The headers of the call widget's visitor on their call's page. */
export async function widgetVisitor(call: string, origin = SHOP): Promise<Record<string, string>> {
  const { signWidgetSession } = await import('../../../server/services/callCenter/widgetSession.js');
  return { 'x-cc-session': signWidgetSession(config, { workspace_id: WS, public_key: 'cck_x', call_id: call, origin }) };
}
/** An invitation of ANN's in VISITOR's chat, for [call] once they joined it. */
export function invitation(call: string | null, extra: Row = {}): string {
  const [id, chat, session] = [nextId(), nextId(), nextId()];
  db.conversations.push({ id: chat, workspace_id: WS, visitor_session_id: session, contact_id: null, status: 'open', metadata: { visitor_id: VISITOR } });
  db.visitor_sessions.push({ id: session, workspace_id: WS, visitor_id: VISITOR });
  db.call_invitations.push({
    id, workspace_id: WS, conversation_id: chat, visitor_session_id: session, channel: 'video', status: call ? 'joined' : 'pending', call_session_id: call,
    created_by_user_id: ANN, expires_at: new Date(Date.now() + 60_000).toISOString(), system_message_id: null, ...extra,
  });
  if (call) Object.assign(rowOf(call), { context_id: chat, visitor_session_id: session });
  return id;
}

/** A participant's token as LiveKit reads it. */
export interface Claims { sub: string; name?: string; metadata?: string; attributes?: Record<string, string>; video: Row }
export const claimsOf = (token: unknown) => jwt.decode(String(token)) as unknown as Claims;

/** A token handed out: the route's whole answer, the call it is for, and whose it is. */
export interface Given { status: number; body: Row; text: string; call: string; side: 'visitor' | 'operator' }
/**
 * Every place where a client that knows sharing gets its token, each asked the
 * way that client does. [asked] is what it says of itself beside the rest.
 */
export function tokenDoors({ calls, desk, callWidget, chat }: Awaited<ReturnType<typeof openServers>>): Record<string, (asked?: Row) => Promise<Given>> {
  const operator = async (call: string, asked: Row) => ({ ...await calls.post(`/api/calls/${call}/token`, { participant_type: 'operator', ...asked }, as(ANN)), call, side: 'operator' as const });
  const accept = async (call: string, asked: Row) => ({ ...await desk.post(`/api/call-center/calls/${call}/accept`, { workspaceId: WS, ...asked }, as(ANN)), call, side: 'operator' as const });
  return {
    'an operator joining a chat\'s call': (asked = {}) => operator(chatCall(), asked),
    'an operator joining a call of the call center': (asked = {}) => operator(deskCall(), asked),
    'an operator who answers a call': (asked = {}) => accept(deskCall(
      { state: 'pending', connected_at: null, assigned_agent_id: null, provider_room_id: null },
      { state: 'queued', accepted_at: null, assigned_agent_id: null, offered_to_user_id: null },
    ), asked),
    'an operator whose console connects again': (asked = {}) => accept(deskCall(), asked),
    'an operator back in a call they handed over': (asked = {}) => accept(deskCall(
      { assigned_agent_id: BOB, transfer_from_agent_id: ANN },
      { state: 'offered', assigned_agent_id: BOB, offered_to_user_id: BOB },
    ), { takeover: false, ...asked }),
    'the chat\'s visitor': async (asked = {}) => {
      const answer = await chat.post(`/api/widget/call-invitations/${invitation(null)}/join`, { workspace_id: WS, ...asked }, await chatVisitor());
      return { ...answer, call: String(answer.body.call_id), side: 'visitor' };
    },
    'the call widget\'s visitor': async (asked = {}) => {
      const call = deskCall();
      return { ...await callWidget.post(`/api/call-widget/calls/${call}/join-token`, asked, await widgetVisitor(call)), call, side: 'visitor' };
    },
  };
}

// ─── Between two tests ────────────────────────────────────────────────────

/** The three switches, read anew. */
export async function switches(over: { platform?: boolean; plan?: typeof world.plan; workspace?: boolean } = {}): Promise<void> {
  world.plan = over.plan ?? 'yes';
  db.platform_call_center_settings[0].screen_share_enabled = over.platform ?? true;
  db.widget_settings[0].call_screen_share_enabled = over.workspace ?? true;
  const [{ invalidatePlatformCallCenterCache }, { __resetWidgetConfigCachesForTests }, { clearEntitlementCache }] = await Promise.all([
    import('../../../server/services/callCenter/settings.js'),
    import('../../../server/services/widget/configSnapshot.js'),
    import('../../../server/middleware/featureGating.js'),
  ]);
  invalidatePlatformCallCenterCache();
  __resetWidgetConfigCachesForTests();
  clearEntitlementCache();
}

/** The workspace records its call center's calls; with [consent] only those whose visitor agreed. */
export async function recordsCalls({ platform = true, workspace = true, consent = false } = {}): Promise<void> {
  db.platform_call_center_settings[0].call_recording_enabled = platform;
  Object.assign(db.call_center_settings[0], { recording_enabled: workspace, recording_consent_required: consent });
  await switches();
}

/** Everything as at the start: one workspace whose calls may show a screen, and no call. */
export async function freshWorld(): Promise<void> {
  Object.assign(world, { plan: 'yes', planRecords: true, before466: false, beforeCallWrite: null, afterCallRead: null, callReads: 0 });
  world.down.clear();
  Object.assign(livekit, { rooms: {}, fails: {}, failsOnce: {}, during: {}, after: {}, leavesScreens: false, egress: 0 });
  livekit.asked.length = 0;
  for (const table of Object.keys(db)) delete db[table];
  Object.assign(db, {
    app_runtime_config: [
      { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit', call_recording_enabled_global: true } },
      { key: 'call_livekit_config', value: {
        enabled: true, api_key: 'k', api_secret: 'secret-of-this-test', rtc_url: 'wss://lk.example', egress_enabled: true,
        recording_storage: { bucket: 'b', access_key: 'k', secret_key: 's' },
      } },
      { key: 'default_storage_provider', value: { provider: 'local' } },
    ],
    platform_settings: [{ region_mode: 'iran' }],
    platform_call_center_settings: [{
      singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true,
      call_recording_enabled: false, departments_enabled: false, queue_eta_seconds_per_position: 45, screen_share_enabled: true,
    }],
    workspaces: [WS, OTHER_WS].map((id) => ({ id, name: 'Shop' })),
    workspace_provider_settings: [{ workspace_id: WS, provider_type: 'call', enabled: true, config: { allow_recording: true, call_recording_enabled: true } }],
    widget_settings: [{ id: 'w1', workspace_id: WS, call_screen_share_enabled: true }],
    call_center_settings: [{
      id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], recording_enabled: false, recording_consent_required: false,
      routing_mode: 'broadcast', voice_enabled: true, video_enabled: true, offer_seconds: 20,
    }],
    workspace_members: [
      ...([[ANN, 'agent'], [BOB, 'agent'], [LEAD, 'team_lead'], [VIEWER, 'viewer']] as const).map(([user_id, role]) => ({ workspace_id: WS, user_id, role, suspended_at: null, created_at: '2026-01-01T00:00:00Z' })),
      { workspace_id: OTHER_WS, user_id: STRANGER, role: 'owner', suspended_at: null, created_at: '2026-01-01T00:00:00Z' },
    ],
    call_center_agent_presence: [ANN, BOB, LEAD].map((user_id) => ({ workspace_id: WS, user_id, status: 'available', active_call_count: 0, last_seen_at: new Date().toISOString() })),
    profiles: [{ id: ANN, full_name: 'Sara', email: 'sara@shop.example' }],
    call_sessions: [], call_queue_entries: [], call_events: [], call_participants: [], call_invitations: [], call_recordings: [],
    conversations: [], visitor_sessions: [], user_credentials: [], user_roles: [],
  });
  const [{ invalidateLiveKitConfigCache }, { invalidateCallControlPlaneCache }] = await Promise.all([
    import('../../../server/services/calls/livekitConfig.js'),
    import('../../../server/services/calls/controlPlane.js'),
  ]);
  invalidateLiveKitConfigCache();
  invalidateCallControlPlaneCache();
  await switches();
}

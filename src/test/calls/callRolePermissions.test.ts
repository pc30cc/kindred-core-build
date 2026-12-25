/**
 * Who may start, record and transfer calls, through the real routes: an
 * active member, in a role that works with calls, whose role the workspace
 * (Settings → Providers), else the platform (Super Admin → Voice & Video),
 * lets do it. A workspace that never opened the setting keeps what each role
 * could do, and the owner and admins always may.
 *
 * The database is ../callWidget/fakeDb.ts; the bearer token is the user's id.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient, type FakeQuery } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';
import type { Router } from 'express';

type Dict = Record<string, unknown>;
const h = vi.hoisted(() => ({ permissionsFail: false, invited: [] as string[], started: [] as string[], stopped: [] as string[] }));
const READ_FAILED = { data: null, error: { message: 'read failed' } };

const client = {
  from: (table: string): FakeQuery => {
    const q = fakeClient.from(table);
    if (table !== 'role_permissions' || !h.permissionsFail) return q;
    const failing = Object.assign(q, { then: (f: (v: unknown) => unknown) => Promise.resolve(READ_FAILED).then(f) });
    return failing as FakeQuery;
  },
  rpc: async (fn: string, args: Dict = {}) => {
    if (fn === 'get_workspace_role') return { data: roleOf(String(args._user_id)), error: null };
    if (/^check_/.test(fn)) return { data: { allowed: true, limit: -1 }, error: null };
    return fakeClient.rpc(fn);
  },
};
function roleOf(user: string): unknown {
  return (db.workspace_members || []).find((m) => m.user_id === user)?.role ?? null;
}
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async (_c: unknown, user: string) => user === PLATFORM_ADMIN }));
vi.mock('../../../server/services/billing/locks/state.js', () => ({ resolveLockState: async () => ({}) }));
vi.mock('../../../server/services/billing/locks/predicates.js', () => ({ isMemberLocked: () => false, isDepartmentLocked: () => false }));
vi.mock('../../../server/services/auth/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string | undefined) => (token ? { sessionId: 's', userId: token, email: null } : null),
  renewMobileSessionIfDue: async () => undefined,
}));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/calls/entitlementComposer.js', () => ({
  loadEffectiveCallEntitlements: async () => ({
    voice_enabled: true, video_enabled: true, recording_enabled: true, queue_enabled: true, callbacks_enabled: true, call_center_enabled: true,
    plan: { voice_video: true, call_recording: true }, runtime: {},
  }),
}));
vi.mock('../../../server/services/calls/concurrencyLimit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/concurrencyLimit.js')>()),
  checkPlanConcurrencyCeiling: async () => ({ allowed: true, limit: -1 }),
}));
vi.mock('../../../server/services/calls/monthlyMinutesLimit.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/monthlyMinutesLimit.js')>()),
  checkPlanMonthlyMinutesCeiling: async () => ({ allowed: true, limit: -1 }),
}));
vi.mock('../../../server/services/calls/invitations.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/invitations.js')>()),
  createInvitation: async (_c: unknown, input: { channel: string }) => { h.invited.push(input.channel); return { ok: true, invitation: { id: 'inv-1' } }; },
}));
vi.mock('../../../server/services/callCenter/recordingControl.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/callCenter/recordingControl.js')>()),
  startCallCenterRecording: async (_c: unknown, _w: string, id: string) => { h.started.push(id); return { recording_id: 'EG', status: 'recording' }; },
  stopCallCenterRecording: async (_c: unknown, _w: string, id: string) => { h.stopped.push(id); return { recording_id: 'EG', status: 'finalizing' }; },
}));
vi.mock('../../../server/services/callCenter/routing.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/callCenter/routing.js')>()),
  assignCallToAgent: async () => ({ ok: true }),
  transferCall: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/calls/callbacks.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/callbacks.js')>()),
  updateCallbackStatus: async () => ({ id: 'cb-1', status: 'completed' }),
}));

const WS = '22222222-2222-4222-8222-222222222222';
const CONV = '33333333-3333-4333-8333-333333333333';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PLATFORM_ADMIN = id(99);
const USERS = {
  owner: id(1), admin: id(2), team_lead: id(3), agent: id(4), support_agent: id(5), sales_agent: id(6), viewer: id(7), billing: id(8),
} as const;
type Role = keyof typeof USERS;
const ROLES = Object.keys(USERS) as Role[];
const OTHER = id(20);

const { callInvitationsRouter } = await import('../../../server/routes/callInvitations.js');
const { callsRouter } = await import('../../../server/routes/calls.js');
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const { callbacksRouter } = await import('../../../server/routes/callbacks.js');
const { workspaceCallsRouter } = await import('../../../server/routes/workspaceCalls.js');
const { adminCallsRouter } = await import('../../../server/routes/adminCalls.js');
const { invalidatePermissionCache, resolveRolePermissions, resolveUserCallPermissions } = await import('../../../server/services/calls/permissions.js');

const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'k' };
const mount = (path: string, r: Router) => startTestServer(path, r, CONFIG);
const servers = {
  invitations: mount('/i', callInvitationsRouter), calls: mount('/c', callsRouter), center: mount('/cc', callCenterRouter),
  callbacks: mount('/cb', callbacksRouter), workspace: mount('/w', workspaceCallsRouter), admin: mount('/a', adminCallsRouter),
};
afterAll(() => { for (const s of Object.values(servers)) s.close(); });
const as = (user: string) => ({ authorization: `Bearer ${user}` });

const invite = (user: string, channel = 'audio') =>
  servers.invitations.post<Dict>('/i/', { workspace_id: WS, conversation_id: CONV, channel }, as(user));
const create = (user: string, call_type = 'audio') =>
  servers.calls.post<Dict>('/c/create', { workspace_id: WS, context_type: 'conversation', context_id: CONV, call_type }, as(user));
const center = (user: string, path: string, body: Dict = {}) =>
  servers.center.post<Dict>(`/cc/calls/call-${user}/${path}?workspaceId=${WS}`, body, as(user));
const refusedForRole = (r: { status: number; body: Dict }) => r.status === 403 && r.body.error === 'call_permission_denied';

/** What a workspace (or, with null, the platform) set for a role. */
function rule(role: Role, permission_key: string, granted: boolean, workspace_id: string | null = WS) {
  db.role_permissions.push({ role_slug: role, permission_key, granted, workspace_id });
  invalidatePermissionCache();
}

beforeEach(() => {
  h.permissionsFail = false;
  h.invited.length = 0; h.started.length = 0; h.stopped.length = 0;
  db.workspace_members = [
    ...ROLES.map((role) => ({ workspace_id: WS, user_id: USERS[role], role, suspended_at: null })),
    { workspace_id: WS, user_id: OTHER, role: 'agent', suspended_at: null },
  ];
  // Each operator holds one call-centre call.
  db.call_sessions = Object.values(USERS).map((user) => ({
    id: `call-${user}`, workspace_id: WS, entry_source: 'call_widget', state: 'active', assigned_agent_id: user, recording_state: 'disabled',
  }));
  db.call_queue_entries = [];
  db.app_runtime_config = [];
  db.role_permissions = [];
  invalidatePermissionCache();
});

describe('inviting a visitor to a call', () => {
  it('without a setting: the owner, admins and the chat team may, viewers and other staff may not', async () => {
    for (const role of ROLES) {
      const r = await invite(USERS[role]);
      const may = !['viewer', 'billing'].includes(role);
      expect(r.status, role).toBe(may ? 200 : 403);
      if (!may) expect(r.body.error, role).toBe('inbox_not_allowed');
    }
    expect(h.invited).toHaveLength(6);
  });

  it('a workspace that turned one kind off for a role turns off that kind only, for that role only', async () => {
    rule('agent', 'can_start_video_call', false);
    const refused = await invite(USERS.agent, 'video');
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: 'call_permission_denied', permission: 'can_start_video_call' });
    expect((await invite(USERS.agent, 'audio')).status).toBe(200);
    expect((await invite(USERS.support_agent, 'video')).status).toBe(200);
    expect(h.invited).toEqual(['audio', 'video']);
  });

  it('the workspace wins over the platform; the owner, admins and a platform admin need neither', async () => {
    rule('agent', 'can_start_audio_call', false, null);
    expect((await invite(USERS.agent)).status).toBe(403);
    rule('agent', 'can_start_audio_call', true);
    expect((await invite(USERS.agent)).status).toBe(200);
    rule('owner', 'can_start_audio_call', false);
    rule('admin', 'can_start_audio_call', false, null);
    for (const user of [USERS.owner, USERS.admin, PLATFORM_ADMIN]) expect((await invite(user)).status, user).toBe(200);
  });

  it('the setting holds however the workspace id is written', async () => {
    const ws = 'abcdef00-0000-4000-8000-000000000001';
    rule('agent', 'can_record_calls', false, ws);
    expect((await resolveRolePermissions(CONFIG as never, ws.toUpperCase(), 'agent')).can_record_calls).toBe(false);
    db.role_permissions = [];
    invalidatePermissionCache(ws);
    expect((await resolveRolePermissions(CONFIG as never, ws.toUpperCase(), 'agent')).can_record_calls).toBe(true);
  });

  it('settings that could not be read are a 503 to try again, never a refusal or a yes', async () => {
    h.permissionsFail = true;
    invalidatePermissionCache();
    const r = await invite(USERS.agent);
    expect(r.status).toBe(503);
    expect(r.body).toEqual({ error: 'call_permissions_unavailable', retryable: true });
    expect((await invite(USERS.owner)).status).toBe(200);
    h.permissionsFail = false;
    expect((await invite(USERS.agent)).status).toBe(200);
  });
});

describe('making a call of a chat', () => {
  it('follows the same roles and the same setting', async () => {
    for (const role of ['viewer', 'billing'] as const) {
      const r = await create(USERS[role]);
      expect([r.status, r.body.error], role).toEqual([403, 'inbox_not_allowed']);
    }
    rule('sales_agent', 'can_start_audio_call', false);
    expect(refusedForRole(await create(USERS.sales_agent))).toBe(true);
    // Past the permission, whatever the rest of the route says of this empty workspace.
    for (const r of [await create(USERS.sales_agent, 'video'), await create(USERS.agent)]) {
      expect(r.body.error).not.toBe('call_permission_denied');
      expect(r.body.error).not.toBe('inbox_not_allowed');
    }
  });
});

describe('recording and transferring a call-centre call', () => {
  const operators = ['owner', 'admin', 'team_lead', 'agent', 'support_agent'] as const;

  it('without a setting every operator records and hands over the call they hold', async () => {
    for (const role of operators) {
      const user = USERS[role];
      expect((await center(user, 'recording/start')).status, role).toBe(200);
      expect((await center(user, 'recording/stop')).status, role).toBe(200);
      expect((await center(user, 'transfer', { to_agent_id: OTHER })).status, role).toBe(200);
      expect((await center(user, 'assign', { agent_id: OTHER })).status, role).toBe(200);
    }
    expect(h.started).toHaveLength(5);
  });

  it('recording off for a role: neither started nor stopped by it, on the call centre\'s routes and on /api/calls', async () => {
    rule('agent', 'can_record_calls', false);
    for (const path of ['recording/start', 'recording/stop']) {
      expect(refusedForRole(await center(USERS.agent, path)), path).toBe(true);
      const r = await servers.calls.post<Dict>(`/c/call-${USERS.agent}/${path}`, { recording_id: 'EG' }, as(USERS.agent));
      expect(refusedForRole(r), `/api/calls ${path}`).toBe(true);
    }
    expect(h.started).toEqual([]);
    expect(h.stopped).toEqual([]);
    expect((await center(USERS.support_agent, 'recording/start')).status).toBe(200);
  });

  it('transferring off for a role: no transfer and no assignment to a colleague, but taking a call stays', async () => {
    rule('agent', 'can_transfer_calls', false);
    expect(refusedForRole(await center(USERS.agent, 'transfer', { to_agent_id: OTHER }))).toBe(true);
    expect(refusedForRole(await center(USERS.agent, 'assign', { agent_id: OTHER }))).toBe(true);
    expect((await center(USERS.agent, 'assign', { agent_id: USERS.agent })).status).toBe(200);
    expect((await center(USERS.agent, 'recording/start')).status).toBe(200);
  });
});

describe('a callback\'s status', () => {
  it('is changed by the roles that work with calls', async () => {
    const patch = async (user: string) => (await fetchPatch(user)).status;
    for (const role of ['owner', 'admin', 'team_lead', 'agent', 'support_agent'] as const) expect(await patch(USERS[role]), role).toBe(200);
    for (const role of ['viewer', 'billing', 'sales_agent'] as const) expect(await patch(USERS[role]), role).toBe(403);
    expect(await patch(PLATFORM_ADMIN)).toBe(200);
  });
  async function fetchPatch(user: string) {
    const { default: express } = await import('express');
    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = CONFIG; next(); });
    app.use('/cb', callbacksRouter);
    const server = app.listen(0);
    try {
      const { port } = server.address() as { port: number };
      return await fetch(`http://127.0.0.1:${port}/cb/${WS}/cb-1`, {
        method: 'PATCH', headers: { ...as(user), 'content-type': 'application/json' }, body: JSON.stringify({ status: 'completed' }),
      });
    } finally { server.close(); }
  }
});

describe('the visitor queue', () => {
  it('may offer a call to every operator role until a setting says otherwise', async () => {
    const receives = async (role: Role) => {
      const p = await resolveUserCallPermissions(CONFIG as never, WS, USERS[role]);
      return p.can_receive_audio_call && p.can_join_queue_calls;
    };
    for (const role of ['owner', 'admin', 'team_lead', 'agent', 'support_agent'] as const) expect(await receives(role), role).toBe(true);
    for (const role of ['sales_agent', 'viewer', 'billing'] as const) expect(await receives(role), role).toBe(false);
    rule('support_agent', 'can_receive_audio_call', false);
    expect(await receives('support_agent')).toBe(false);
  });
});

describe('the two tables that set it', () => {
  type Matrix = Record<string, Record<string, boolean>>;

  it('show every role with the values the routes use, fixed cells included', async () => {
    db.role_permissions = [
      { role_slug: 'agent', permission_key: 'can_transfer_calls', granted: false, workspace_id: null },
      { role_slug: 'owner', permission_key: 'can_record_calls', granted: false, workspace_id: null },
      { role_slug: 'support_agent', permission_key: 'can_record_calls', granted: false, workspace_id: WS },
    ];
    const platform = (await servers.admin.get<{ matrix: Matrix; roles: string[] }>('/a/role-permissions', as(PLATFORM_ADMIN))).body;
    const own = (await servers.workspace.get<{ platform: Matrix; workspace: Matrix; roles: string[] }>(
      `/w/${WS}/role-permissions`, as(USERS.owner),
    )).body;
    for (const { roles, matrix } of [platform, { roles: own.roles, matrix: own.platform }]) {
      expect(roles).toEqual(['owner', 'admin', 'team_lead', 'agent', 'support_agent', 'sales_agent', 'viewer']);
      expect(matrix.agent).toMatchObject({ can_start_audio_call: true, can_record_calls: true, can_transfer_calls: false });
      expect(matrix.team_lead).toMatchObject({ can_record_calls: true, can_transfer_calls: true });
      expect(matrix.sales_agent).toMatchObject({ can_start_video_call: true, can_transfer_calls: false });
      expect(matrix.owner.can_record_calls).toBe(true);
      expect(matrix.viewer.can_start_audio_call).toBe(false);
    }
    expect(own.workspace.support_agent.can_record_calls).toBe(false);
  });

  it('take no value for a cell no setting changes', async () => {
    const body = { role_slug: 'owner', permission_key: 'can_record_calls', granted: false };
    const refused = [
      await servers.workspace.put<Dict>(`/w/${WS}/role-permissions`, body, as(USERS.owner)),
      await servers.admin.put<Dict>('/a/role-permissions', body, as(PLATFORM_ADMIN)),
    ];
    for (const r of refused) expect([r.status, r.body.error]).toEqual([400, 'permission_fixed']);
    expect(db.role_permissions).toEqual([]);
    const saved = await servers.workspace.put<Dict>(`/w/${WS}/role-permissions`, { ...body, role_slug: 'team_lead' }, as(USERS.owner));
    expect(saved.status).toBe(200);
    expect(db.role_permissions).toHaveLength(1);
  });
});

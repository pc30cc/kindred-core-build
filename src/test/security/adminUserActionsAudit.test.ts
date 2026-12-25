// @vitest-environment node
/**
 * What a Super Admin does to somebody's account stays in the audit log: who,
 * whom and what, for "Login as user", block, unblock, a password set and a
 * changed e-mail address. Never the password, the login link's token or a
 * whole address. An action that did not happen leaves no row, and a row that
 * could not be written does not undo the action. An address that is not one,
 * or somebody else's, is refused with its own code.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const ADMIN = '11111111-1111-4111-8111-111111111111';
const USER = '33333333-3333-4333-8333-333333333333';
const PASSWORD = 'a-new-password-1';
const TOKEN = 'one-time-token';

const state = vi.hoisted(() => ({
  audit: [] as Array<Record<string, unknown>>,
  rpcError: null as null | { message: string; code?: string },
  auditError: null as null | { message: string },
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'has_role') return { data: args._user_id === ADMIN, error: null };
      if (state.rpcError) return { data: null, error: state.rpcError };
      if (fn === 'admin_change_user_email') {
        const changed = args._new_email !== 'person@example.com';
        return { data: [{ changed, old_email: 'person@example.com', new_email: args._new_email, sessions_revoked: 1 }], error: null };
      }
      return { data: null, error: null };
    },
    from: (table: string) => {
      const q: Record<string, unknown> = {
        maybeSingle: async () => ({ data: table === 'profiles' ? { id: USER, email: 'person@example.com' } : table === 'platform_domains' ? { app_base_url: 'https://app.test' } : null, error: null }),
        insert: async (row: Record<string, unknown>) => {
          if (table === 'audit_logs') state.audit.push(row);
          return { error: table === 'audit_logs' ? state.auditError : null };
        },
        then: (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      for (const m of ['select', 'eq', 'is', 'in', 'order', 'limit', 'update', 'upsert', 'neq', 'not']) q[m] = () => q;
      return q;
    },
  }),
}));
vi.mock('../../../server/services/auth/password.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/password.js')>()),
  hashPassword: async () => 'the-hash',
}));
vi.mock('../../../server/services/auth/impersonation.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/impersonation.js')>()),
  issueImpersonationToken: async () => TOKEN,
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string | undefined) =>
    token ? { sessionId: 's', userId: token, email: 'x@test.local' } : null,
}));
vi.mock('../../../server/services/realtime/memberConnections.js', () => ({ disconnectMember: async () => true }));
vi.mock('../../../server/services/auth/afterAccountBlocked.js', () => ({ afterAccountBlocked: async () => undefined }));
vi.mock('../../../server/services/calls/memberCalls.js', () => ({ takeMemberOutOfCalls: async () => undefined }));

const { adminRouter } = await import('../../../server/routes/admin.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { corsOrigins: [] } }); next(); });
app.use(express.json());
app.use('/api/admin', adminRouter);
const as = (method: 'post' | 'patch' | 'put', path: string, body: object, who = ADMIN) =>
  request(app)[method](`/api/admin${path}`).set('Authorization', `Bearer ${who}`).send(body);
const profile = (body: object) => as('patch', `/users/${USER}/profile`, body);

beforeEach(() => {
  state.audit = [];
  state.rpcError = null;
  state.auditError = null;
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

describe('what a Super Admin did to an account', () => {
  it.each<[string, () => request.Test, Record<string, unknown>]>([
    ['login_as', () => as('post', '/impersonate', { userId: USER }), {}],
    ['blocked', () => as('post', '/block-user', { userId: USER, blocked: true }), {}],
    ['unblocked', () => as('post', '/block-user', { userId: USER, blocked: false }), {}],
    ['password_set', () => as('post', '/change-password', { userId: USER, newPassword: PASSWORD }), {}],
    ['email_verified', () => as('post', `/users/${USER}/email-verification`, { verified: true }), {}],
    ['email_changed', () => profile({ email: 'other@example.com' }), { old_value: { email: 'p•••@example.com' }, new_value: { email: 'o•••@example.com' } }],
  ])('%s: one row, who and whom, and no secret', async (action, run, change) => {
    expect((await run()).status).toBe(200);
    expect(state.audit).toEqual([{ workspace_id: null, user_id: ADMIN, action: `admin.user.${action}`, entity_type: 'user', entity_id: USER, ip_address: expect.any(String), ...change }]);
    expect(JSON.stringify(state.audit)).not.toMatch(/a-new-password-1|the-hash|one-time-token|person@|other@/);
  });

  it('nothing happened: no row', async () => {
    expect((await profile({ email: 'person@example.com' })).body).toMatchObject({ success: true, email_changed: false });
    state.rpcError = { message: 'down' };
    expect((await as('post', '/block-user', { userId: USER, blocked: true })).status).toBe(500);
    expect((await as('post', '/change-password', { userId: USER, newPassword: PASSWORD })).status).toBe(500);
    expect((await as('post', '/impersonate', { userId: USER }, USER)).status).toBe(403);
    expect(state.audit).toEqual([]);
  });

  it('nobody blocks their own account, nor the last admin', async () => {
    const own = await as('post', '/block-user', { userId: ADMIN, blocked: true });
    expect([own.status, own.body.code]).toEqual([409, 'cannot_block_self']);
    state.rpcError = { message: 'last_platform_admin' };
    const last = await as('post', '/block-user', { userId: USER, blocked: true });
    expect([last.status, last.body.code]).toEqual([409, 'last_platform_admin']);
    expect(state.audit).toEqual([]);
  });

  it('a row that could not be written does not undo the action', async () => {
    state.auditError = { message: 'full' };
    expect((await as('post', '/block-user', { userId: USER, blocked: true })).body).toEqual({ success: true, blocked: true });
  });
});

describe('a value the account cannot have', () => {
  it('a number too short to be one, a name too long: a code, and the field', async () => {
    const phone = await as('put', `/users/${USER}/phone`, { phone: '12', country: 'TR' });
    expect([phone.status, phone.body]).toEqual([400, { error: 'phone_invalid' }]);
    const name = await profile({ full_name: 'x'.repeat(5000) });
    expect([name.status, name.body.fields]).toEqual([400, [expect.objectContaining({ field: 'full_name', code: 'too_long' })]]);
  });
});

describe('an address the account cannot have', () => {
  it('not an address: its own code, never the check\'s own JSON', async () => {
    const res = await profile({ email: 'nima@' });
    expect([res.status, res.body]).toEqual([400, { error: 'invalid_email', code: 'invalid_email' }]);
  });
  it('somebody else\'s: 409 with its code', async () => {
    state.rpcError = { message: 'duplicate key', code: '23505' };
    const res = await profile({ email: 'taken@example.com' });
    expect([res.status, res.body.code]).toEqual([409, 'email_in_use']);
    expect(state.audit).toEqual([]);
  });
});

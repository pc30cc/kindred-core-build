/**
 * A write that is refused or fails answers a code the panel can put in its
 * own words: a body the schema refuses is 400 'invalid_request' (never the
 * schema's own report), a failed write is a 500 with the action's code, and
 * a refused new password names what is wrong with it beside its sentence.
 */
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const FROM_DATABASE = 'canceling statement due to lock timeout';
const WS = '33333333-3333-4333-8333-333333333333';
const h = vi.hoisted(() => ({ failure: null as string | null }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const answer = () => (h.failure ? { data: null, error: { message: h.failure } } : { data: { id: 'u-1' }, error: null });
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit', 'update', 'delete', 'insert', 'upsert']) b[m] = () => b;
      b.maybeSingle = async () => answer();
      b.single = async () => answer();
      b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
      return b;
    },
    rpc: async () => ({ data: null, error: h.failure ? { message: h.failure } : null }),
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => 'u-1',
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/auth/identity.js', () => ({
  findIdentityById: async () => ({ id: 'u-1', email: 'x@example.com', phone: null, fullName: null, createdAt: null }),
}));

const { workspaceDepartmentsRouter } = await import('../../../server/routes/workspaceDepartments.js');
const { workspaceCallsRouter } = await import('../../../server/routes/workspaceCalls.js');
const { accountRouter } = await import('../../../server/routes/account.js');
const { authEmailRouter } = await import('../../../server/routes/auth-email.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/workspace-departments', workspaceDepartmentsRouter);
app.use('/api/workspace-calls', workspaceCallsRouter);
app.use('/api/account', accountRouter);
app.use('/api/auth-email', authEmailRouter);

vi.spyOn(console, 'error').mockImplementation(() => undefined);
beforeEach(() => { h.failure = null; });

const DEP = '44444444-4444-4444-8444-444444444444';

describe('a body the schema refuses', () => {
  it.each([
    ['post', `/api/workspace-departments/${WS}`, { name: '' }],
    ['patch', `/api/workspace-departments/${WS}/${DEP}`, { sort_order: 'last' }],
    ['put', `/api/workspace-departments/${WS}/${DEP}/members`, { user_ids: ['me'] }],
    ['put', `/api/workspace-calls/${WS}/settings`, { default_video_quality: 'best' }],
    ['put', `/api/workspace-calls/${WS}/role-permissions`, { role_slug: 'nobody' }],
  ] as const)('%s %s', async (method, path, body) => {
    const res = await request(app)[method](path).send(body);
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: 'invalid_request' });
  });
});

describe('a write that fails', () => {
  it('is no refusal of the call settings', async () => {
    h.failure = FROM_DATABASE;
    const res = await request(app).put(`/api/workspace-calls/${WS}/settings`).send({ allow_voice: true });
    expect([res.status, res.body]).toEqual([500, { error: 'update_failed' }]);
  });

  it("is no refusal of one's own phone number", async () => {
    h.failure = FROM_DATABASE;
    const res = await request(app).patch('/api/account/me').send({ phone: '+15550100200' });
    expect([res.status, res.body]).toEqual([500, { error: 'profile_update_failed' }]);
  });
});

it.each([
  ['short', 'password_too_short', 'Password must be at least 8 characters'],
  ['x'.repeat(600), 'password_too_long', 'Password is too long'],
])('a refused new password carries its code beside the sentence (%#)', async (newPassword, code, error) => {
  const res = await request(app).post('/api/auth-email/reset-password').send({ token: 't', newPassword });
  expect([res.status, res.body]).toEqual([400, { error, code }]);
});

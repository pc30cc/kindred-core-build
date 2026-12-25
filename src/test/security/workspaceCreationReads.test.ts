/**
 * Creating a workspace is decided from what the account already has
 * (server/routes/workspaces.ts). A read that fails is not "nothing there":
 *   - POST /api/workspaces and GET /api/workspaces/capacity answer 500, and
 *     no workspace is created, when the account's workspaces cannot be read;
 *   - first-run provisioning answers 500 before it creates anything or starts
 *     a signup trial, when the caller's account or its workspaces cannot be.
 * A creation that fails answers its own code; what the function refuses on
 * purpose is a 400.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const USER = '11111111-1111-4111-8111-111111111111';
const ACCOUNT = '22222222-2222-4222-8222-222222222222';
const WS = '33333333-3333-4333-8333-333333333333';

const h = vi.hoisted(() => ({
  /** Tables whose reads fail. */
  unreadable: new Set<string>(),
  rpcs: [] as string[],
  trials: [] as string[],
  /** What the creation itself answers instead of a workspace. */
  creationError: null as string | null,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const rows: Record<string, Array<Record<string, unknown>>> = {
        account_members: [{ account_id: ACCOUNT, user_id: USER }],
        accounts: [{ id: ACCOUNT, owner_id: USER }],
        workspaces: [{ id: WS, account_id: ACCOUNT, owner_id: USER }],
      };
      const answer = () => (h.unreadable.has(table)
        ? { data: null, error: { message: 'connection reset' } }
        : { data: rows[table] ?? [], error: null });
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'eq', 'neq', 'is', 'in', 'order', 'limit', 'update', 'delete']) b[m] = () => b;
      b.maybeSingle = async () => { const r = answer(); return { data: r.data?.[0] ?? null, error: r.error }; };
      b.then = (resolve: (v: unknown) => unknown) => Promise.resolve(answer()).then(resolve);
      return b;
    },
    rpc: async (name: string) => {
      h.rpcs.push(name);
      if (name === 'create_workspace_within_limit' && h.creationError) return { data: null, error: { message: h.creationError } };
      return { data: name === 'create_workspace_within_limit' ? { verdict: 'created', workspace_id: 'ws-new' } : null, error: null };
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => USER,
}));
vi.mock('../../../server/services/auth/identity.js', () => ({ isEmailVerified: async () => true }));
vi.mock('../../../server/services/ownerWebsite.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ownerWebsite.js')>()),
  dropPlatformWebsite: async () => undefined,
  isOwnerWebsiteTaken: async () => false,
  websiteEdit: async () => ({ ok: true }),
  storedWebsite: async () => 'own-site.example',
}));
vi.mock('../../../server/services/billing/signupPlan.js', () => ({
  applySignupPlanToWorkspace: async (_config: unknown, workspaceId: string) => { h.trials.push(workspaceId); },
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/featureGating.js')>()),
  checkEntitlementFromDB: async () => ({ allowed: true, limit: 3, limitValid: true, plan: 'pro' }),
}));

const { installExpressAsyncErrors } = await import('../../../server/lib/asyncErrors.js');
const { workspacesRouter } = await import('../../../server/routes/workspaces.js');

installExpressAsyncErrors();
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] } }); next(); });
app.use('/api/workspaces', workspacesRouter);
app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({ error: 'Internal server error' }); });

const create = () => request(app).post('/api/workspaces').send({ accountId: ACCOUNT, name: 'Second' });
const provision = () => request(app).post('/api/workspaces/provision-account').send({});

beforeEach(() => {
  h.unreadable.clear();
  h.rpcs.length = 0;
  h.trials.length = 0;
  h.creationError = null;
});
afterAll(() => vi.restoreAllMocks());

describe('the account\'s workspaces cannot be read', () => {
  it('no workspace is created, and no capacity is told', async () => {
    h.unreadable.add('workspaces');
    expect((await create()).status).toBe(500);
    expect((await request(app).get('/api/workspaces/capacity')).status).toBe(500);
    expect(h.rpcs).toEqual([]);
  });

  it.each(['account_members', 'workspaces'])('first-run provisioning stops before it creates anything (%s)', async (table) => {
    h.unreadable.add(table);
    expect((await provision()).status).toBe(500);
    expect(h.rpcs).toEqual([]);
    expect(h.trials).toEqual([]);
  });
});

describe('they can', () => {
  it('the workspace is created within the limit', async () => {
    const res = await create();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ workspaceId: 'ws-new' });
    expect(h.rpcs).toEqual(['create_workspace_within_limit']);
    expect((await request(app).get('/api/workspaces/capacity')).body).toEqual({ used: 1, limit: 3, canCreate: true, plan: 'pro' });
  });

  it('provisioning an account that has a workspace starts no trial', async () => {
    expect((await provision()).status).toBe(200);
    expect(h.rpcs).toEqual(['provision_account_on_signup']);
    expect(h.trials).toEqual([]);
  });
});

describe('the creation itself does not go through', () => {
  it.each([
    ['Not an account member', 400, 'Not an account member'],
    ['some_rule_code', 400, 'some_rule_code'],
    ['canceling statement due to lock timeout', 500, 'workspace_create_failed'],
  ])('%s', async (message, status, error) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    h.creationError = message;
    const res = await create();
    expect([res.status, res.body]).toEqual([status, { error }]);
    expect(log.mock.calls.length).toBe(status === 500 ? 1 : 0);
    log.mockRestore();
  });
});

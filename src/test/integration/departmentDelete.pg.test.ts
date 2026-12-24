/**
 * Deleting a department, on the real schema and routes. An invitation keeps a
 * link to every department it named (a restricting foreign key): a finished
 * one gives the link up, an open one keeps the department until it is edited
 * or cancelled, because it would be accepted without a department.
 */
import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import crypto from 'node:crypto';

const DSN = process.env.TEST_DATABASE_URL || process.env.CLEAN_INSTALL_DATABASE_URL;
if (!DSN && process.env.REQUIRE_WI_DB === '1') {
  throw new Error(
    'REQUIRE_WI_DB=1 but neither TEST_DATABASE_URL nor CLEAN_INSTALL_DATABASE_URL is set — ' +
      'the workspace-invitation PostgreSQL suites are mandatory and must not be skipped.',
  );
}
const suite = DSN ? describe : describe.skip;

vi.mock('../../../server/middleware/security.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/middleware/security.js')>();
  const passthrough = (_req: unknown, _res: unknown, next: () => void) => next();
  return { ...actual, authRateLimiter: passthrough };
});

vi.mock('../../../server/services/email/index.js', async () => {
  const { captureEmail } = await import('./invitationHarness.js');
  return { sendEmail: async (_config: unknown, req: unknown) => captureEmail(req) };
});

vi.mock('../../../server/supabase.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/supabase.js')>();
  const { makePgServiceClient, harnessState } = await import('./invitationHarness.js');
  return { ...actual, getServiceClient: () => makePgServiceClient(() => harnessState.db) };
});

const { startHarness } = await import('./invitationHarness.js');
type H = Awaited<ReturnType<typeof startHarness>>;
let h: H;

type Owner = Awaited<ReturnType<H['makeOwner']>>;

async function department(workspaceId: string, name: string): Promise<string> {
  const id = crypto.randomUUID();
  await h.db.query('INSERT INTO public.workspace_departments (id, workspace_id, name) VALUES ($1, $2, $3)', [id, workspaceId, name]);
  return id;
}

/** An open invitation for an operator of these departments. */
async function invite(owner: Owner, departmentIds: string[]): Promise<string> {
  const created = await h.call('POST', '/api/workspace-invitations', {
    cookie: owner.cookie,
    body: h.invitePayload(owner.workspaceId, { memberType: 'customer_facing', role: 'support_agent', departmentIds }),
  });
  expect(created.status, JSON.stringify(created.json)).toBe(201);
  return String(created.json.invitation.id);
}

const remove = (owner: Owner, id: string) => h.call(
  'DELETE', `/api/workspace-departments/${owner.workspaceId}/${id}`, { cookie: owner.cookie, body: {} },
);
const departments = (id: string) => h.countOf(
  'SELECT count(*)::int AS n FROM public.workspace_departments WHERE id = $1', [id]);
const links = (invitationId: string) => h.countOf(
  'SELECT count(*)::int AS n FROM public.workspace_invitation_departments WHERE invitation_id = $1', [invitationId]);

suite('Deleting a department an invitation named', () => {
  beforeAll(async () => { h = await startHarness(DSN!); }, 300_000);
  afterAll(async () => { if (h) await h.stop(); }, 300_000);

  it('deletes it once every invitation that named it is finished', async () => {
    const owner = await h.makeOwner(`dept.owner1.${Date.now()}@example.test`);
    const sales = await department(owner.workspaceId, 'Sales');
    const support = await department(owner.workspaceId, 'Support');

    h.freshAddr();
    const joined = await h.prepareAcceptable(owner.cookie, owner.workspaceId, {
      memberType: 'customer_facing', role: 'support_agent', departmentIds: [sales, support],
    });
    expect((await h.call('POST', '/api/workspace-invitations/accept-new', {
      cookie: joined.proofCookie, body: joined.acceptBody(),
    })).status).toBe(200);
    const revoked = await invite(owner, [sales]);
    expect((await h.call('POST', `/api/workspace-invitations/${revoked}/revoke`, {
      cookie: owner.cookie, body: { requestId: h.rid(), reason: 'not needed' },
    })).status).toBe(200);

    const res = await remove(owner, sales);
    expect(res.status, JSON.stringify(res.json)).toBe(200);
    expect(res.json).toEqual({ ok: true });
    expect(await departments(sales)).toBe(0);
    // The other department, its member and the invitations themselves stay.
    expect(await departments(support)).toBe(1);
    expect(await links(joined.invitationId)).toBe(1);
    expect(await h.countOf(
      'SELECT count(*)::int AS n FROM public.workspace_department_members WHERE department_id = $1', [support])).toBe(1);
    expect(await h.countOf(
      'SELECT count(*)::int AS n FROM public.workspace_invitations WHERE workspace_id = $1', [owner.workspaceId])).toBe(2);
  }, 90_000);

  it('keeps it while an open invitation names it, and says so', async () => {
    const owner = await h.makeOwner(`dept.owner2.${Date.now()}@example.test`);
    const sales = await department(owner.workspaceId, 'Sales');
    const old = await invite(owner, [sales]);
    await h.db.query(`UPDATE public.workspace_invitations SET status = 'expired', expired_at = now() WHERE id = $1`, [old]);
    const open = await invite(owner, [sales]);

    const res = await remove(owner, sales);
    expect(res.status).toBe(409);
    expect(res.json).toEqual({ error: 'department_in_pending_invitation' });
    expect(await departments(sales)).toBe(1);
    expect(await links(open)).toBe(1);
    expect(await links(old)).toBe(1);

    await h.call('POST', `/api/workspace-invitations/${open}/revoke`, {
      cookie: owner.cookie, body: { requestId: h.rid(), reason: 'not needed' },
    });
    expect((await remove(owner, sales)).status).toBe(200);
    expect(await departments(sales)).toBe(0);
  }, 90_000);

  it('reaches no department of another workspace', async () => {
    const owner = await h.makeOwner(`dept.owner3.${Date.now()}@example.test`);
    const other = await h.makeOwner(`dept.owner4.${Date.now()}@example.test`);
    const theirs = await department(other.workspaceId, 'Sales');
    const invitation = await invite(other, [theirs]);
    await h.db.query(`UPDATE public.workspace_invitations SET status = 'expired', expired_at = now() WHERE id = $1`, [invitation]);

    await remove(owner, theirs);
    expect(await departments(theirs)).toBe(1);
    expect(await links(invitation)).toBe(1);
  }, 90_000);
});

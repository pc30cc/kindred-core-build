// @vitest-environment node
/**
 * Creating a workspace, through the real routes (server/routes/workspaces.ts)
 * on a database built by the whole chain, over the real data layer:
 *
 *  - the signup trial (Super Admin → Core settings → Signup) starts with the
 *    workspace that first-run provisioning creates, and never later: a
 *    workspace that already exists keeps what it has (319c), and it is as long
 *    as the pricing page says, or not given at all (414b);
 *  - an account never gets more workspaces than its plan's `max_workspaces`,
 *    however many requests arrive together (319d).
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import pg from 'pg';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('creating a workspace on a real database (the whole chain, the real routes)', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let newSession: (userId: string, email: string) => Promise<string>;
  let forgetSettings: () => void;
  const tokens: Record<string, string> = {};

  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const post = (user: string, path: string, body: object = {}) =>
    request(app).post(`/api/workspaces${path}`).set({ Authorization: `Bearer ${tokens[user]}` }).send(body);

  /** Someone who has just signed up: verified, with their website, no account yet. */
  async function signUp(): Promise<string> {
    const id = randomUUID();
    const email = `p-${id.slice(0, 8)}@test.local`;
    await q(`INSERT INTO public.profiles (id, email, full_name, website_domain) VALUES ($1, $2, 'Owner', $3)`, [id, email, `s-${id.slice(0, 8)}.example`]);
    await q(`INSERT INTO public.user_credentials (user_id, password_hash, email_verified_at) VALUES ($1, 'x', now())`, [id]);
    tokens[id] = await newSession(id, email);
    return id;
  }
  /** What new signups start on. */
  async function signupsStartOn(mode: 'free' | 'trial'): Promise<void> {
    await q(`UPDATE public.platform_settings SET signup_default_plan_mode = $1`, [mode]);
    forgetSettings();
  }
  const workspacesOf = (user: string) => q(`SELECT id, account_id FROM public.workspaces WHERE owner_id = $1 ORDER BY created_at`, [user]);
  const subscriptionsOf = (user: string) => q(
    `SELECT s.status, p.slug FROM public.workspace_subscriptions s
       JOIN public.billing_plans p ON p.id = s.plan_id JOIN public.workspaces w ON w.id = s.workspace_id
      WHERE w.owner_id = $1`,
    [user],
  );

  /** An owner with one workspace whose plan allows [max] of them. */
  async function ownerAllowed(max: number): Promise<{ user: string; accountId: string }> {
    const user = await signUp();
    expect((await post(user, '/provision-account')).status).toBe(200);
    const [ws] = await workspacesOf(user);
    await q(`INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, 'max_workspaces', $2)`, [ws.id, max]);
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    clearEntitlementCache();
    return { user, accountId: String(ws.account_id) };
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `workspace_creation_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    delete process.env.DATABASE_MAX_ROWS;
    const config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: false };
    const { workspacesRouter } = await import('../../../server/routes/workspaces.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    const { invalidateSignupPlanCache } = await import('../../../server/services/billing/signupPlan.js');
    forgetSettings = invalidateSignupPlanCache;
    newSession = async (userId, email) => (await createSession(config as never, { userId, email })).token;
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/workspaces', workspacesRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  describe('the signup trial', () => {
    it('is given with a new workspace, once', async () => {
      await signupsStartOn('trial');
      const user = await signUp();
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await subscriptionsOf(user)).toEqual([{ status: 'trialing', slug: 'trial' }]);
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await workspacesOf(user)).toHaveLength(1);
      expect(await subscriptionsOf(user)).toHaveLength(1);
    });

    it('is not given to a workspace made while signups started on Free', async () => {
      await signupsStartOn('free');
      const user = await signUp();
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await subscriptionsOf(user)).toEqual([]);

      await signupsStartOn('trial');
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await workspacesOf(user)).toHaveLength(1);
      expect(await subscriptionsOf(user)).toEqual([]);
    });

    it('does not come back once the subscription was taken away', async () => {
      await signupsStartOn('trial');
      const user = await signUp();
      expect((await post(user, '/provision-account')).status).toBe(200);
      const [ws] = await workspacesOf(user);
      await q(`DELETE FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws.id]);
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await subscriptionsOf(user)).toEqual([]);
    });

    it('goes to an account whose workspace was still missing, which is a new one', async () => {
      await signupsStartOn('trial');
      const user = await signUp();
      const accountId = randomUUID();
      await q(`INSERT INTO public.accounts (id, name, slug, owner_id) VALUES ($1, 'Half made', $2, $3)`, [accountId, `acc-${accountId.slice(0, 8)}`, user]);
      await q(`INSERT INTO public.account_members (account_id, user_id, role) VALUES ($1, $2, 'owner')`, [accountId, user]);
      expect((await post(user, '/provision-account')).status).toBe(200);
      expect(await workspacesOf(user)).toMatchObject([{ account_id: accountId }]);
      expect(await subscriptionsOf(user)).toEqual([{ status: 'trialing', slug: 'trial' }]);
    });
  });

  describe('the length of the signup trial', () => {
    const trialPlan = (set: string) => q(`UPDATE public.billing_plans SET ${set} WHERE slug = 'trial'`);
    beforeAll(async () => { await signupsStartOn('trial'); });
    afterAll(async () => { await trialPlan('trial_days = 14, is_free = false'); });

    it.each([
      ['30 days', 'trial_days = 30, is_free = false', 30],
      ['0 days', 'trial_days = 0, is_free = false', null],
      ['no length', 'trial_days = NULL, is_free = false', null],
      ['a free plan', 'trial_days = 14, is_free = true', null],
    ])('%s: a new workspace gets what the pricing page says', async (_name, set, days) => {
      await trialPlan(set);
      const { signupTrialDays } = await import('../../../server/services/billing/signupPlan.js');
      const { loadConfig } = await import('../../../server/config.js');
      expect(await signupTrialDays(loadConfig())).toBe(days);

      const user = await signUp();
      expect((await post(user, '/provision-account')).status).toBe(200);
      const [ws] = await workspacesOf(user);
      const given = await q(
        `SELECT round(extract(epoch FROM trial_end - current_period_start) / 86400)::int AS days
           FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws.id]);
      expect(given).toEqual(days === null ? [] : [{ days }]);
      expect(await q(`SELECT 1 FROM public.plan_change_log WHERE workspace_id = $1`, [ws.id])).toHaveLength(days === null ? 0 : 1);
    });
  });

  describe('the plan\'s number of workspaces', () => {
    beforeAll(async () => { await signupsStartOn('free'); });

    it('holds for requests sent together', async () => {
      const { user, accountId } = await ownerAllowed(3);
      const results = await Promise.all(
        Array.from({ length: 8 }, (_, i) => post(user, '', { accountId, name: `Branch ${i}` })),
      );
      const created = results.filter((r) => r.status === 200);
      expect(created).toHaveLength(2);
      for (const r of created) expect(r.body.workspaceId).toMatch(/^[0-9a-f-]{36}$/);
      for (const r of results.filter((x) => x.status !== 200)) {
        expect(r.status, JSON.stringify(r.body)).toBe(403);
        expect(r.body).toMatchObject({ error: 'workspace_limit_reached', feature: 'max_workspaces', limit: 3, used: 3, upgrade_required: true });
      }
      expect(await workspacesOf(user)).toHaveLength(3);
    });

    it('an unlimited plan has none', async () => {
      const { user, accountId } = await ownerAllowed(-1);
      const results = await Promise.all(Array.from({ length: 3 }, (_, i) => post(user, '', { accountId, name: `Branch ${i}` })));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(await workspacesOf(user)).toHaveLength(4);
    });

    it('a second creation waits for the first one\'s answer, first-run provisioning included', async () => {
      const { user, accountId } = await ownerAllowed(2);
      const [a, b] = [new pg.Client({ connectionString: chain.url }), new pg.Client({ connectionString: chain.url })];
      await Promise.all([a.connect(), b.connect()]);
      try {
        const create = `SELECT public.create_workspace_within_limit($1, 'Branch', $2, 2) AS r`;
        await a.query('BEGIN');
        expect((await a.query(create, [accountId, user])).rows[0].r).toMatchObject({ verdict: 'created' });
        const second = b.query(create, [accountId, user]);
        await new Promise((r) => setTimeout(r, 200));
        await a.query('COMMIT');
        expect((await second).rows[0].r).toEqual({ verdict: 'limit_reached', used: 2, max: 2 });

        // An account whose workspace is still missing: whoever comes second sees the first one's.
        const other = await signUp();
        const otherAccount = randomUUID();
        await q(`INSERT INTO public.accounts (id, name, slug, owner_id) VALUES ($1, 'Half made', $2, $3)`, [otherAccount, `acc-${otherAccount.slice(0, 8)}`, other]);
        await q(`INSERT INTO public.account_members (account_id, user_id, role) VALUES ($1, $2, 'owner')`, [otherAccount, other]);
        await a.query('BEGIN');
        await a.query(`SELECT public.provision_account_on_signup($1)`, [other]);
        const late = b.query(`SELECT public.create_workspace_within_limit($1, 'Branch', $2, 1) AS r`, [otherAccount, other]);
        await new Promise((r) => setTimeout(r, 200));
        await a.query('COMMIT');
        expect((await late).rows[0].r).toEqual({ verdict: 'limit_reached', used: 1, max: 1 });
        expect(await workspacesOf(other)).toHaveLength(1);
      } finally {
        await Promise.all([a.end(), b.end()]);
      }
    });

    it('someone outside the account is refused before anything is counted', async () => {
      const { accountId } = await ownerAllowed(1);
      const stranger = await signUp();
      await expect(q(`SELECT public.create_workspace_within_limit($1, 'Mine', $2, 1)`, [accountId, stranger])).rejects.toThrow('Not an account member');
      const res = await post(stranger, '', { accountId, name: 'Mine' });
      expect(res.status).toBe(400);
      expect(res.body).toEqual({ error: 'Not an account member' });
    });

    it('is the backend\'s to call only', async () => {
      const [acl] = await q(
        `SELECT has_function_privilege('service_role', f, 'EXECUTE') AS service,
                has_function_privilege('authenticated', f, 'EXECUTE') AS signed_in,
                has_function_privilege('anon', f, 'EXECUTE') AS visitor
           FROM (SELECT 'public.create_workspace_within_limit(uuid, text, uuid, integer)'::regprocedure AS f) x`,
      );
      expect(acl).toEqual({ service: true, signed_in: false, visitor: false });
    });
  });
});

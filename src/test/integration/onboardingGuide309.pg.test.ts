// @vitest-environment node
/**
 * 309 — the getting-started guide's saves and reads, through the real
 * GET/PUT /api/onboarding (server/routes/onboarding.ts) on a database built
 * by the whole chain, over the real data layer (the in-process PostgREST
 * engine). docs/operations/ONBOARDING_GUIDE.md.
 *
 * Proven here, where only a real database can prove it:
 *  - a save is guarded by the row's `updated_at` as PostgreSQL returns it (to
 *    the microsecond, as 309's backfill and the row's defaults write it): the
 *    guard matches on the first read, so a save never reads as "busy";
 *  - saves from several tabs at once (the checklist closed in three
 *    workspaces, the goals) all land: none undoes another;
 *  - a skip from a stale tab never undoes a finished tour, and keeps its goals;
 *  - a Super Admin signed in as the person ("Login as user", the admin's own
 *    session parked in the browser): the read says so and nothing is saved;
 *    a leftover cookie of the person's own session is no impersonation;
 *  - the checklist's ticks read the workspace's real tables, a mailbox
 *    (gmail) is not a messenger, and nothing is read before the tour ends.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('309 — the getting-started guide on a real database (the whole chain, the real route)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row | undefined> => (await q(sql, params))[0];

  const owner = randomUUID(); // signed up after 309: no row yet
  const prior = randomUUID(); // there before 309: backfilled `preexisting`
  const platformAdmin = randomUUID(); // Super Admin
  const ws = [randomUUID(), randomUUID(), randomUUID()];

  let app: express.Express;
  const tokens: Record<string, string> = {};
  const as = (user: string) => ({ Authorization: `Bearer ${tokens[user]}` });
  const get = (user: string, workspace = ws[0]) => request(app).get(`/api/onboarding?workspaceId=${workspace}`).set(as(user));
  const put = (user: string, body: object) => request(app).put('/api/onboarding').set(as(user)).send(body);
  const row = (user: string) =>
    one(
      `SELECT tour_outcome, goals, tips_seen, checklist_hidden::text[] AS checklist_hidden,
              updated_at, to_char(updated_at, 'US') AS micros
         FROM public.user_onboarding WHERE user_id = $1`,
      [user],
    );

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `onboarding_guide_309_${Date.now()}`);
    for (const [id, name] of [[owner, 'Owner'], [prior, 'Prior'], [platformAdmin, 'Admin']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    await q(`INSERT INTO public.user_roles (user_id, role) VALUES ($1, 'admin')`, [platformAdmin]);
    // 309's backfill, as it ran on production: a guard to the microsecond
    // (now() there; pinned here, so it never happens to end in 000).
    await q(
      `INSERT INTO public.user_onboarding (user_id, tour_outcome, updated_at) VALUES ($1, 'preexisting', '2026-12-20 18:24:01.585441+00')`,
      [prior],
    );
    for (const [i, id] of ws.entries()) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $3, $4)`, [id, `Acme ${i}`, `ws-${id.slice(0, 8)}`, owner]);
      await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [id, owner]);
    }
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'admin')`, [ws[0], prior]);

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
    const config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { onboardingRouter } = await import('../../../server/routes/onboarding.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use(cookieParser());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/onboarding', onboardingRouter);
    for (const id of [owner, prior, platformAdmin]) {
      tokens[id] = (await createSession(config as never, { userId: id, email: `p-${id.slice(0, 8)}@test.local` })).token;
    }
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('a new account: never finished, no checklist read yet; its first save creates the row and lands', async () => {
    const res = await get(owner);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      available: true,
      enabled: true,
      impersonated: false,
      tour: { outcome: null },
      role: 'owner',
      // Not read before the tour ends: null, never "nothing done".
      checklist: { hidden: false, steps: null },
    });
    expect(await row(owner)).toBeUndefined();

    const saved = await put(owner, { action: 'tour', outcome: 'completed', goals: ['calls', 'chat'], tips: ['ai_unlocked'] });
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ ok: true, saved: true });
    expect(await row(owner)).toMatchObject({ tour_outcome: 'completed', goals: ['chat', 'calls'], tips_seen: ['ai_unlocked'] });
  });

  it("a backfilled row's guard, to the microsecond, matches on the first read", async () => {
    const before = await row(prior);
    expect(before?.tour_outcome).toBe('preexisting');
    expect(before?.micros).toBe('585441'); // more precise than a JavaScript Date
    const res = await put(prior, { action: 'goals', goals: ['ai'] });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, saved: true });
    const after = await row(prior);
    expect(after).toMatchObject({ tour_outcome: 'preexisting', goals: ['ai'] });
    expect((after?.updated_at as Date).getTime()).toBeGreaterThan((before?.updated_at as Date).getTime());
  });

  it('saves from several tabs at once all land: none undoes another', async () => {
    const results = await Promise.all([
      put(owner, { action: 'checklist', workspaceId: ws[0], hidden: true }),
      put(owner, { action: 'checklist', workspaceId: ws[1], hidden: true }),
      put(owner, { action: 'checklist', workspaceId: ws[2], hidden: true }),
      put(owner, { action: 'goals', goals: ['channels', 'chat'] }),
    ]);
    expect(results.map((r) => r.status)).toEqual([200, 200, 200, 200]);
    const stored = await row(owner);
    expect([...(stored?.checklist_hidden as string[])].sort()).toEqual([...ws].sort());
    expect(stored).toMatchObject({ tour_outcome: 'completed', goals: ['chat', 'channels'], tips_seen: ['ai_unlocked'] });
    for (const id of ws) expect((await get(owner, id)).body.checklist.hidden).toBe(true);
  });

  it('a skip from a stale tab never undoes a finished tour', async () => {
    const res = await put(owner, { action: 'tour', outcome: 'skipped' });
    expect(res.status).toBe(200);
    expect(await row(owner)).toMatchObject({ tour_outcome: 'completed', goals: ['chat', 'channels'] });
    expect((await get(owner)).body.tour.outcome).toBe('completed');
  });

  it('a Super Admin signed in as the person: the read says so, and nothing is saved', async () => {
    const before = await row(owner);
    const cookie = `gs_impersonator=${tokens[platformAdmin]}`;
    const read = await get(owner).set('Cookie', cookie);
    expect(read.body.impersonated).toBe(true);
    const res = await put(owner, { action: 'goals', goals: ['calls'] }).set('Cookie', cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ ok: true, saved: false });
    const hidden = await put(owner, { action: 'checklist', workspaceId: ws[0], hidden: false }).set('Cookie', cookie);
    expect(hidden.body).toEqual({ ok: true, saved: false });
    expect(await row(owner)).toEqual(before);
  });

  it("a leftover cookie (the person's own session, a token that is no session) is no impersonation", async () => {
    for (const cookie of [`gs_impersonator=${tokens[owner]}`, 'gs_impersonator=not-a-session']) {
      expect((await get(owner).set('Cookie', cookie)).body.impersonated).toBe(false);
    }
    const res = await put(prior, { action: 'tip', tip: 'ai_unlocked' }).set('Cookie', `gs_impersonator=${tokens[prior]}`);
    expect(res.body).toEqual({ ok: true, saved: true });
    expect((await row(prior))?.tips_seen).toEqual(['ai_unlocked']);
  });

  it("the checklist's ticks read the workspace's real tables; a mailbox is not a messenger", async () => {
    expect((await put(owner, { action: 'checklist', workspaceId: ws[0], hidden: false })).status).toBe(200);
    const steps = async () => (await get(owner)).body.checklist.steps;
    expect(await steps()).toEqual({ widget: false, channel: false, kb: false, ai: false, team: true });

    const install = await one(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id) VALUES ($1, 'channels') RETURNING id`,
      [ws[0]],
    );
    const integration = (provider: string) =>
      q(
        `INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status)
         VALUES ($1, $2, $3, $4, 'connected')`,
        [ws[0], install?.id, provider, `pub-${provider}-${randomUUID().slice(0, 8)}`],
      );
    await integration('gmail');
    expect((await steps()).channel).toBe(false);
    await integration('telegram');
    expect((await steps()).channel).toBe(true);

    await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, 'v-1')`, [ws[0]]);
    expect((await steps()).widget).toBe(true);
  });
});

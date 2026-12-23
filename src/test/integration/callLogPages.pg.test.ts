// @vitest-environment node
/**
 * GET /api/call-center/calls, through the real route on a real database: the
 * call log's filters look through every call of the workspace, not through the
 * newest page of it.
 *
 *   · pages (`limit`, `offset`) hold every call once, newest first;
 *   · `search` finds an old call by name, e-mail or phone; what is typed is
 *     text (a comma, a bracket, a quote, `%` or `_` is only itself);
 *   · `type` is the call's own;
 *   · `same_visitor_as` is the other calls of that call's visitor;
 *   · another workspace's calls, and a chat's own calls, are never in it.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('the call log reads every call, page by page (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let token = '';
  const owner = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();

  const call = async (minutesAgo: number, f: { name?: string; email?: string; phone?: string; type?: string; workspace?: string; source?: string } = {}) => {
    const id = randomUUID();
    await chain.db.query(
      `INSERT INTO public.call_sessions (id, workspace_id, provider, call_type, context_type, state, entry_source, visitor_name, visitor_email, visitor_phone, created_at)
       VALUES ($1, $2, 'livekit', $3, (enum_range(NULL::call_context_type))[1], 'ended', $4, $5, $6, $7, now() - make_interval(mins => $8))`,
      [id, f.workspace ?? ws, f.type ?? 'audio', f.source ?? 'call_widget', f.name ?? null, f.email ?? null, f.phone ?? null, minutesAgo],
    );
    return id;
  };
  const list = async (params: Record<string, string> = {}): Promise<string[]> => {
    const res = await request(app).get('/api/call-center/calls').query({ workspaceId: ws, ...params }).set({ Authorization: `Bearer ${token}` });
    expect(res.status).toBe(200);
    return (res.body.calls as Array<{ id: string }>).map((c) => c.id);
  };

  let sara = '';
  let saraAgain = '';
  let odd = '';
  let video = '';

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `call_log_pages_${Date.now()}`);
    await chain.db.query(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    for (const [id, slug] of [[ws, 'acme'], [other, 'other']]) {
      await chain.db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, $2, $2, $3)`, [id, slug, owner]);
    }
    await chain.db.query(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);

    for (let i = 0; i < 60; i += 1) await call(i + 1, { name: `Guest ${i}` });
    sara = await call(5000, { name: 'Sara Ahmadi', email: 'sara@shop.test', phone: '+989120001122' });
    saraAgain = await call(6000, { phone: '+989120001122' });
    odd = await call(7000, { name: 'A, (b) "c" 100%_x' });
    video = await call(8000, { name: 'Reza', type: 'video' });
    await call(1, { name: 'Sara Elsewhere', workspace: other });
    await call(1, { name: 'Sara Chat', source: 'chat' });

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/call-center', callCenterRouter);
    token = (await createSession(config as never, { userId: owner, email: 'owner@test.local' })).token;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('the pages hold every call once, newest first', async () => {
    const first = await list({ limit: '50' });
    const second = await list({ limit: '50', offset: '50' });
    expect(first).toHaveLength(50);
    expect(second).toHaveLength(14);
    expect(new Set([...first, ...second]).size).toBe(64);
    expect(second.slice(-4)).toEqual([sara, saraAgain, odd, video]);
  });

  it('a search finds calls behind the newest page', async () => {
    expect(await list({ search: 'sara' })).toEqual([sara]);
    expect(await list({ search: 'SHOP.test' })).toEqual([sara]);
    expect(await list({ search: '0001122' })).toEqual([sara, saraAgain]);
    expect(await list({ search: '۰۰۰۱۱۲۲' })).toEqual([sara, saraAgain]);
    expect(await list({ search: 'nobody' })).toEqual([]);
  });

  it('what is typed is text', async () => {
    for (const search of ['A, (b)', '"c" 100', '100%_x', '%_']) expect(await list({ search }), search).toEqual([odd]);
    for (const search of ['A%c', '\\', 'x),visitor_name.ilike.%']) expect(await list({ search }), search).toEqual([]);
  });

  it('the type is the call\'s own', async () => {
    expect(await list({ type: 'video' })).toEqual([video]);
    expect(await list({ type: 'video', search: 'sara' })).toEqual([]);
  });

  it('one visitor\'s other calls', async () => {
    expect(await list({ same_visitor_as: sara })).toEqual([saraAgain]);
    expect(await list({ same_visitor_as: saraAgain })).toEqual([sara]);
    expect(await list({ same_visitor_as: randomUUID() })).toEqual([]);
    expect(await list({ same_visitor_as: 'x' })).toEqual([]);
  });
});

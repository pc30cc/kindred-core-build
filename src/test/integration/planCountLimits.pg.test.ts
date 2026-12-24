// @vitest-environment node
/**
 * The plan's max_contacts and max_kb_articles hold for requests that arrive
 * together (migration 394, services/billing/planLimitedInsert.ts), on a
 * database built by the whole chain, through the real routes and data layer:
 *
 *   - contacts: single creates and imports sent at once fill the plan and no
 *     more; an import is all or nothing;
 *   - articles: the editor, a converted learned answer, and the AI KB
 *     builder's accept, publish and publish-all share one limit;
 *   - the one that finds the last place taken answers what the check in front
 *     of it answers;
 *   - an e-mail, a phone or a slug that is taken keeps its own answer;
 *   - a plan without a limit, and a database without the functions, write as
 *     before;
 *   - the functions refuse a row of another workspace and are the backend's
 *     only.
 *
 * Only authentication and the AI KB plan gate are stubbed. Driven by
 * TEST_DATABASE_URL; skipped without it.
 */
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const who = vi.hoisted(() => ({ userId: '' }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => who.userId,
  authorizeWorkspaceAccess: async () => ({ userId: who.userId, isAdmin: true, role: 'owner' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/adminBypass.js')>()),
  isGlobalAdmin: async () => true,
}));
vi.mock('../../../server/services/ai-kb/access.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-kb/access.js')>()),
  checkAiKbAccess: async () => ({ ok: true }),
}));
vi.mock('../../../server/routes/ai-agent/shared.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/routes/ai-agent/shared.js')>()),
  authorizeMember: async () => ({ userId: who.userId, isAdmin: true, role: 'owner' }),
}));

type Row = Record<string, unknown>;

suite('max_contacts and max_kb_articles for requests that arrive together (394)', () => {
  let chain: FullChainDatabase;
  let app: express.Express;
  let small = '';
  let open = '';
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const count = async (table: 'contacts' | 'knowledge_base_articles', ws: string) =>
    Number((await one(`SELECT count(*)::int AS n FROM public.${table} WHERE workspace_id = $1`, [ws])).n);

  async function workspace(plan = small) {
    const ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, who.userId]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
             VALUES ($1, $2, 'active', 'monthly', 'account', now() - interval '10 days', now() + interval '20 days')
             ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    return ws;
  }
  const contacts = (n: number) => Array.from({ length: n }, () => ({ name: `Contact ${randomUUID().slice(0, 8)}` }));
  const importOf = (ws: string, n: number) => request(app).post('/api/contacts/bulk').send({ workspace_id: ws, contacts: contacts(n) });
  const article = (ws: string) => {
    const slug = `a-${randomUUID().slice(0, 8)}`;
    return request(app).post('/api/knowledge-base/articles').query({ workspaceId: ws }).send({ title: slug, slug, content: '<p>x</p>', locale: 'en' });
  };
  async function drafts(ws: string, n: number) {
    const job = String((await one(
      `INSERT INTO public.ai_kb_jobs (workspace_id, source_kind, source_domain) VALUES ($1, 'workspace_domain', 'acme.test') RETURNING id`, [ws])).id);
    const ids: string[] = [];
    for (let i = 0; i < n; i++) {
      ids.push(String((await one(
        `INSERT INTO public.ai_kb_generated_articles (workspace_id, job_id, title, slug, content_md) VALUES ($1, $2, 'Draft', $3, '<p>new</p>') RETURNING id`,
        [ws, job, `d-${randomUUID().slice(0, 8)}`])).id));
    }
    return { job, ids };
  }
  const statuses = (all: Array<{ status: number }>) => all.map((r) => r.status).sort();

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `plan_counts_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    who.userId = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [who.userId, `o-${who.userId.slice(0, 6)}@test.local`]);
    const plan = async (slug: string, limits: Row) => String((await one(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
       VALUES ($1, $1, $2, $3, $4, true, false, false, 10) RETURNING id`,
      [slug, JSON.stringify({ USD: { monthly: 900, yearly: 9000 } }), JSON.stringify(limits), JSON.stringify({ contacts: true, contact_create: true, contact_import: true })])).id);
    small = await plan('counts-small', { max_contacts: 20, max_kb_articles: 2 });
    open = await plan('counts-open', { max_contacts: -1, max_kb_articles: -1 });

    const { loadConfig } = await import('../../../server/config.js');
    const config = loadConfig();
    const { contactsRouter } = await import('../../../server/routes/contacts.js');
    const { knowledgeBaseRouter } = await import('../../../server/routes/knowledgeBase.js');
    const { aiKbRouter } = await import('../../../server/routes/aiKb.js');
    const { knowledgeRouter } = await import('../../../server/routes/ai-agent/knowledge.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use('/api/contacts', contactsRouter);
    app.use('/api/knowledge-base', knowledgeBaseRouter);
    app.use('/api/ai-kb', aiKbRouter);
    app.use('/api/ai-agent', knowledgeRouter);
    // Open the pool's connections, so the requests below run side by side.
    const { getServiceClient } = await import('../../../server/supabase.js');
    await Promise.all(Array.from({ length: 8 }, () => getServiceClient(config).from('profiles').select('id').limit(1)));
  }, 300_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('imports sent at once: whole ones up to the plan, the rest answer limit_exceeded with nothing written', async () => {
    const ws = await workspace();
    const all = await Promise.all(Array.from({ length: 5 }, () => importOf(ws, 8)));
    expect(statuses(all)).toEqual([200, 200, 403, 403, 403]);
    expect(await count('contacts', ws)).toBe(16);
    for (const r of all.filter((x) => x.status === 403)) {
      expect(r.body).toEqual({
        error: 'limit_exceeded', feature: 'max_contacts', plan: expect.anything(), limit: 20, used: expect.any(Number), requested: 8, inserted: 0, upgrade_required: true,
      });
    }
    expect(all.find((x) => x.status === 200)!.body).toEqual({ ok: true, inserted: 8, skipped_duplicates: 0 });
  });

  it('single creates sent at once for the last places: the places are filled, the rest answer the limit', async () => {
    const ws = await workspace();
    expect((await importOf(ws, 18)).status).toBe(200);
    const all = await Promise.all(contacts(6).map((c) => request(app).post('/api/contacts').send({ workspace_id: ws, ...c, tags: [] })));
    expect(statuses(all)).toEqual([200, 200, 403, 403, 403, 403]);
    expect(await count('contacts', ws)).toBe(20);
    expect(all.find((x) => x.status === 403)!.body).toEqual({
      error: 'Limit reached: max_contacts', feature: 'max_contacts', plan: expect.anything(), limit: 20, used: 20, upgrade_required: true,
    });
    // The answer is the row as the list reads it.
    const made = all.find((x) => x.status === 200)!.body.contact as Row;
    const listed = ((await request(app).get('/api/contacts').query({ workspace_id: ws })).body.contacts as Row[]).find((c) => c.id === made.id)!;
    for (const key of Object.keys(made)) expect(listed[key], key).toEqual(made[key]);
  });

  it('articles from the editor, a learned answer and the AI KB builder sent at once share one limit', async () => {
    const ws = await workspace();
    const { ids } = await drafts(ws, 2);
    const cand = String((await one(
      `INSERT INTO public.ai_agent_learning_candidates (workspace_id, question_text, answer_text, normalized_question)
       VALUES ($1, 'How do refunds work?', 'Within 14 days.', 'how do refunds work') RETURNING id`, [ws])).id);
    const all = await Promise.all([
      article(ws), article(ws), article(ws),
      request(app).post(`/api/ai-kb/generated/${ids[0]}/accept`).send({}),
      request(app).post(`/api/ai-kb/generated/${ids[1]}/publish`).send({}),
      request(app).post(`/api/ai-agent/learning-candidates/${cand}/convert-kb`).send({ title: 'Refunds', answer: 'Within 14 days.' }),
    ]);
    expect(all.filter((r) => r.status < 300)).toHaveLength(2);
    expect(await count('knowledge_base_articles', ws)).toBe(2);
    for (const r of all.filter((x) => x.status >= 300)) {
      expect(r.status).toBe(403);
      expect(r.body).toEqual({
        error: 'Limit reached: max_kb_articles', feature: 'max_kb_articles', plan: 'counts-small', limit: 2, used: 2, upgrade_required: true,
      });
    }
  });

  it('two publish-all runs at once: the plan is filled once, the rest are reported as over the limit', async () => {
    const ws = await workspace();
    const [a, b] = [await drafts(ws, 2), await drafts(ws, 2)];
    const runs = await Promise.all([a, b].map((d) => request(app).post(`/api/ai-kb/jobs/${d.job}/publish-all`).send({})));
    expect(runs.map((r) => r.status)).toEqual([200, 200]);
    expect(runs[0].body.published_count + runs[1].body.published_count).toBe(2);
    expect(runs.flatMap((r) => r.body.failed as Row[]).map((f) => f.error)).toEqual(['limit_reached', 'limit_reached']);
    expect(await count('knowledge_base_articles', ws)).toBe(2);
  });

  it('within the limit, what is taken keeps its own answer: the same person once, a title\'s next free slug', async () => {
    const ws = await workspace();
    const person = { name: 'Sara', email: 'sara@shop.example' };
    const singles = await Promise.all([0, 1, 2].map(() => request(app).post('/api/contacts').send({ workspace_id: ws, ...person })));
    expect(statuses(singles)).toEqual([200, 409, 409]);
    expect(singles.find((r) => r.status === 409)!.body).toEqual({ error: 'contact_exists', field: 'email' });

    const file = [{ name: 'Omid', phone: '+989121234567' }, person];
    const imports = await Promise.all([0, 1].map(() => request(app).post('/api/contacts/bulk').send({ workspace_id: ws, contacts: file })));
    expect(imports.map((r) => r.status)).toEqual([200, 200]);
    expect(imports.map((r) => r.body.inserted).sort()).toEqual([0, 1]);
    expect(await count('contacts', ws)).toBe(2);

    const titled = () => request(app).post('/api/knowledge-base/articles').query({ workspaceId: ws }).send({ title: 'Opening hours', content: '<p>x</p>', locale: 'en' });
    const made = await Promise.all([titled(), titled()]);
    expect(made.map((r) => (r.body.article as Row | undefined)?.slug).sort()).toEqual(['opening-hours', 'opening-hours-2']);
    expect((await titled()).body).toMatchObject({ error: 'Limit reached: max_kb_articles', limit: 2, used: 2 });
  });

  it('a full plan still updates the article a draft is linked to; a plan without a limit writes everything', async () => {
    const ws = await workspace();
    const { ids } = await drafts(ws, 1);
    expect((await request(app).post(`/api/ai-kb/generated/${ids[0]}/accept`).send({})).status).toBe(200);
    expect((await article(ws)).status).toBe(201);
    const again = await one(`SELECT public.ai_kb_apply_within_limit('publish', $1, $2, $3, '<p>newer</p>', 's', 2) AS r`, [ids[0], ws, who.userId]);
    expect(again.r).toMatchObject({ ok: true, status: 'published' });
    expect(await count('knowledge_base_articles', ws)).toBe(2);

    const free = await workspace(open);
    expect(statuses(await Promise.all([importOf(free, 30), importOf(free, 30)]))).toEqual([200, 200]);
    expect(statuses(await Promise.all([article(free), article(free), article(free)]))).toEqual([201, 201, 201]);
    expect(await count('contacts', free)).toBe(60);
  });

  it('the functions: another workspace\'s row, an unknown kind or column refused; the backend\'s only; a second run changes nothing', async () => {
    const [ws, other] = [await workspace(), await workspace()];
    const insert = (kind: string, rows: Row[]) => q(`SELECT public.insert_within_plan_limit($1, $2, $3::jsonb, 5) AS r`, [kind, ws, JSON.stringify(rows)]);
    await expect(insert('contact', [{ workspace_id: ws, name: 'a' }, { workspace_id: other, name: 'b' }])).rejects.toMatchObject({ code: '22023' });
    await expect(insert('contact', [{ name: 'no workspace' }])).rejects.toMatchObject({ code: '22023' });
    await expect(insert('member', [{ workspace_id: ws }])).rejects.toMatchObject({ code: '22023' });
    await expect(insert('contact', [{ workspace_id: ws, not_a_column: 1 }])).rejects.toMatchObject({ code: '42703' });
    expect(await count('contacts', ws)).toBe(0);

    await q(readFileSync('database/migrations/394_plan_count_limits_race_free.sql', 'utf8'));
    for (const fn of ['insert_within_plan_limit(text, uuid, jsonb, integer)', 'ai_kb_apply_within_limit(text, uuid, uuid, uuid, text, text, integer)']) {
      const can = await one(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS backend, has_function_privilege('anon', $1, 'EXECUTE') AS anon,
                                    has_function_privilege('authenticated', $1, 'EXECUTE') AS authenticated`, [`public.${fn}`]);
      expect(can, fn).toEqual({ backend: true, anon: false, authenticated: false });
    }
  });

  it('a database without the functions writes as before', async () => {
    const ws = await workspace();
    await q(`DROP FUNCTION public.insert_within_plan_limit(text, uuid, jsonb, integer)`);
    await q(`DROP FUNCTION public.ai_kb_apply_within_limit(text, uuid, uuid, uuid, text, text, integer)`);
    const { ids } = await drafts(ws, 1);
    expect((await importOf(ws, 3)).body).toEqual({ ok: true, inserted: 3, skipped_duplicates: 0 });
    expect((await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'One' })).body.contact).toMatchObject({ name: 'One' });
    expect((await article(ws)).status).toBe(201);
    expect((await request(app).post(`/api/ai-kb/generated/${ids[0]}/publish`).send({})).status).toBe(200);
    expect((await article(ws)).status).toBe(403);
  });
});

// @vitest-environment node
/**
 * The smart rules' and the AI nudges' 30-day statistics on a real database
 * built by the whole chain, through the routes and the server's own data
 * layer (migration 323b):
 *   - every event, nudge and AI run of the window is counted, however many;
 *   - a rule's figures are its own events only, the nudges' figures theirs;
 *   - another workspace's rows and older ones are left out;
 *   - only the backend's role may run the two functions.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, expect, it, describe } from 'vitest';
import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('smart engagement statistics (real PostgreSQL, whole chain)', () => {
  let chain: FullChainDatabase;
  let app: Express;
  let token: string;
  const [owner, ws, otherWs, ruleA, ruleB, otherRule, nudge] = Array.from({ length: 7 }, () => randomUUID());

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `smart_engagement_stats_${Date.now()}`);
    const { db } = chain;
    // Only the rows the statistics read: no triggers, no foreign keys.
    await db.query('SET session_replication_role = replica');
    await db.query(`INSERT INTO public.profiles (id, email) VALUES ($1, 'stats-owner@test.local')`, [owner]);
    await db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'A', 'stats-a', $3), ($2, 'B', 'stats-b', $3)`, [ws, otherWs, owner]);
    await db.query(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);
    await db.query(`INSERT INTO public.widget_smart_rules (id, workspace_id, name) VALUES ($1, $3, 'a'), ($2, $3, 'b')`, [ruleA, ruleB, ws]);
    const events = (workspace: string, column: 'rule_id' | 'ai_nudge_id', id: string, type: string, count: number, days = 1) => db.query(
      `INSERT INTO public.widget_smart_events (workspace_id, source, ${column}, event_type, idempotency_key, created_at)
       SELECT $1, $2, $3, $4, gen_random_uuid()::text, now() - make_interval(days => $5) FROM generate_series(1, $6)`,
      [workspace, column === 'rule_id' ? 'rule' : 'ai_proactive', id, type, days, count]);
    await events(ws, 'rule_id', ruleA, 'shown', 6000);
    await events(ws, 'rule_id', ruleA, 'opened', 3);
    await events(ws, 'rule_id', ruleA, 'widget_opened', 2);
    await events(ws, 'rule_id', ruleB, 'cta_clicked', 4);
    await events(ws, 'rule_id', ruleB, 'shown', 9, 31);
    await events(otherWs, 'rule_id', otherRule, 'shown', 5);
    await events(ws, 'ai_nudge_id', nudge, 'shown', 5500);
    await events(ws, 'ai_nudge_id', nudge, 'dismissed', 6);
    await db.query(
      `INSERT INTO public.widget_ai_nudges (workspace_id, session_key, topic, message, page_path, created_at)
       SELECT $1::uuid, 's', CASE WHEN g <= 2000 THEN 'pricing' ELSE 'topic ' || (g % 20) END, 'm', CASE WHEN g <= 2100 THEN '/pricing' END, now() - interval '1 day'
         FROM generate_series(1, 2500) g
       UNION ALL SELECT $1, 's', 'old', 'm', '/old', now() - interval '31 days'
       UNION ALL SELECT $2::uuid, 's', 'theirs', 'm', '/theirs', now()`, [ws, otherWs]);
    await db.query(
      `INSERT INTO public.ai_runs (workspace_id, entry_point, customer_charge_irr, operation_idempotency_key, operation_request_hash, created_at)
       SELECT $1::uuid, 'proactive_nudge', 2.5, gen_random_uuid()::text, 'h', now() - interval '1 day' FROM generate_series(1, 5200)
       UNION ALL SELECT $1, 'widget_chat', 1000, gen_random_uuid()::text, 'h', now()
       UNION ALL SELECT $2::uuid, 'proactive_nudge', 1000, gen_random_uuid()::text, 'h', now()`, [ws, otherWs]);
    await db.query('SET session_replication_role = origin');

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = (await import('../../../server/config.js')).loadConfig();
    const { workspaceSmartRulesRouter } = await import('../../../server/routes/workspaceSmartRules.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    token = (await createSession(config as never, { userId: owner, email: 'stats-owner@test.local' })).token;
    app = express();
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/workspaces', workspaceSmartRulesRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  }, 60_000);

  const get = async (path: string) => {
    const res = await request(app).get(`/api/workspaces/${ws}/${path}`).set({ Authorization: `Bearer ${token}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  };

  it('the rules: every event of the window, the rules\' own only', async () => {
    expect((await get('smart-rules/stats')).stats).toEqual({
      [ruleA]: { shown: 6000, opened: 5, dismissed: 0, cta: 0, conversations: 0 },
      [ruleB]: { shown: 0, opened: 0, dismissed: 0, cta: 4, conversations: 0 },
    });
  }, 60_000);

  it('the nudges: every event, nudge and run of the window, and the whole charge', async () => {
    const body = await get('ai-nudge-settings/stats');
    expect(body.counters).toEqual({ shown: 5500, dismissed: 6, cta_clicked: 0, widget_opened: 0, conversation_started: 0 });
    expect(body.nudgesGenerated).toBe(2500);
    expect(body.topTopics).toHaveLength(10);
    expect(body.topTopics[0]).toEqual({ topic: 'pricing', count: 2000 });
    expect(body.topPages).toEqual([{ page: '/pricing', count: 2100 }]);
    expect(body.aiUsage.runs).toBe(5200);
    const { rows } = await chain.db.query(`SELECT public.widget_ai_nudge_stats($1, now() - interval '30 days') AS s`, [ws]);
    expect(Number(rows[0].s.charge_irr)).toBe(13_000);
  }, 60_000);

  it('a workspace without any answers zeros; only the backend\'s role may ask', async () => {
    const { rows } = await chain.db.query(
      `SELECT public.widget_smart_rule_stats($1, now()) AS rules, public.widget_ai_nudge_stats($1, now()) AS nudges`, [randomUUID()]);
    expect(rows[0]).toEqual({ rules: {}, nudges: { events: {}, nudges: 0, topics: [], pages: [], runs: 0, charge_irr: 0 } });
    for (const fn of ['widget_smart_rule_stats', 'widget_ai_nudge_stats']) {
      const { rows: [acl] } = await chain.db.query(
        `SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS service,
                has_function_privilege('anon', $1, 'EXECUTE') AS anon,
                has_function_privilege('authenticated', $1, 'EXECUTE') AS member`, [`public.${fn}(uuid, timestamptz)`]);
      expect(acl).toEqual({ service: true, anon: false, member: false });
    }
  });
});

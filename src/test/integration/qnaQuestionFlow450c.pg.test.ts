// @vitest-environment node
/**
 * 450c — a question of the AI's Q&A that starts a guided flow, through the
 * real panel and widget routes on a database built by the whole chain: saved
 * and taken away by the same rule as a quick topic's (`visitor_flows` for one
 * that is new, what is there already may be sent back), given to the widget
 * only while the flow can be started, named on the flows' page; and before
 * the column is there, everything as it was.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import request from 'supertest';
import { createTranslationPgWorld, everyPlanKeyBut, type Row, type TranslationPgWorld } from './translationPgWorld';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';
const SQL = readFileSync('database/migrations/450c_qna_question_starts_a_flow.sql', 'utf8');
const FLOW = { v: 1, start: 'helpstep', steps: [{ id: 'helpstep', type: 'handoff', text: 'We will take it from here.' }] };

suite('a question that starts a guided flow (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let token: string;
  let forget: () => void;
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);
  const add = (question: string, over: Row = {}) => world.post('/api/ai-agent/qna', { workspaceId: ws, question, answer: 'An answer', locale: 'en', ...over });
  const change = (id: unknown, patch: Row) => world.send('patch', `/api/ai-agent/qna/${id}`, patch);
  const flows = async () => (await world.get(`/api/widget-flows/${ws}`)).body as Row;
  const stored = async (id: unknown) => (await q('SELECT flow_id FROM public.ai_agent_qna WHERE id = $1', [id]))[0].flow_id;
  /** The suggested questions as the widget reads them. */
  async function suggested(): Promise<Row[]> {
    forget();
    const res = await request(world.app).get('/api/widget/ai-agent/qna-suggestions?locale=en').set('Origin', ORIGIN).set('X-Widget-Token', token);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.questions;
  }
  async function live(name: string): Promise<string> {
    const made = (await world.post(`/api/widget-flows/${ws}`, { name, draft: FLOW })).body.flow as Row;
    expect((await world.post(`/api/widget-flows/${ws}/${made.id}/publish`, { expected_version: 1 })).status).toBe(200);
    return made.id as string;
  }
  async function withoutPlan(run: () => Promise<void>) {
    const config = world.config as { selfHostBillingUnlimited: boolean };
    const set = (unlimited: boolean) => {
      process.env.SELF_HOST_BILLING_MODE = unlimited ? 'unlimited' : 'plans';
      config.selfHostBillingUnlimited = unlimited;
      forget();
    };
    const [plan] = await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', '{}', true, $2) RETURNING id`,
      [`p-${randomUUID()}`, JSON.stringify(everyPlanKeyBut('visitor_flows'))]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
      VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
      ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
    set(false);
    try { await run(); } finally { set(true); }
  }

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'qna_question_flow_450c');
    ws = world.ws;
    world.app.use('/api/widget', (await import('../../../server/routes/widget.js')).widgetRouter);
    world.app.use('/api/widget-flows', (await import('../../../server/routes/widgetFlows.js')).widgetFlowsRouter);
    token = (await import('../../../server/services/widget/security.js')).createSessionToken(ws, ORIGIN);
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    forget = () => { invalidateLocal(['all']); __resetWidgetConfigCachesForTests(); clearEntitlementCache(); };
  }, 600_000);
  afterAll(async () => { await world?.close(); });

  it('is given to the widget while its flow is live, and named on the flows\' page', async () => {
    const flow = await live('Returns');
    const plain = (await add('Do you ship abroad?')).body.item as Row;
    expect((await flows()).questions).toBeUndefined();
    const made = await add('How do I return something?', { flow_id: flow.toUpperCase() });
    expect([made.status, made.body.item.flow_id]).toEqual([201, flow]);
    const asked = made.body.item as Row;
    expect(await suggested()).toEqual([{ id: plain.id, question: 'Do you ship abroad?' }, { id: asked.id, question: 'How do I return something?', flow_id: flow }]);
    expect((await flows()).questions).toEqual([{ flow_id: flow, question: 'How do I return something?' }]);

    // Paused, it is an ordinary question; resumed, it starts the flow again.
    await world.post(`/api/widget-flows/${ws}/${flow}/pause`, {});
    expect(await suggested()).toEqual([plain, asked].map(({ id, question }) => ({ id, question })));
    await world.post(`/api/widget-flows/${ws}/${flow}/resume`, {});
    expect((await suggested())[1].flow_id).toBe(flow);

    // Another change leaves it; '' and null take it away; anything else is refused.
    expect((await change(asked.id, { answer: 'Within a month.' })).body.item.flow_id).toBe(flow);
    expect((await change(asked.id, { flow_id: 'returns' })).body).toEqual({ error: 'invalid_params' });
    expect((await add('Another one', { flow_id: 'returns' })).status).toBe(400);
    expect((await change(asked.id, { flow_id: '' })).body.item.flow_id).toBeNull();
    expect((await change(asked.id, { flow_id: flow })).body.item.flow_id).toBe(flow);

    // Deleted, the flow leaves the question.
    await world.send('delete', `/api/widget-flows/${ws}/${flow}`, {});
    expect(await stored(asked.id)).toBe(flow);
    expect((await suggested()).map((s) => s.flow_id)).toEqual([undefined, undefined]);
    await q('DELETE FROM public.ai_agent_qna WHERE workspace_id = $1', [ws]);
  });

  it('without the plan: none for the widget, no new one, and what is there may be sent back or taken away', async () => {
    const [flow, other] = [await live('Support'), await live('Sales')];
    const asked = (await add('Can somebody help me?', { flow_id: flow })).body.item as Row;
    await withoutPlan(async () => {
      expect(await suggested()).toEqual([{ id: asked.id, question: 'Can somebody help me?' }]);
      const refused = { error: 'plan_upgrade_required', denied: ['visitor_flows'] };
      for (const res of [await change(asked.id, { flow_id: other }), await add('A new one', { flow_id: flow })]) expect([res.status, res.body]).toEqual([403, refused]);
      const kept = await change(asked.id, { question: 'Can someone help me?', flow_id: flow });
      expect([kept.status, kept.body.item.question, kept.body.item.flow_id]).toEqual([200, 'Can someone help me?', flow]);
      expect((await change(asked.id, { flow_id: null })).body.item.flow_id).toBeNull();
      expect((await change(asked.id, { flow_id: flow })).status).toBe(403);
      expect((await add('A plain one')).status).toBe(201);
    });
    expect(await q('SELECT question FROM public.ai_agent_qna WHERE workspace_id = $1 ORDER BY created_at', [ws])).toEqual([{ question: 'Can someone help me?' }, { question: 'A plain one' }]);
    await q('DELETE FROM public.ai_agent_qna WHERE workspace_id = $1', [ws]);
  });

  it('before 450c everything is as it was, and a question\'s flow is refused as not ready; the file runs twice', async () => {
    const flow = await live('Later');
    await q('ALTER TABLE public.ai_agent_qna DROP COLUMN flow_id');
    const made = await add('Which sizes do you sell?');
    expect(made.status).toBe(201);
    expect(await suggested()).toEqual([{ id: made.body.item.id, question: 'Which sizes do you sell?' }]);
    expect((await change(made.body.item.id, { answer: 'Online.' })).status).toBe(200);
    for (const res of [await add('How much is delivery?', { flow_id: flow }), await change(made.body.item.id, { flow_id: flow })]) {
      expect([res.status, res.body]).toEqual([409, { error: 'flows_migration_required' }]);
    }
    expect((await flows())).toMatchObject({ available: true, planned: true });
    for (let i = 0; i < 2; i += 1) await world.base.db.query(SQL);
    expect(await stored(made.body.item.id)).toBeNull();
    expect((await change(made.body.item.id, { flow_id: flow })).body.item.flow_id).toBe(flow);
    expect((await suggested())[0].flow_id).toBe(flow);
  });
});

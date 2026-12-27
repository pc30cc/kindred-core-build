// @vitest-environment node
/**
 * The widget's guided flows (migration 462b; docs/visitor-widget/P3B.md §4)
 * through the real panel and widget routes, on a database built by the whole
 * chain: writing, publishing and bringing back a flow, over whose version; a
 * visitor's way through one, which makes no conversation until somebody has to
 * take over; the summary and the hand-over, once, whatever is sent twice or
 * was left half written; a form, the AI, a message typed in between, the
 * leave-a-message form; the plan, a pause, another visitor; an export and an
 * erasure.
 *
 * The visitor is a signed one, the owner has a real session. Only the push,
 * the owners' mail and the storage's bytes are caught.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { cleanFlowDocument, flowStepItemId } from '../../../shared/widgetFlows';
import { sourceHash } from '../../../server/services/contentTranslation/hash.js';
import { createTranslationPgWorld, everyPlanKeyBut, type Row, type TranslationPgWorld } from './translationPgWorld';

const told = vi.hoisted(() => ({ push: [] as Array<Record<string, unknown>>, mail: [] as Array<Record<string, unknown>>, deleted: [] as string[], uploaded: [] as string[] }));
vi.mock('../../../server/services/push/index.js', async (original) => ({
  ...(await original<object>()), notifyInboundMessage: async (_c: unknown, input: Record<string, unknown>) => { told.push.push(input); },
}));
vi.mock('../../../server/services/widget/offlineNotice.js', async (original) => ({
  ...(await original<object>()), notifyOfflineCapture: async (_c: unknown, _ws: string, input: Record<string, unknown>) => { told.mail.push(input); },
}));
vi.mock('../../../server/services/storage/index.js', async (original) => ({
  ...(await original<object>()),
  uploadForOwner: async (_c: unknown, input: { fileKey: string }) => { told.uploaded.push(input.fileKey); return { success: true, fileKey: input.fileKey }; },
  deleteForOwner: async (_c: unknown, _o: unknown, key: string) => { told.deleted.push(key); return { success: true }; },
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

/** The files of a store-only zip, by name. */
function unzip(buffer: Buffer): Record<string, string> {
  const out: Record<string, string> = {};
  for (let at = 0; buffer.readUInt32LE(at) === 0x04034b50;) {
    const [size, name] = [buffer.readUInt32LE(at + 18), buffer.readUInt16LE(at + 26)];
    out[buffer.toString('utf8', at + 30, at + 30 + name)] = buffer.toString('utf8', at + 30 + name, at + 30 + name + size);
    at += 30 + name + size;
  }
  return out;
}
const goto = (step: string) => ({ type: 'goto', step });
/** Asks what it is about; an order goes on to a second question, a person is one tap away. */
const TOPICS = {
  v: 1, start: 'topicask',
  steps: [
    { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [
      { id: 'orderpick', label: 'An order', action: goto('whenask1') },
      { id: 'otherpick', label: 'Something else', action: goto('teamstep') },
      { id: 'donepick1', label: 'Nothing', action: goto('goodbye1') },
    ] },
    { id: 'whenask1', type: 'choices', text: 'When did you order?', style: 'buttons', choices: [
      { id: 'todaypick', label: 'Today', action: goto('teamstep') },
      { id: 'agopick01', label: 'Long ago', action: { type: 'handoff' } },
    ] },
    { id: 'teamstep', type: 'handoff', text: 'We will take it from here.' },
    { id: 'goodbye1', type: 'finish', text: 'Glad to help.' },
  ],
};
const order = { id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required', editable: true };

suite('guided flows, by the routes (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let token: string;
  let credential: (visitor: string) => string;
  let forget: () => void;
  let address = '45.33.40.1';
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);
  const panel = (path = '') => `/api/widget-flows/${ws}${path}`;

  const as = (visitor: string | null) => {
    const call = (method: 'get' | 'post', path: string, body?: Row) => {
      let r = request(world.app)[method](`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', token).set('X-Forwarded-For', address);
      if (visitor) r = r.set('x-widget-visitor', credential(visitor));
      return body ? r.send({ workspace_id: ws, ...body }) : r;
    };
    return { id: visitor!, get: (p: string) => call('get', p), post: (p: string, b: Row) => call('post', p, b) };
  };
  type Visitor = ReturnType<typeof as>;

  async function create(draft: unknown, name = 'Help'): Promise<Row> {
    const made = await world.post(panel(), { name, draft });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.flow;
  }
  async function live(draft: unknown, name = 'Help'): Promise<Row> {
    const flow = await create(draft, name);
    const out = await world.post(panel(`/${flow.id}/publish`), { expected_version: flow.draft_version });
    expect(out.status, JSON.stringify(out.body)).toBe(200);
    forget();
    return out.body.flow;
  }
  async function start(visit: Visitor, flow: Row, over: Row = {}): Promise<Row> {
    const res = await visit.post('/flows/start', { flow_id: flow.id, start_id: randomUUID(), locale: 'en', ...over });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.state;
  }
  const press = (visit: Visitor, state: Row, act: Row, over: Row = {}) =>
    visit.post(`/flows/runs/${state.run_id}/act`, { action_id: randomUUID(), step: state.step, node: state.node, conversation_id: null, locale: 'en', ...act, ...over });
  async function did(visit: Visitor, state: Row, act: Row, over: Row = {}): Promise<Row> {
    const res = await press(visit, state, act, over);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.state;
  }
  const messages = (conversation: unknown) => q(
    `SELECT id, sender_type::text, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type <> 'system' ORDER BY created_at, id`, [conversation]);
  const said = async (conversation: unknown) => (await messages(conversation)).map((m) => [m.sender_type, m.body]);
  const chatsOf = (visitor: string) => q(
    `SELECT c.id, c.status, c.metadata, c.assigned_to FROM public.conversations c LEFT JOIN public.contacts p ON p.id = c.contact_id
      WHERE c.workspace_id = $1 AND $2 IN (c.metadata->>'visitor_id', p.metadata->>'visitor_id') ORDER BY c.created_at`, [ws, visitor]);
  const runOf = async (id: unknown) => (await q(`SELECT * FROM public.widget_flow_runs WHERE id = $1`, [id]))[0];
  const newVisitor = () => as(randomUUID());

  async function closed(run: () => Promise<void>) {
    await q(`UPDATE public.widget_settings SET business_hours = '{"enabled": true, "weekly": {}}' WHERE workspace_id = $1`, [ws]);
    forget();
    try { await run(); } finally { await q(`UPDATE public.widget_settings SET business_hours = '{}' WHERE workspace_id = $1`, [ws]); forget(); }
  }
  async function withoutPlan(run: () => Promise<void>, entitlements: Row = {}) {
    const config = world.config as { selfHostBillingUnlimited: boolean };
    const set = (unlimited: boolean) => {
      process.env.SELF_HOST_BILLING_MODE = unlimited ? 'unlimited' : 'plans';
      config.selfHostBillingUnlimited = unlimited;
      forget();
    };
    const [plan] = await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', '{}', true, $2) RETURNING id`, [`p-${randomUUID()}`, JSON.stringify(entitlements)]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
      VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
      ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
    set(false);
    try { await run(); } finally { set(true); }
  }

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'widget_flows_routes');
    ws = world.ws;
    const { widgetRouter } = await import('../../../server/routes/widget.js');
    world.app.use('/api/widget', widgetRouter);
    world.app.use('/api/contacts', (await import('../../../server/routes/contacts.js')).contactsRouter);
    world.app.use('/api/widget-forms', (await import('../../../server/routes/widgetForms.js')).widgetFormsRouter);
    world.app.use('/api/widget-flows', (await import('../../../server/routes/widgetFlows.js')).widgetFlowsRouter);
    world.app.use('/api/workspaces', (await import('../../../server/routes/workspaceSmartRules.js')).workspaceSmartRulesRouter);
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    token = createSessionToken(ws, ORIGIN);
    credential = (v) => issueVisitorCredential({ v, w: ws, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    const { invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');
    forget = () => { invalidateLocal(['all']); invalidateDepartmentCache(ws); __resetWidgetConfigCachesForTests(); clearEntitlementCache(); };
    await q(`UPDATE public.widget_settings SET chat_enabled = true, locale = 'en' WHERE workspace_id = $1`, [ws]);
    await q(`INSERT INTO public.widget_prechat_settings (workspace_id, require_email) VALUES ($1, false) ON CONFLICT (workspace_id) DO UPDATE SET require_email = false`, [ws]);
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  let tests = 0;
  beforeEach(async () => {
    address = `45.33.40.${++tests}`;
    told.push.length = told.mail.length = told.deleted.length = told.uploaded.length = 0;
    await q(`DELETE FROM public.widget_flows WHERE workspace_id = $1`, [ws]);
    forget();
  });

  describe('the panel', () => {
    it('writes a draft, publishes it, and says when the draft is not what visitors get', async () => {
      const flow = await create(TOPICS);
      expect(flow).toMatchObject({ name: 'Help', status: 'draft', steps: 4, draft_version: 1, live_revision: null, changed: false, images: {}, validation: { problems: [] } });
      const listed = async () => (await world.get(panel())).body;
      expect(await listed()).toMatchObject({ available: true, planned: true, limit: 20, flows: [{ id: flow.id, status: 'draft' }] });
      const published = await world.post(panel(`/${flow.id}/publish`), { expected_version: 1 });
      expect(published.body.flow).toMatchObject({ status: 'live', live_revision: 1, changed: false });
      const words = structuredClone(TOPICS);
      words.steps[0].text = 'How can we help?';
      const saved = await world.send('put', panel(`/${flow.id}`), { expected_version: 1, draft: words, name: ' New  name ' });
      expect(saved.body.flow).toMatchObject({ name: 'New name', draft_version: 2, live_revision: 1, changed: true });
      expect((await listed()).flows[0]).toMatchObject({ changed: true });
      // What visitors get is still the published one.
      expect((await start(newVisitor(), flow)).blocks).toMatchObject([{ text: 'What is it about?' }]);

      await world.post(panel(`/${flow.id}/publish`), { expected_version: 2 });
      expect((await world.get(panel(`/${flow.id}/revisions`))).body.revisions).toMatchObject([
        { revision: 2, by: 'Owner', steps: 4, live: true }, { revision: 1, live: false }]);
      const restored = await world.post(panel(`/${flow.id}/restore`), { revision: 1, expected_version: 2 });
      expect(restored.body.flow).toMatchObject({ draft_version: 3, live_revision: 2, changed: true, draft: { steps: [{ text: 'What is it about?' }, {}, {}, {}] } });
      expect((await world.post(panel(`/${flow.id}/restore`), { revision: 9, expected_version: 3 })).body).toEqual({ error: 'revision_not_found' });
      const audit = await q(`SELECT action, new_value FROM public.audit_logs WHERE entity_id = $1 ORDER BY created_at`, [flow.id]);
      expect(audit.map((a) => a.action)).toEqual(['created', 'published', 'updated', 'published', 'restored'].map((v) => `widget_flow.${v}`));
      expect(JSON.stringify(audit)).not.toContain('How can we help');
    });

    it('never writes over another editor, in a save, a publish or a restore', async () => {
      const flow = await create(TOPICS);
      await world.send('put', panel(`/${flow.id}`), { expected_version: 1, name: 'Theirs' });
      for (const res of [
        await world.send('put', panel(`/${flow.id}`), { expected_version: 1, name: 'Mine' }),
        await world.post(panel(`/${flow.id}/publish`), { expected_version: 1 }),
        await world.post(panel(`/${flow.id}/restore`), { expected_version: 1, revision: 1 }),
      ]) expect([res.status, res.body]).toMatchObject([409, { error: 'flow_conflict', flow: { name: 'Theirs', draft_version: 2, draft: { start: 'topicask' } } }]);
      const both = await Promise.all(['A', 'B'].map((name) => world.send('put', panel(`/${flow.id}`), { expected_version: 2, name })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('refuses what cannot be saved or published, and says where', async () => {
      const bad = structuredClone(TOPICS) as { steps: Row[] };
      bad.steps[1].id = 'topicask';
      expect((await world.post(panel(), { name: 'X', draft: bad })).body).toEqual({ error: 'flow_invalid', problem: 'duplicate_id', step: 'topicask' });
      expect((await world.post(panel(), { name: '  ' })).body).toEqual({ error: 'invalid_request' });
      const empty = await world.post(panel(), { name: 'Empty' });
      const refused = await world.post(panel(`/${empty.body.flow.id}/publish`), { expected_version: 1 });
      expect([refused.status, refused.body]).toEqual([422, { error: 'flow_not_publishable', problems: [{ problem: 'no_steps' }], warnings: [] }]);
      const slug = `a-${randomUUID()}`;
      await q(`INSERT INTO public.knowledge_base_articles (workspace_id, title, slug, content, status, visible_in_widget) VALUES ($1, 'Returns', $2, 'x', 'draft', true)`, [ws, slug]);
      const reads = { v: 1, start: 'readstep', steps: [{ id: 'readstep', type: 'choices', text: 'Read this', style: 'quick', choices: [
        { id: 'openpick1', label: 'Returns', action: { type: 'open_article', slug } }, { id: 'teampick1', label: 'Ask', action: { type: 'handoff' } }] }] };
      const flow = await create(reads);
      expect((flow.validation as Row).problems).toEqual([{ problem: 'article_missing', step: 'readstep', at: 'choices.openpick1' }]);
      await q(`UPDATE public.knowledge_base_articles SET status = 'published' WHERE slug = $1`, [slug]);
      expect((await world.get(panel(`/${flow.id}`))).body.flow.validation.problems).toEqual([]);
      for (const path of ['/nope', `/${randomUUID()}`]) expect((await world.get(panel(path))).body).toEqual({ error: 'flow_not_found' });
    });

    it('a step that asks for a ticket needs tickets in the plan, and says while they are switched off', async () => {
      const draft = { v: 1, start: 'ticketst', steps: [{ id: 'ticketst', type: 'ticket', text: 'Write it down for us.', department_id: '' }] };
      const flow = await create(draft);
      const publish = () => world.post(panel(`/${flow.id}/publish`), { expected_version: 1 });
      await withoutPlan(async () => {
        const refused = await publish();
        expect([refused.status, refused.body]).toEqual([422, { error: 'flow_not_publishable', problems: [{ problem: 'tickets_not_in_plan', step: 'ticketst' }], warnings: [] }]);
      }, { widget_chat: true, visitor_flows: true });
      expect((await publish()).body.flow).toMatchObject({ status: 'live', validation: { problems: [], warnings: [{ problem: 'tickets_off', step: 'ticketst' }] } });
      await q(`UPDATE public.widget_settings SET ticket_mode = 'both' WHERE workspace_id = $1`, [ws]);
      try {
        expect((await world.get(panel(`/${flow.id}`))).body.flow.validation).toEqual({ problems: [], warnings: [] });
      } finally {
        await q(`UPDATE public.widget_settings SET ticket_mode = 'off' WHERE workspace_id = $1`, [ws]);
      }
    });

    it('a pause stops it, a resume checks what is live, a copy is a draft, twenty are the most', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const paused = await world.post(panel(`/${flow.id}/pause`), {});
      expect(paused.body.flow).toMatchObject({ status: 'paused', live_revision: 1 });
      expect((await visit.post('/flows/start', { flow_id: flow.id, start_id: randomUUID(), locale: 'en' })).body).toEqual({ error: 'flow_not_found' });
      expect((await world.post(panel(`/${flow.id}/resume`), {})).body.flow.status).toBe('live');
      await start(visit, flow);
      const copy = await world.post(panel(`/${flow.id}/duplicate`), { name: 'Copy' });
      expect([copy.status, copy.body.flow]).toMatchObject([201, { name: 'Copy', status: 'draft', live_revision: null, steps: 4 }]);
      expect((await world.post(panel(`/${copy.body.flow.id}/resume`), {})).body).toEqual({ error: 'revision_not_found' });
      await q(`INSERT INTO public.widget_flows (workspace_id, name, draft) SELECT $1, 'F' || i, '{"v":1,"start":"","steps":[]}' FROM generate_series(1, 18) i`, [ws]);
      for (const res of [await world.post(panel(), { name: 'More' }), await world.post(panel(`/${flow.id}/duplicate`), { name: 'More' })]) {
        expect([res.status, res.body]).toEqual([409, { error: 'flow_limit' }]);
      }
      expect((await world.send('delete', panel(`/${flow.id}`), {})).status).toBe(204);
      expect((await world.get(panel(`/${flow.id}`))).status).toBe(404);
    });

    it('a picture stays while a draft or a revision names it, and one that was deleted is refused', async () => {
      const flow = await create(TOPICS);
      const up = await world.post(panel(`/${flow.id}/images`), { contentType: 'image/png', data: PNG, fileName: 'a.png' });
      expect(up.status, JSON.stringify(up.body)).toBe(201);
      const { key } = up.body as { key: string };
      expect(key).toMatch(new RegExp(`^workspace/${ws}/widget/flow/[0-9a-f-]{36}-card\\.png$`));
      expect((await world.post(panel(`/${flow.id}/images`), { contentType: 'image/svg+xml', data: PNG })).status).toBe(415);
      const cards = { v: 1, start: 'cardstep', steps: [{ id: 'cardstep', type: 'cards', text: '', cards: [
        { id: 'cardone1', title: 'Plan', image_key: key, image_alt: 'A plan', actions: [{ id: 'cardpick1', label: 'Ask', action: { type: 'handoff' } }] }] }] };
      const saved = await world.send('put', panel(`/${flow.id}`), { expected_version: 1, draft: cards });
      expect(Object.keys(saved.body.flow.images)).toEqual([key]);
      await world.post(panel(`/${flow.id}/publish`), { expected_version: 2 });
      await world.send('put', panel(`/${flow.id}`), { expected_version: 2, draft: TOPICS });
      expect(told.deleted).toEqual([]);
      await world.send('delete', panel(`/${flow.id}`), {});
      expect(told.deleted).toEqual([key]);
      await q(`INSERT INTO public.storage_usage_logs (workspace_id, file_key, operation, success, provider_name) VALUES ($1, $2, 'delete', true, 'local')`, [ws, key]);
      const old = await world.post(panel(), { name: 'Old tab', draft: cards });
      expect([old.status, old.body]).toEqual([400, { error: 'flow_invalid', problem: 'image_deleted', step: 'cardstep', at: 'cards.cardone1.image' }]);
    });

    it('without the plan nothing is written or started; reading, a pause and a delete stay', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const state = await start(visit, flow);
      const rule = { name: 'R', presentation_config: { mode: 'launcher_nudge', action: 'start_flow', flow_id: flow.id } };
      await withoutPlan(async () => {
        const denied = { error: 'plan_upgrade_required', denied: ['visitor_flows'] };
        for (const res of [
          await world.post(panel(), { name: 'X' }), await world.send('put', panel(`/${flow.id}`), { expected_version: 1, name: 'X' }),
          await world.post(panel(`/${flow.id}/publish`), { expected_version: 1 }), await world.post(panel(`/${flow.id}/duplicate`), { name: 'X' }),
          await world.post(panel(`/${flow.id}/restore`), { expected_version: 1, revision: 1 }), await world.post(panel(`/${flow.id}/images`), { contentType: 'image/png', data: PNG }),
          await world.post(`/api/workspaces/${ws}/smart-rules`, rule),
        ]) expect([res.status, res.body]).toEqual([403, denied]);
        expect((await world.get(panel())).body).toMatchObject({ planned: false, flows: [{ id: flow.id }] });
        expect((await world.get(panel(`/${flow.id}`))).status).toBe(200);
        expect((await visit.post('/flows/start', { flow_id: flow.id, start_id: randomUUID(), locale: 'en' })).status).toBe(404);
        expect((await visit.get('/flows/current?locale=en')).body).toEqual({ state: null });
        const over = await press(visit, state, { do: 'choose', choice: 'orderpick' });
        expect([over.status, over.body]).toMatchObject([410, { error: 'flow_ended', state: { status: 'ended', outcome: 'replaced' } }]);
        expect((await world.post(panel(`/${flow.id}/pause`), {})).body.flow.status).toBe('paused');
        expect((await world.post(panel(`/${flow.id}/resume`), {})).status).toBe(403);
        expect((await world.send('delete', panel(`/${flow.id}`), {})).status).toBe(204);
      }, { widget_chat: true });
    });

    it('a smart rule may keep its flow without the plan, and is published only with a flow of this workspace', async () => {
      const flow = await live(TOPICS);
      const rules = `/api/workspaces/${ws}/smart-rules`;
      const rule = (flowId: string) => ({ presentation_config: { mode: 'launcher_nudge', action: 'start_flow', flow_id: flowId } });
      const full = { name: 'Flow', content_config: { default_locale: 'en', locales: { en: { title: 'Help', body: 'Need help?', cta_label: 'Yes' } } } };
      const made = await world.post(rules, { ...full, ...rule(flow.id as string) });
      expect(made.status, JSON.stringify(made.body)).toBe(200);
      const path = `${rules}/${made.body.rule.id}`;
      const published = await world.post(`${path}/publish`, {});
      expect(published.status, JSON.stringify(published.body)).toBe(200);
      await withoutPlan(async () => {
        expect((await world.send('patch', path, { name: 'Renamed', ...rule(flow.id as string) })).status).toBe(200);
        expect((await world.post(`${path}/publish`, {})).status).toBe(200);
        expect((await world.send('patch', path, rule(randomUUID()))).body).toEqual({ error: 'plan_upgrade_required', denied: ['visitor_flows'] });
      });
      await world.send('patch', path, rule(randomUUID()));
      const missing = await world.post(`${path}/publish`, {});
      expect([missing.status, missing.body]).toEqual([404, { error: 'flow_not_found' }]);
    });
  });

  describe('a visitor', () => {
    it('chooses, goes back and reads without a conversation, and never does a step twice', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const [startId, action] = [randomUUID(), randomUUID()];
      const first = await start(visit, flow, { start_id: startId });
      expect(first).toMatchObject({ flow_id: flow.id, step: 0, node: 'topicask', status: 'active', outcome: null, can_back: false, conversation_id: null });
      expect(await start(visit, flow, { start_id: startId })).toEqual(first);
      // The same flow asked for again is taken up where it stands.
      expect((await start(visit, flow)).run_id).toBe(first.run_id);
      const when = await did(visit, first, { do: 'choose', choice: 'orderpick' }, { action_id: action });
      expect(when).toMatchObject({ step: 1, node: 'whenask1', can_back: true });
      expect(await did(visit, first, { do: 'choose', choice: 'orderpick' }, { action_id: action })).toEqual(when);
      const late = await press(visit, first, { do: 'choose', choice: 'otherpick' });
      expect([late.status, late.body]).toEqual([409, { error: 'flow_stale', state: when }]);
      expect((await press(visit, when, { do: 'choose', choice: 'otherpick' })).body.error).toBe('flow_stale');
      expect((await press(visit, when, { do: 'choose', choice: 'NO' })).body).toEqual({ error: 'invalid_request' });
      expect((await visit.get('/flows/current?locale=en')).body.state).toEqual(when);
      const back = await did(visit, when, { do: 'back' });
      expect(back).toMatchObject({ step: 2, node: 'topicask', can_back: false });
      const twice = await Promise.all([press(visit, back, { do: 'choose', choice: 'orderpick' }), press(visit, back, { do: 'choose', choice: 'orderpick' })]);
      expect(twice.map((r) => r.status).sort()).toEqual([200, 409]);
      const done = await did(visit, await did(visit, twice.find((r) => r.status === 200)!.body.state, { do: 'restart' }), { do: 'choose', choice: 'donepick1' });
      expect(done).toMatchObject({ status: 'ended', outcome: 'finished', conversation_id: null });
      expect((await press(visit, done, { do: 'restart' })).body).toMatchObject({ error: 'flow_ended', state: { outcome: 'finished' } });
      expect(await chatsOf(visit.id)).toEqual([]);
      expect(told.push).toEqual([]);
    });

    it('is handed over once: the summary, what they picked last, and a chat that waits for the team', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const when = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
      const action = randomUUID();
      const sent = await Promise.all([1, 2, 3].map(() => press(visit, when, { do: 'choose', choice: 'todaypick' }, { action_id: action })));
      expect(sent.map((r) => r.status)).toEqual([200, 200, 200]);
      const state = (await visit.get('/flows/current?locale=en')).body.state as Row;
      expect(state).toMatchObject({ status: 'ended', outcome: 'human', node: 'teamstep' });
      const chats = await chatsOf(visit.id);
      expect(chats.map((c) => c.id)).toEqual([state.conversation_id]);
      expect(await said(state.conversation_id)).toEqual([
        ['bot', 'Chosen in the guided steps\nWhat is it about? An order\nWhen did you order? Today'], ['contact', 'Today']]);
      const [summary, own] = await messages(state.conversation_id);
      expect(summary.metadata).toMatchObject({ kind: 'flow_summary', v: 1, run_id: state.run_id });
      expect(own.metadata).toMatchObject({ source: 'widget', visitor_id: visit.id });
      expect(told.push.map((p) => p.text)).toEqual(['Today']);
      expect(await runOf(state.run_id)).toMatchObject({ settled_step: 2, conversation_id: state.conversation_id, summary_message_id: summary.id });
      expect((chats[0].metadata as Row).ai_state).toBe('needs_human');

      const runs = await world.get(panel(`/runs?conversation_id=${state.conversation_id}`));
      expect(runs.body.runs).toMatchObject([{ flow_name: 'Help', revision: 1, outcome: 'human', lines: [
        { step: 'topicask', question: 'What is it about?', answer: 'An order' }, { step: 'whenask1', question: 'When did you order?', answer: 'Today' }] }]);
      expect(JSON.stringify(runs.body)).not.toContain(visit.id);
      expect((await world.get(panel(`/runs?conversation_id=${randomUUID()}`))).status).toBe(404);
      expect((await world.get(panel('/runs'))).status).toBe(400);
    });

    it('finishes on a read what a crash left, without saying anything twice', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const state = await did(visit, await start(visit, flow), { do: 'choose', choice: 'otherpick' });
      const before = await said(state.conversation_id);
      for (const lost of [
        `UPDATE public.widget_flow_runs SET settled_step = 0`,
        `UPDATE public.widget_flow_runs SET settled_step = 0, conversation_id = NULL, summary_message_id = NULL`,
      ]) {
        await q(`${lost} WHERE id = $1`, [state.run_id]);
        expect((await visit.get('/flows/current?locale=en')).body.state).toEqual(state);
        expect(await said(state.conversation_id)).toEqual(before);
      }
      await q(`DELETE FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'contact'`, [state.conversation_id]);
      await q(`UPDATE public.widget_flow_runs SET settled_step = 0 WHERE id = $1`, [state.run_id]);
      await visit.get('/flows/current?locale=en');
      expect(await said(state.conversation_id)).toEqual(before);
      expect((await chatsOf(visit.id))).toHaveLength(1);
    });

    it('goes on in the chat they have; asking for a person says so in their words', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const message = await visit.post('/message', { message: 'Hello', client_message_id: randomUUID() });
      expect(message.status, JSON.stringify(message.body)).toBe(200);
      const [chat] = await chatsOf(visit.id);
      const state = await did(visit, await start(visit, flow), { do: 'human' }, { conversation_id: chat.id });
      expect(state).toMatchObject({ outcome: 'human', conversation_id: chat.id });
      expect(await said(chat.id)).toEqual([['contact', 'Hello'], ['contact', 'Talk to a person']]);
    });

    it('nobody there: no conversation, until the leave-a-message form is sent', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      await closed(async () => {
        const state = await did(visit, await start(visit, flow), { do: 'choose', choice: 'otherpick' });
        expect(state).toMatchObject({ status: 'active', outcome: 'offline', conversation_id: null });
        expect(await chatsOf(visit.id)).toEqual([]);
        const left = await visit.post('/offline-messages', { message: 'Call me back', email: 'someone@example.test', flow_run: state.run_id, locale: 'en' });
        expect(left.status, JSON.stringify(left.body)).toBe(200);
        expect(await said(left.body.conversation_id)).toEqual([
          ['bot', 'Chosen in the guided steps\nWhat is it about? Something else'], ['contact', 'Call me back']]);
        expect(await runOf(state.run_id)).toMatchObject({ status: 'ended', outcome: 'offline', conversation_id: left.body.conversation_id });
      });
    });

    it('a message typed in between ends it, after its summary; one that is not theirs is no flow', async () => {
      const flow = await live(TOPICS);
      const [visit, other] = [newVisitor(), newVisitor()];
      const state = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
      const foreign = await other.post('/message', { message: 'Mine', client_message_id: randomUUID(), flow_run: state.run_id });
      expect(foreign.status).toBe(200);
      expect(await said((await chatsOf(other.id))[0].id)).toEqual([['contact', 'Mine']]);
      const body = { message: 'It is broken', client_message_id: randomUUID(), flow_run: state.run_id };
      for (let i = 0; i < 2; i += 1) expect((await visit.post('/message', body)).status).toBe(200);
      const [chat] = await chatsOf(visit.id);
      expect(await said(chat.id)).toEqual([['bot', 'Chosen in the guided steps\nWhat is it about? An order'], ['contact', 'It is broken']]);
      expect(await runOf(state.run_id)).toMatchObject({ status: 'ended', outcome: 'message', conversation_id: chat.id });
      expect((await visit.post('/message', { message: 'Hi', client_message_id: randomUUID(), flow_run: 'nonsense', conversation_id: chat.id })).status).toBe(200);
      expect((await other.post(`/flows/runs/${state.run_id}/act`, { action_id: randomUUID(), step: 1, node: 'whenask1', locale: 'en', do: 'back' })).body).toEqual({ error: 'flow_not_found' });
      expect((await as(null).get('/flows/current?locale=en')).status).toBe(401);
    });

    it('a department they choose goes with the chat, in the words of the workspace', async () => {
      const [department] = await q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Sales') RETURNING id`, [ws]);
      const [second] = await q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Repairs') RETURNING id`, [ws]);
      for (const d of [department, second]) await q(`INSERT INTO public.workspace_department_members (department_id, user_id, workspace_id) VALUES ($1, $2, $3)`, [d.id, world.owner, ws]);
      const flow = await live({ v: 1, start: 'whostep1', steps: [
        { id: 'whostep1', type: 'department', text: 'Who do you need?', departments: [], next: 'teamstep' }, { id: 'teamstep', type: 'handoff', text: '' }] });
      const visit = newVisitor();
      const first = await start(visit, flow);
      expect(JSON.stringify(first.blocks)).toContain('Repairs');
      expect((await press(visit, first, { do: 'department', department_id: randomUUID() })).status).toBe(409);
      const state = await did(visit, first, { do: 'department', department_id: second.id });
      expect(state).toMatchObject({ outcome: 'human', department_id: second.id });
      expect(await said(state.conversation_id)).toEqual([['bot', 'Chosen in the guided steps\nWho do you need? Repairs'], ['contact', 'Repairs']]);
      expect((await messages(state.conversation_id))[1].metadata).toMatchObject({ department_id: second.id });
      expect((await chatsOf(visit.id))[0].metadata).toMatchObject({ department_id: second.id });
      await q(`DELETE FROM public.workspace_departments WHERE workspace_id = $1`, [ws]);
    });

    it('a form on the way: refused answers move nothing, sent ones are kept once and the team has them', async () => {
      const form = (await world.post(`/api/widget-forms/${ws}`, { placement: 'chat', name: 'Order', document: { title: 'Your order', intro: '', fields: [order] } })).body.form as Row;
      const flow = await live({ v: 1, start: 'topicask', steps: [
        { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [{ id: 'orderpick', label: 'An order', action: goto('formstep') }] },
        { id: 'formstep', type: 'form', text: 'Tell us more', form_id: form.id, next: 'moreask1' },
        { id: 'moreask1', type: 'choices', text: 'Anything else?', style: 'quick', choices: [{ id: 'nopick001', label: 'No', action: goto('goodbye1') }] },
        { id: 'goodbye1', type: 'finish', text: 'Thank you' }] });
      const visit = newVisitor();
      const at = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
      expect((at.blocks as Row[]).at(-1)).toMatchObject({ step: 'formstep', form: { id: form.id, revision: 1 } });
      const answers = (over: Row = {}) => ({ do: 'form', client_submission_id: randomUUID(), revision: 1, answers: { orderno1: 'A-77' }, ...over });
      const refused = await press(visit, at, answers({ answers: {} }));
      expect([refused.status, refused.body]).toEqual([400, { error: 'field_required', field: 'orderno1', form: true }]);
      expect((await press(visit, at, answers({ revision: 7 }))).body).toMatchObject({ error: 'form_changed', form: { revision: 1 } });
      expect(await chatsOf(visit.id)).toEqual([]);

      const [body, action] = [answers(), randomUUID()];
      const sent = await did(visit, at, body, { action_id: action });
      expect(sent).toMatchObject({ node: 'moreask1', status: 'active' });
      expect(await did(visit, at, body, { action_id: action })).toEqual(sent);
      const chat = sent.conversation_id;
      const texts = await said(chat);
      expect(texts[0]).toEqual(['bot', 'Chosen in the guided steps\nWhat is it about? An order']);
      expect(texts[1][0]).toBe('contact');
      expect(texts[1][1]).toContain('A-77');
      expect(texts).toHaveLength(2);
      expect(await world.count(`SELECT count(*)::int AS n FROM public.widget_form_submissions WHERE visitor_id = $1`, [visit.id])).toBe(1);
      expect(((await chatsOf(visit.id))[0].metadata as Row).ai_state).toBe('needs_human');
      // It goes on: the same summary says the new answer, and nothing else is written.
      const done = await did(visit, sent, { do: 'choose', choice: 'nopick001' });
      expect(done).toMatchObject({ status: 'ended', outcome: 'finished', conversation_id: chat });
      expect((await said(chat))).toEqual([['bot', 'Chosen in the guided steps\nWhat is it about? An order\nAnything else? No'], texts[1]]);
    });

    it('a plan with every key but the forms: the step that asks one is the team instead, for who comes to it and for who had it open', async () => {
      const form = (await world.post(`/api/widget-forms/${ws}`, { placement: 'chat', name: 'Order 4', document: { title: 'Your order', intro: '', fields: [order] } })).body.form as Row;
      const flow = await live({ v: 1, start: 'topicask', steps: [
        { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [{ id: 'orderpick', label: 'An order', action: goto('formstep') }] },
        { id: 'formstep', type: 'form', text: 'Tell us more', form_id: form.id, next: 'goodbye1' }, { id: 'goodbye1', type: 'finish', text: 'Thank you' }] });
      const comes = async (visit: Visitor) => did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
      const [open, late] = [newVisitor(), newVisitor()];
      const at = await comes(open);
      expect((at.blocks as Row[]).at(-1)).toMatchObject({ step: 'formstep', form: { id: form.id } });
      await withoutPlan(async () => {
        const team = { node: 'formstep', status: 'ended', outcome: 'human' };
        const state = await comes(late);
        expect(state).toMatchObject(team);
        expect((state.blocks as Row[]).some((block) => block.form)).toBe(false);
        expect(await did(open, at, { do: 'form', client_submission_id: randomUUID(), revision: 1, answers: { orderno1: 'A-77' } })).toMatchObject(team);
      }, everyPlanKeyBut('advanced_forms'));
      expect(await world.count(`SELECT count(*)::int AS n FROM public.widget_form_submissions WHERE visitor_id = ANY($1::text[])`, [[open.id, late.id]])).toBe(0);
    });

    it('a crash between the answers and the step loses neither', async () => {
      const form = (await world.post(`/api/widget-forms/${ws}`, { placement: 'chat', name: 'Order 2', document: { title: 'Your order', intro: '', fields: [order] } })).body.form as Row;
      const flow = await live({ v: 1, start: 'formstep', steps: [
        { id: 'formstep', type: 'form', text: '', form_id: form.id, next: 'goodbye1' }, { id: 'goodbye1', type: 'finish', text: 'Thank you' }] });
      const visit = newVisitor();
      const at = await start(visit, flow);
      const body = { do: 'form', client_submission_id: randomUUID(), revision: 1, answers: { orderno1: 'B-1' } };
      await did(visit, at, body);
      const [chat] = await chatsOf(visit.id);
      await q(`UPDATE public.widget_flow_runs SET step = 0, settled_step = 0, node = 'formstep', path = '[]', actions = '{}', status = 'active', outcome = NULL WHERE id = $1`, [at.run_id]);
      expect(await did(visit, at, body)).toMatchObject({ outcome: 'finished', conversation_id: chat.id });
      expect(await said(chat.id)).toHaveLength(1);
      const changed = await press(visit, at, { ...body, answers: { orderno1: 'B-2' } });
      expect(changed.status).toBe(410);
    });

    it('the AI step asks the AI only where it answers, and the message they type there is its', async () => {
      const flow = await live({ v: 1, start: 'topicask', steps: [
        { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [{ id: 'orderpick', label: 'An order', action: goto('aistep01') }] },
        { id: 'aistep01', type: 'ai', text: 'Ask away' }] });
      const off = newVisitor();
      // The AI is off: the team instead.
      expect(await did(off, await start(off, flow), { do: 'choose', choice: 'orderpick' })).toMatchObject({ outcome: 'human' });
      await q(`INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode) VALUES ($1, true, 'auto_reply_always')
        ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, mode = 'auto_reply_always'`, [ws]);
      forget();
      try {
        const visit = newVisitor();
        const at = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
        expect(at).toMatchObject({ status: 'active', outcome: null, node: 'aistep01' });
        expect((await visit.post('/message', { message: 'Where is it?', client_message_id: randomUUID(), flow_run: at.run_id })).status).toBe(200);
        expect(await runOf(at.run_id)).toMatchObject({ status: 'ended', outcome: 'ai' });
        // Asking for a person there: the AI has nothing to answer.
        const asks = newVisitor();
        const human = await did(asks, await did(asks, await start(asks, flow), { do: 'choose', choice: 'orderpick' }), { do: 'human' });
        expect(((await chatsOf(asks.id))[0].metadata as Row).ai_state).toBe('needs_human');
        expect((await said(human.conversation_id)).at(-1)).toEqual(['contact', 'An order']);
      } finally {
        await q(`UPDATE public.ai_agent_settings SET enabled = false WHERE workspace_id = $1`, [ws]);
        forget();
      }
    });

    it('a pause in the middle ends it, but the way to a person stays; a new revision changes nothing', async () => {
      const flow = await live(TOPICS);
      const [one, two] = [newVisitor(), newVisitor()];
      const [a, b] = [await start(one, flow), await start(two, flow)];
      const words = structuredClone(TOPICS);
      words.steps[1].text = 'Other words';
      await world.send('put', panel(`/${flow.id}`), { expected_version: 1, draft: words });
      await world.post(panel(`/${flow.id}/publish`), { expected_version: 2 });
      const next = await did(one, a, { do: 'choose', choice: 'orderpick' });
      expect(JSON.stringify(next.blocks)).toContain('When did you order?');
      await world.post(panel(`/${flow.id}/pause`), {});
      const ended = await press(one, next, { do: 'back' });
      expect([ended.status, ended.body]).toMatchObject([410, { error: 'flow_ended', state: { outcome: 'replaced' } }]);
      expect((await one.get('/flows/current?locale=en')).body).toEqual({ state: null });
      expect(await did(two, b, { do: 'human' })).toMatchObject({ outcome: 'human' });
    });

    it('is refused where the chat is, and shown in their language with the summary in the one it began in', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const say = async (field: string, step: string, source: string, value: string) => q(
        `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
         VALUES ($1, 'widget_flow', $2, $3, 'tr', $4, 'manual', $5, now())`, [ws, flowStepItemId(flow.id as string, step), field, value, sourceHash(source)]);
      await say('text', 'topicask', 'What is it about?', 'Konu nedir?');
      await say('c.otherpick', 'topicask', 'Something else', 'Baska bir sey');
      await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) SELECT e, '{"enabled":["en","tr"],"fallback":null}'::jsonb FROM unnest(ARRAY['iran', 'international']) e
        ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`);
      forget();
      const first = await start(visit, flow, { locale: 'tr' });
      expect(first.blocks).toMatchObject([{ text: 'Konu nedir?', choices: [{ label: 'An order' }, { label: 'Baska bir sey' }, {}] }]);
      const state = await did(visit, first, { do: 'choose', choice: 'otherpick' });
      expect(await said(state.conversation_id)).toEqual([['bot', expect.stringMatching(/\nKonu nedir\? Baska bir sey$/)], ['contact', 'Baska bir sey']]);
      expect((await world.get(panel(`/runs?conversation_id=${state.conversation_id}`))).body.runs[0].lines[0].answer).toBe('Something else');
      await q(`UPDATE public.widget_settings SET chat_enabled = false WHERE workspace_id = $1`, [ws]);
      forget();
      try {
        const shut = await visit.post('/flows/start', { flow_id: flow.id, start_id: randomUUID(), locale: 'en' });
        expect([shut.status, shut.body.error]).toEqual([403, 'Chat not enabled']);
      } finally { await q(`UPDATE public.widget_settings SET chat_enabled = true WHERE workspace_id = $1`, [ws]); forget(); }
    });

    it('is exported with what they chose, and erased, without the runs of somebody else', async () => {
      const flow = await live(TOPICS);
      const [visit, other] = [newVisitor(), newVisitor()];
      const contact = randomUUID();
      await q(`INSERT INTO public.contacts (id, workspace_id, name, metadata) VALUES ($1, $2, 'P', $3)`, [contact, ws, JSON.stringify({ visitor_id: visit.id })]);
      await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3, $4)`, [randomUUID(), ws, visit.id, contact]);
      const state = await did(visit, await start(visit, flow), { do: 'choose', choice: 'otherpick' });
      await start(other, flow);
      expect((await world.get(panel(`/runs?contact_id=${contact}`))).body.runs.map((r: Row) => r.id)).toEqual([state.run_id]);
      const job = { id: randomUUID(), workspace_id: ws, subject_type: 'contact', subject_id: contact, scope: {}, resolved_identity: { contact_ids: [contact], visitor_ids: [visit.id], emails: [] } };
      const { buildExportZip } = await import('../../../server/services/privacy/exporter.js');
      const out = await buildExportZip(world.config, job as never);
      expect(out.manifestSummary).toMatchObject({ flow_runs: 1 });
      const file = JSON.parse(unzip(out.buffer)['flow_runs.json']);
      expect(file).toMatchObject([{ id: state.run_id, flow_name: 'Help', revision: 1, outcome: 'human', lines: [{ question: 'What is it about?', answer: 'Something else' }] }]);
      const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js') as unknown as { runAnonymize: (c: unknown, j: unknown) => Promise<Row> };
      expect(await runAnonymize(world.config, job)).toMatchObject({ flow_runs_deleted: 1 });
      expect((await q(`SELECT visitor_id FROM public.widget_flow_runs WHERE workspace_id = $1`, [ws])).map((r) => r.visitor_id)).toEqual([other.id]);
    });

    it('a full month of chats: the leave-a-message way, and a chat they have already is no new one', async () => {
      const flow = await live(TOPICS);
      const [fresh, known] = [newVisitor(), newVisitor()];
      await known.post('/message', { message: 'Hello', client_message_id: randomUUID() });
      const [chat] = await chatsOf(known.id);
      await withoutPlan(async () => {
        const state = await did(fresh, await start(fresh, flow), { do: 'choose', choice: 'otherpick' });
        expect(state).toMatchObject({ status: 'active', outcome: 'offline', conversation_id: null });
        expect(await chatsOf(fresh.id)).toEqual([]);
        expect(await did(known, await start(known, flow), { do: 'choose', choice: 'otherpick' })).toMatchObject({ outcome: 'human', conversation_id: chat.id });
      }, { visitor_flows: true, widget_chat: true, max_conversations: 1 });
    });

    it('a plan that cannot be read ends nothing: the press may be made again', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const at = await start(visit, flow);
      const fn = 'public.check_workspace_entitlement';
      await withoutPlan(async () => {
        await q(`ALTER FUNCTION ${fn}(uuid, text) RENAME TO check_workspace_entitlement_real`);
        try {
          await q(`CREATE FUNCTION ${fn}(_workspace_id uuid, _feature text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
            BEGIN
              IF _feature = 'visitor_flows' THEN RAISE EXCEPTION 'no answer'; END IF;
              RETURN public.check_workspace_entitlement_real(_workspace_id, _feature);
            END $$`);
          await q(`GRANT EXECUTE ON FUNCTION ${fn}(uuid, text) TO PUBLIC`);
          forget();
          const unreadable = { error: 'entitlements_unavailable', retryable: true };
          for (const res of [
            await press(visit, at, { do: 'choose', choice: 'orderpick' }), await visit.get('/flows/current?locale=en'),
            await visit.post('/flows/start', { flow_id: flow.id, start_id: randomUUID(), locale: 'en' }),
            await world.get(panel()), await world.send('put', panel(`/${flow.id}`), { expected_version: 1, name: 'X' }),
          ]) expect([res.status, res.body]).toEqual([503, unreadable]);
        } finally {
          await q(`DROP FUNCTION IF EXISTS ${fn}(uuid, text)`);
          await q(`ALTER FUNCTION ${fn}_real(uuid, text) RENAME TO check_workspace_entitlement`);
          forget();
        }
      }, { visitor_flows: true, widget_chat: true });
      expect(await did(visit, at, { do: 'choose', choice: 'orderpick' })).toMatchObject({ node: 'whenask1' });
    });

    it('a chat that was closed meanwhile is not opened again: the hand-over has one of its own', async () => {
      const form = (await world.post(`/api/widget-forms/${ws}`, { placement: 'chat', name: 'Order 3', document: { title: 'Your order', intro: '', fields: [order] } })).body.form as Row;
      const flow = await live({ v: 1, start: 'formstep', steps: [
        { id: 'formstep', type: 'form', text: '', form_id: form.id, next: 'moreask1' },
        { id: 'moreask1', type: 'choices', text: 'Anything else?', style: 'quick', choices: [{ id: 'yespick01', label: 'Yes', action: { type: 'handoff' } }] }] });
      const visit = newVisitor();
      const at = await did(visit, await start(visit, flow), { do: 'form', client_submission_id: randomUUID(), revision: 1, answers: { orderno1: 'C-1' } });
      await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [at.conversation_id]);
      const over = await did(visit, at, { do: 'choose', choice: 'yespick01' });
      expect(over.outcome).toBe('human');
      expect(over.conversation_id).not.toBe(at.conversation_id);
      expect(await said(over.conversation_id)).toEqual([['bot', 'Chosen in the guided steps\nAnything else? Yes'], ['contact', 'Yes']]);
      expect((await q(`SELECT status::text FROM public.conversations WHERE id = $1`, [at.conversation_id]))[0].status).toBe('closed');
    });

    /** An order form in the chat, then a question that leads to the team or ends it. */
    async function formFlow(name: string): Promise<Row> {
      const form = (await world.post(`/api/widget-forms/${ws}`, { placement: 'chat', name, document: { title: 'Your order', intro: '', fields: [order] } })).body.form as Row;
      return live({ v: 1, start: 'topicask', steps: [
        { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [{ id: 'orderpick', label: 'An order', action: goto('formstep') }, { id: 'giftpick1', label: 'A gift', action: goto('formstep') }] },
        { id: 'formstep', type: 'form', text: '', form_id: form.id, next: 'moreask1' },
        { id: 'moreask1', type: 'choices', text: 'Anything else?', style: 'quick', choices: [
          { id: 'yespick01', label: 'Yes', action: { type: 'handoff' } }, { id: 'againpick', label: 'Something new', action: { type: 'restart' } }, { id: 'nopick001', label: 'No', action: goto('goodbye1') }] },
        { id: 'goodbye1', type: 'finish', text: 'Thank you' }] });
    }
    const answered = (value: string) => ({ do: 'form', client_submission_id: randomUUID(), revision: 1, answers: { orderno1: value } });
    /** Up to the question after the form, its conversation open. */
    async function formSent(visit: Visitor, flow: Row, value = 'A-1'): Promise<Row> {
      const at = await did(visit, await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' }), answered(value));
      expect(at).toMatchObject({ node: 'moreask1', conversation_id: expect.any(String) });
      return at;
    }
    const close = (id: unknown, metadata: Row = {}) => q(`UPDATE public.conversations SET status = 'closed', metadata = metadata || $2 WHERE id = $1`, [id, JSON.stringify(metadata)]);

    it('once the team is back: pressed again it is handed over, after a reload it stands on its step with the ways on', async () => {
      const straight = await live({ v: 1, start: 'teamstep', steps: [{ id: 'teamstep', type: 'handoff', text: 'We take it from here.' }] });
      const [taps, reloads] = [newVisitor(), newVisitor()];
      await closed(async () => {
        for (const visit of [taps, reloads]) {
          expect(await start(visit, straight)).toMatchObject({ status: 'active', outcome: 'offline', step: 0 });
          expect(await start(visit, straight)).toMatchObject({ status: 'active', outcome: 'offline', step: 0 });
          expect((await visit.get('/flows/current?locale=en')).body.state).toMatchObject({ outcome: 'offline', step: 0 });
        }
      });
      const over = await start(taps, straight);
      expect(over).toMatchObject({ status: 'ended', outcome: 'human', conversation_id: expect.any(String) });
      expect(await said(over.conversation_id)).toEqual([['contact', 'Talk to a person']]);
      // A reload asks for nobody: nothing is written until they say so.
      const back = (await reloads.get('/flows/current?locale=en')).body.state;
      expect(back).toMatchObject({ status: 'active', outcome: null, node: 'teamstep', conversation_id: null });
      expect(await chatsOf(reloads.id)).toEqual([]);
      expect(await did(reloads, back, { do: 'human' })).toMatchObject({ outcome: 'human' });
    });

    it('the month has room again: the same', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      await newVisitor().post('/message', { message: 'Hello', client_message_id: randomUUID() });
      await withoutPlan(async () => {
        expect(await did(visit, await start(visit, flow), { do: 'choose', choice: 'otherpick' })).toMatchObject({ outcome: 'offline' });
      }, { visitor_flows: true, widget_chat: true, max_conversations: 1 });
      expect((await visit.get('/flows/current?locale=en')).body.state).toMatchObject({ outcome: null, node: 'teamstep', can_back: true });
    });

    it('its chat was closed: whether somebody is there and the month has room is asked again', async () => {
      const flow = await formFlow('Closed');
      const [away, full, fresh] = [newVisitor(), newVisitor(), newVisitor()];
      const [a, b] = [await formSent(away, flow), await formSent(full, flow)];
      await close(a.conversation_id);
      await close(b.conversation_id);
      await closed(async () => {
        expect(await did(away, a, { do: 'choose', choice: 'yespick01' })).toMatchObject({ status: 'active', outcome: 'offline', conversation_id: null });
      });
      await withoutPlan(async () => {
        expect(await did(fresh, await start(fresh, flow), { do: 'human' })).toMatchObject({ outcome: 'offline' });
        expect(await did(full, b, { do: 'human' })).toMatchObject({ status: 'active', outcome: 'offline', conversation_id: null });
      }, { visitor_flows: true, advanced_forms: true, widget_chat: true, max_conversations: 1 });
      expect(await chatsOf(away.id)).toHaveLength(1);
      expect(await chatsOf(full.id)).toHaveLength(1);
      // Closed for quiet a moment ago: it goes on in it, as a message would.
      const quiet = newVisitor();
      const c = await formSent(quiet, flow);
      await close(c.conversation_id, { closed_reason: 'inactivity', closed_at: new Date().toISOString(), closed_from: 'open' });
      await closed(async () => {
        expect(await did(quiet, c, { do: 'choose', choice: 'yespick01' })).toMatchObject({ outcome: 'human', conversation_id: c.conversation_id });
      });
      expect((await chatsOf(quiet.id)).map((x) => x.status)).toEqual(['open']);
    });

    it('the month filled up between the decision and the conversation: none is opened, a message is left', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      await newVisitor().post('/message', { message: 'Hello', client_message_id: randomUUID() });
      const at = await start(visit, flow);
      // Handed over, and stopped before its conversation was made.
      await q(`UPDATE public.widget_flow_runs SET status = 'ended', outcome = 'human', step = 1, node = 'teamstep', path = '[{"step":"topicask","choice":"otherpick"}]' WHERE id = $1`, [at.run_id]);
      await withoutPlan(async () => {
        expect((await visit.get('/flows/current?locale=en')).body.state).toMatchObject({ status: 'active', outcome: 'offline', conversation_id: null });
        expect(await chatsOf(visit.id)).toEqual([]);
      }, { visitor_flows: true, widget_chat: true, max_conversations: 1 });
      expect((await start(visit, flow))).toMatchObject({ outcome: 'human' });
      expect(await chatsOf(visit.id)).toHaveLength(1);
    });

    it('the same topic after its chat was closed is a new way from the first step, and a reload shows none', async () => {
      const flow = await formFlow('Again');
      const visit = newVisitor();
      const old = await formSent(visit, flow);
      await close(old.conversation_id);
      expect((await visit.get('/flows/current?locale=en')).body).toEqual({ state: null });
      const next = await start(visit, flow);
      expect(next).toMatchObject({ node: 'topicask', step: 0, conversation_id: null });
      expect(next.run_id).not.toBe(old.run_id);
      expect(await runOf(old.run_id)).toMatchObject({ status: 'ended', outcome: 'replaced' });
    });

    it('steps taken after its chat was closed are not written there; a person asked for later reads all of them', async () => {
      const flow = await formFlow('Later');
      const visit = newVisitor();
      const at = await formSent(visit, flow);
      await close(at.conversation_id);
      const left = await said(at.conversation_id);
      const next = await did(visit, at, { do: 'choose', choice: 'againpick' });
      expect(await said(at.conversation_id)).toEqual(left);
      await did(visit, next, { do: 'human' });
      expect(await said(at.conversation_id)).toEqual(left);
      const chat = (await chatsOf(visit.id)).find((c) => c.id !== at.conversation_id)!;
      expect((await said(chat.id))[0][1]).toContain('What is it about? An order');
    });

    it('a message after its chat was closed takes the summary along and ends it', async () => {
      const flow = await formFlow('Along');
      const visit = newVisitor();
      const at = await formSent(visit, flow);
      await close(at.conversation_id);
      expect((await visit.post('/message', { message: 'One more thing', client_message_id: randomUUID(), conversation_id: at.conversation_id, flow_run: at.run_id })).status).toBe(200);
      const chat = (await chatsOf(visit.id)).find((c) => c.id !== at.conversation_id)!;
      expect(await said(chat.id)).toEqual([['bot', 'Chosen in the guided steps\nWhat is it about? An order'], ['contact', 'One more thing']]);
      expect(await runOf(at.run_id)).toMatchObject({ status: 'ended', outcome: 'message', conversation_id: chat.id });
      // While its own is open, a message in another one is not its.
      const other = newVisitor();
      const [live1, elsewhere] = [await formSent(other, flow, 'A-2'), randomUUID()];
      await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata) VALUES ($1, $2, 'open', $3)`, [elsewhere, ws, JSON.stringify({ visitor_id: other.id })]);
      await other.post('/message', { message: 'There', client_message_id: randomUUID(), conversation_id: elsewhere, flow_run: live1.run_id });
      expect(await runOf(live1.run_id)).toMatchObject({ status: 'active', conversation_id: live1.conversation_id });
    });

    it('begun again after a form was sent: the team still reads why, and then what came next', async () => {
      const flow = await formFlow('Rounds');
      const visit = newVisitor();
      const first = await formSent(visit, flow);
      const kept = 'Chosen in the guided steps\nWhat is it about? An order';
      const again = await did(visit, first, { do: 'restart' });
      expect(again).toMatchObject({ node: 'topicask', can_back: false, blocks: [{ step: 'topicask' }] });
      expect((await said(first.conversation_id))[0]).toEqual(['bot', kept]);
      const lines = async () => ((await world.get(panel(`/runs?conversation_id=${first.conversation_id}`))).body.runs[0].lines as Row[]).map((l) => l.answer);
      expect(await lines()).toEqual(['An order']);
      const second = await did(visit, await did(visit, again, { do: 'choose', choice: 'giftpick1' }), answered('B-2'));
      const third = await did(visit, await did(visit, second, { do: 'choose', choice: 'againpick' }), { do: 'choose', choice: 'orderpick' });
      expect(await lines()).toEqual(['An order', 'A gift', 'An order']);
      expect((await said(third.conversation_id))[0]).toEqual(['bot', `${kept}\nWhat is it about? A gift\nWhat is it about? An order`]);
      expect(await chatsOf(visit.id)).toHaveLength(1);
      // Nothing was sent: what was only looked at leaves with the restart.
      const looks = newVisitor();
      const over = await did(looks, await did(looks, await did(looks, await start(looks, flow), { do: 'choose', choice: 'orderpick' }), { do: 'restart' }), { do: 'human' });
      expect(await said(over.conversation_id)).toEqual([['contact', 'Talk to a person']]);
    });

    it('back from "a person" with nobody there is the step they were on; a flow that finished can still lead to one', async () => {
      const flow = await live(TOPICS);
      const [visit, ends] = [newVisitor(), newVisitor()];
      const done = await did(ends, await start(ends, flow), { do: 'choose', choice: 'donepick1' });
      await closed(async () => {
        const first = await start(visit, flow);
        const asked = await did(visit, first, { do: 'human' });
        expect(asked).toMatchObject({ outcome: 'offline', node: 'topicask', can_back: true });
        const when = await did(visit, await did(visit, asked, { do: 'back' }), { do: 'choose', choice: 'orderpick' });
        const twice = await did(visit, await did(visit, when, { do: 'human' }), { do: 'human' });
        expect(await did(visit, twice, { do: 'back' })).toMatchObject({ node: 'whenask1', outcome: null, can_back: true });
        const left = await did(ends, done, { do: 'human' });
        expect(left).toMatchObject({ status: 'active', outcome: 'offline', node: 'goodbye1' });
        expect(await did(ends, left, { do: 'back' })).toMatchObject({ status: 'ended', outcome: 'finished' });
      });
      const at = (await ends.get('/flows/current?locale=en')).body.state;
      const over = await did(ends, at, { do: 'human' });
      expect(over).toMatchObject({ status: 'ended', outcome: 'human' });
      expect(await said(over.conversation_id)).toEqual([['bot', 'Chosen in the guided steps\nWhat is it about? Nothing'], ['contact', 'Nothing']]);
      // Everything else of a finished flow is over.
      expect((await press(ends, over, { do: 'human' })).status).toBe(410);
    });

    it('a finished flow goes on in one tab while another began: one is active', async () => {
      const [one, two] = [await live(TOPICS), await live(TOPICS, 'Second')];
      const visit = newVisitor();
      const done = await did(visit, await start(visit, one), { do: 'choose', choice: 'donepick1' });
      const other = await start(visit, two);
      await closed(async () => { expect(await did(visit, done, { do: 'human' })).toMatchObject({ status: 'active', outcome: 'offline' }); });
      expect(await runOf(other.run_id)).toMatchObject({ status: 'ended', outcome: 'replaced' });
    });

    it('a form and a hand-over count as messages: the sixteenth in a minute waits', async () => {
      const flow = await formFlow('Many');
      const visit = newVisitor();
      let at = await start(visit, flow);
      const send = async (n: number) => {
        const asked = await did(visit, at, { do: 'choose', choice: 'orderpick' });
        const res = await press(visit, asked, answered(`N-${n}`));
        if (res.status === 200) at = await did(visit, res.body.state, { do: 'restart' });
        return res;
      };
      for (let i = 0; i < 15; i += 1) expect((await send(i)).status).toBe(200);
      const late = await send(15);
      expect([late.status, late.body.code, Number(late.headers['retry-after']) > 0]).toEqual([429, 'RATE_LIMITED', true]);
      expect(told.push).toHaveLength(15);
      expect((await visit.post('/message', { message: 'Hi', client_message_id: randomUUID() })).status).toBe(429);
      const now = (await visit.get('/flows/current?locale=en')).body.state;
      expect((await press(visit, now, { do: 'human' })).status).toBe(429);
      // Looking around costs none of it.
      expect((await press(visit, now, { do: 'back' })).status).toBe(200);
    });

    it('a message in one tab and "a person" in the other are one conversation', async () => {
      const flow = await live(TOPICS);
      for (let i = 0; i < 6; i += 1) {
        address = `45.33.41.${i + 1}`;
        const visit = newVisitor();
        const at = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
        const [typed, asked] = await Promise.all([
          visit.post('/message', { message: 'It is broken', client_message_id: randomUUID(), flow_run: at.run_id, force_new_conversation: true }), press(visit, at, { do: 'human' }),
        ]);
        expect(typed.status).toBe(200);
        expect([200, 410]).toContain(asked.status);
        const chats = await chatsOf(visit.id);
        expect(chats, JSON.stringify(chats)).toHaveLength(1);
        const rows = await said(chats[0].id);
        expect(rows.filter(([, body]) => String(body).startsWith('Chosen in'))).toHaveLength(1);
        expect(rows.filter(([, body]) => body === 'It is broken')).toHaveLength(1);
      }
    });

    it('a message sent again after its answer was lost finds its conversation, the flow being over', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const at = await did(visit, await start(visit, flow), { do: 'choose', choice: 'orderpick' });
      const body = { message: 'Hello', client_message_id: randomUUID(), flow_run: at.run_id, force_new_conversation: true };
      const [one, two] = [await visit.post('/message', body), await visit.post('/message', body)];
      expect([one.status, two.body.conversation_id]).toEqual([200, one.body.conversation_id]);
      expect((await said(one.body.conversation_id)).filter(([, b]) => b === 'Hello')).toHaveLength(1);
    });

    it('is nobody\'s turn: the chat is not the AI\'s because of what was chosen', async () => {
      const flow = await live(TOPICS);
      const visit = newVisitor();
      const over = await did(visit, await start(visit, flow), { do: 'choose', choice: 'otherpick' });
      const [{ contact_id: contact }] = await q(`SELECT contact_id FROM public.conversations WHERE id = $1`, [over.conversation_id]);
      const listed = async () => ((await world.get(`/api/contacts/${contact}/conversations`)).body.conversations as Row[])[0];
      expect(await listed()).toMatchObject({ id: over.conversation_id, handled_by_ai: false });
      const faces = async () => ((await world.get(`/api/conversations/${over.conversation_id}/messages`)).body.messages as Row[]).filter((m) => m.sender_type === 'bot').map((m) => m.sender_avatar);
      await q(`INSERT INTO public.ai_agent_settings (workspace_id, agent_logo_url) VALUES ($1, $2) ON CONFLICT (workspace_id) DO UPDATE SET agent_logo_url = excluded.agent_logo_url`, [ws, 'https://cdn.example/agent.png']);
      expect(await faces()).toEqual([null]);
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata) VALUES ($1, 'bot', 'I am the AI', '{}')`, [over.conversation_id]);
      expect(await listed()).toMatchObject({ handled_by_ai: true });
      expect(await faces()).toEqual([null, 'https://cdn.example/agent.png']);
    });

    it('nothing of another workspace is reached: its flow, its run, its picture', async () => {
      const [other, foreign] = [randomUUID(), randomUUID()];
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [other, `other-${other.slice(0, 8)}`, world.owner]);
      await q(`INSERT INTO public.widget_flows (id, workspace_id, name, draft) VALUES ($1, $2, 'Theirs', $3)`, [foreign, other, JSON.stringify(TOPICS)]);
      await q(`SELECT public.widget_flow_publish($1, $2, 1, NULL)`, [other, foreign]);
      const visit = newVisitor();
      expect((await visit.post('/flows/start', { flow_id: foreign, start_id: randomUUID(), locale: 'en' })).body).toEqual({ error: 'flow_not_found' });
      for (const res of [await world.get(panel(`/${foreign}`)), await world.post(panel(`/${foreign}/pause`), {}), await world.send('delete', panel(`/${foreign}`), {})]) {
        expect([res.status, res.body]).toEqual([404, { error: 'flow_not_found' }]);
      }
      const key = `workspace/${other}/widget/flow/${randomUUID()}-card.png`;
      const cards = { v: 1, start: 'cardstep', steps: [{ id: 'cardstep', type: 'cards', text: '', cards: [{ id: 'cardone1', title: 'Plan', image_key: key, image_alt: '', actions: [] }] }] };
      expect((await world.post(panel(), { name: 'X', draft: cards })).status).toBe(400);
      await q(`DELETE FROM public.workspaces WHERE id = $1`, [other]);
    });
  });

  it('before 462b nothing is offered and nothing fails', async () => {
    for (const table of ['widget_flow_runs', 'widget_flow_revisions', 'widget_flows']) await q(`ALTER TABLE public.${table} RENAME TO ${table}_away`);
    await q(`NOTIFY pgrst, 'reload schema'`);
    await new Promise((resolve) => setTimeout(resolve, 500));
    forget();
    try {
      expect((await world.get(panel())).body).toMatchObject({ available: false, flows: [] });
      const made = await world.post(panel(), { name: 'X', draft: TOPICS });
      expect([made.status, made.body]).toEqual([409, { error: 'flows_migration_required' }]);
      const visit = newVisitor();
      expect((await visit.post('/flows/start', { flow_id: randomUUID(), start_id: randomUUID(), locale: 'en' })).body).toEqual({ error: 'flow_not_found' });
      expect((await visit.get('/flows/current?locale=en')).body).toEqual({ state: null });
      expect((await visit.post('/message', { message: 'Hello', client_message_id: randomUUID(), flow_run: randomUUID() })).status).toBe(200);
    } finally {
      for (const table of ['widget_flow_runs', 'widget_flow_revisions', 'widget_flows']) await q(`ALTER TABLE public.${table}_away RENAME TO ${table}`);
      await q(`NOTIFY pgrst, 'reload schema'`);
    }
  });

  it('what a test writes is what the editor could save', () => {
    expect(cleanFlowDocument(TOPICS, ws)).toMatchObject({ ok: true });
  });
});

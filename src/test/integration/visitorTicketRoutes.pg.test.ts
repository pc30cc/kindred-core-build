// @vitest-environment node
/**
 * A visitor's tickets (migration 452; docs/visitor-widget/P5.md §5) through
 * the real widget, Inbox and settings routes, on a database built by the whole
 * chain: the form as each visitor is asked it; one submission that gives one
 * ticket, whatever is sent twice, at once, or again after an answer that was
 * lost; a live conversation that becomes one; files, contacts and
 * conversations that are not theirs; the month's number; away, closed and
 * followed up; the Inbox; the plan, the setting and a database without 452;
 * and what a ticket never is: a thread of the platform's support, or a call to
 * a WHMCS.
 *
 * The visitor is a signed one, the owner has a real session. Only the push,
 * the owners' mail and the stores' HTTP are caught; one failure of the
 * delivery is made, and one request is held in the middle.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { format } from 'node:util';
import request from 'supertest';
import { sourceHash } from '../../../server/services/contentTranslation/hash.js';
import { TICKET_REFERENCE, ticketReference } from '../../../shared/visitorTickets';
import { TICKET_WORDS } from '../../../shared/widgetTicketWords';
import { applyMigrationSql } from './pgMigrationChain';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const told = vi.hoisted(() => ({ push: [] as Array<Record<string, unknown>>, mail: [] as Array<Record<string, unknown>>, store: [] as string[], fail: 0, hold: null as Promise<void> | null }));
vi.mock('../../../server/services/push/index.js', async (original) => ({
  ...(await original<object>()), notifyInboundMessage: async (_c: unknown, input: Record<string, unknown>) => { told.push.push(input); },
}));
vi.mock('../../../server/services/widget/offlineNotice.js', async (original) => ({
  ...(await original<object>()), notifyOfflineCapture: async (_c: unknown, _ws: string, input: Record<string, unknown>) => { told.mail.push(input); },
}));
vi.mock('../../../server/services/commerce/httpClient.js', async (original) => ({
  ...(await original<object>()), commerceHttpRequest: async (req: { url: string }) => { told.store.push(req.url); throw new Error('no store in this test'); },
}));
vi.mock('../../../server/services/widget/visitorMessage.js', async (original) => {
  const real = await original<typeof import('../../../server/services/widget/visitorMessage.js')>();
  return {
    ...real,
    deliverVisitorMessage: async (...input: Parameters<typeof real.deliverVisitorMessage>) => {
      if (told.fail > 0) { told.fail -= 1; throw new Error('the live inbox is away'); }
      return real.deliverVisitorMessage(...input);
    },
  };
});

// Read once a new ticket is about to be checked: the next request waits there while `hold` says so.
vi.mock('../../../server/services/widget/prechatEffective.js', async (original) => {
  const real = await original<typeof import('../../../server/services/widget/prechatEffective.js')>();
  return {
    ...real,
    readPrechatRow: async (...input: Parameters<typeof real.readPrechatRow>) => {
      const held = told.hold;
      told.hold = null;
      await held;
      return real.readPrechatRow(...input);
    },
  };
});

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';
const WRITTEN = { subject: 'Broken parcel', description: 'It came open.\nThe lamp is cracked.', contactemail: 'sara@mail.example' };
const BODY = `${WRITTEN.subject}\n\n${WRITTEN.description}`;
const DENIED = { error: 'CONVERSATION_ACCESS_DENIED', code: 'CONVERSATION_ACCESS_DENIED' };
const OFF = { error: 'tickets_disabled', code: 'tickets_disabled' };
const UNREADABLE = { error: 'entitlements_unavailable', retryable: true };

suite('a visitor\'s tickets, by the routes (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let other: string;
  let tokenOf: (workspace: string) => string;
  let credential: (visitor: string, workspace: string) => string;
  let forget: () => void;
  let address = '45.33.42.1';
  const logged: string[] = [];
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  /** A visitor of the widget, signed; null: one whose browser keeps nothing. */
  const as = (visitor: string | null, workspace = ws) => {
    const call = (method: 'get' | 'post', path: string, body?: Row) => {
      let r = request(world.app)[method](`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', tokenOf(workspace)).set('X-Forwarded-For', address);
      if (visitor) r = r.set('x-widget-visitor', credential(visitor, workspace));
      return body ? r.send({ workspace_id: workspace, ...body }) : r;
    };
    return { id: visitor!, get: (p: string) => call('get', p), post: (p: string, b: Row) => call('post', p, b) };
  };
  type Visitor = ReturnType<typeof as>;
  const newVisitor = () => as(randomUUID());

  const sending = (answers: Row = {}, over: Row = {}): Row => ({
    client_ticket_id: randomUUID(), revision: 0, source: 'chat', locale: 'en', answers: { ...WRITTEN, ...answers }, ...over,
  });
  const answerOf = (res: { status: number; body: Row }) => [res.status, res.body];
  async function open(visit: Visitor, answers: Row = {}, over: Row = {}): Promise<Row & { ticket: Row }> {
    const res = await visit.post('/tickets', sending(answers, over));
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }
  async function list(visit: Visitor, locale = 'en'): Promise<Row & { tickets: Row[]; form: { revision: number; fields: Row[] } & Row }> {
    const res = await visit.get(`/tickets?locale=${locale}`);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    return res.body;
  }
  const asked = (form: { fields: Row[] }) => form.fields.map((f) => `${f.id}${f.required ? '!' : ''}`);
  /** A thread as Core asks for it while the widget's config has tickets. */
  const threadOf = (visit: Visitor, conversation: unknown) => visit.get(`/history?workspace_id=${ws}&conversation_id=${conversation}&ticket=1`);
  /** The same ticket, whenever its conversation was touched last. */
  const same = (ticket: Row) => ({ ...ticket, updated_at: expect.any(String) });
  async function message(visit: Visitor, text = 'Hello', over: Row = {}): Promise<Row> {
    const res = await visit.post('/message', { message: text, client_message_id: randomUUID(), ...over });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body;
  }
  const upload = async (visitor: string, over: Row = {}) => {
    const row: Row = {
      workspace_id: ws, storage_provider: 'local', storage_path: `workspace/${over.workspace_id ?? ws}/attachments/chat/2026/12/${randomUUID()}-crack.png`, file_name: 'crack.png',
      mime_type: 'image/png', size_bytes: 10, uploaded_by_type: 'visitor', uploaded_by_visitor_id: visitor, status: 'uploaded', ...over,
    };
    const keys = Object.keys(row);
    return (await q(`INSERT INTO public.conversation_attachments (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(row)))[0].id as string;
  };

  const messages = (conversation: unknown) => q(
    `SELECT id, sender_type::text, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type <> 'system' ORDER BY created_at, id`, [conversation]);
  const said = async (conversation: unknown) => (await messages(conversation)).map((m) => [m.sender_type, m.body]);
  const chat = async (id: unknown) => (await q(`SELECT * FROM public.conversations WHERE id = $1`, [id]))[0];
  /** The conversation once routing is done with it, which it is after the answer. */
  const routed = async (id: unknown) => {
    await vi.waitFor(async () => expect((await chat(id)).metadata).toHaveProperty('routing_outcome'), { timeout: 3000, interval: 25 });
    return chat(id);
  };
  /** Of somebody who has not said who they are: routing waits for the pre-chat form. */
  const waiting = (id: unknown) => vi.waitFor(async () => expect((await chat(id)).metadata).toMatchObject({ routing_pending: true }), { timeout: 3000, interval: 25 });
  const chatsOf = (visitor: string, workspace = ws) => q(
    `SELECT DISTINCT c.id, c.status FROM public.conversations c LEFT JOIN public.contacts p ON p.id = c.contact_id LEFT JOIN public.visitor_sessions s ON s.id = c.visitor_session_id
      WHERE c.workspace_id = $1 AND $2 IN (c.metadata->>'visitor_id', p.metadata->>'visitor_id', s.visitor_id)`, [workspace, visitor]);
  const rowOf = async (conversation: unknown) => (await q(`SELECT * FROM public.visitor_tickets WHERE conversation_id = $1`, [conversation]))[0];
  const ticketsOf = (visitor: string) => q(`SELECT * FROM public.visitor_tickets WHERE visitor_id = $1 ORDER BY created_at`, [visitor]);
  const contactsOf = (visitor: string, workspace = ws) => q(`SELECT * FROM public.contacts WHERE workspace_id = $1 AND metadata->>'visitor_id' = $2`, [workspace, visitor]);
  const eventsOf = (conversation: unknown) => q(
    `SELECT event_type, actor_type, payload FROM public.conversation_events WHERE conversation_id = $1 AND event_type IN ('created', 'ticket_created') ORDER BY created_at, event_type`, [conversation]);
  /** The month's number, as the plan counts it. */
  const used = async () => Number((await q(
    `SELECT conversations_count AS n FROM public.workspace_usage_counters WHERE workspace_id = $1 AND period = to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM')`, [ws]))[0]?.n ?? 0);

  const inbox = async (query = '') => (await world.get(`/api/conversations?workspace_id=${ws}&scope=all${query}`)).body.conversations as Row[];
  const inInbox = async (id: unknown) => (await inbox(`&ids=${id}`))[0];
  const status = async (id: unknown, to: string) => {
    const res = await world.send('patch', `/api/conversations/${id}`, { workspace_id: ws, status: to });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };
  const reply = async (id: unknown, body = 'We send a new one.') => {
    const res = await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: id, body, client_message_id: randomUUID() });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
  };

  async function setting(patch: Row): Promise<void> {
    for (const [column, value] of Object.entries(patch)) {
      await q(`UPDATE public.widget_settings SET ${column} = $2 WHERE workspace_id = $1`, [ws, value !== null && typeof value === 'object' ? JSON.stringify(value) : value]);
    }
    forget();
  }
  async function away(run: () => Promise<void>, over: Row = {}) {
    await setting({ business_hours: { enabled: true, weekly: {} }, ...over });
    try { await run(); } finally { await setting({ business_hours: {}, offline_mode: 'capture_message' }); }
  }
  async function departments(run: (sales: string, repairs: string) => Promise<void>) {
    const ids = [randomUUID(), randomUUID()];
    for (const [i, name] of ['Sales', 'Repairs'].entries()) {
      await q(`INSERT INTO public.workspace_departments (id, workspace_id, name, sort_order) VALUES ($1, $2, $3, $4)`, [ids[i], ws, name, i]);
      await q(`INSERT INTO public.workspace_department_members (department_id, user_id, workspace_id) VALUES ($1, $2, $3)`, [ids[i], world.owner, ws]);
    }
    forget();
    try { await run(ids[0], ids[1]); } finally { await q(`DELETE FROM public.workspace_departments WHERE workspace_id = $1`, [ws]); forget(); }
  }
  /** A plan with only the switches and the numbers named; everything is on outside of it. */
  async function onPlan(gives: Row, run: () => Promise<void>) {
    const config = world.config as { selfHostBillingUnlimited: boolean };
    const billed = (on: boolean) => { process.env.SELF_HOST_BILLING_MODE = on ? 'plans' : 'unlimited'; config.selfHostBillingUnlimited = !on; forget(); };
    const those = (type: string) => JSON.stringify(Object.fromEntries(Object.entries(gives).filter(([, v]) => typeof v === type)));
    const [plan] = await q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', $2, true, $3) RETURNING id`,
      [`p-${randomUUID()}`, those('number'), those('boolean')]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
      VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
      ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
    billed(true);
    try { await run(); } finally { billed(false); }
  }
  const PLANNED = { widget_chat: true, widget_tickets: true, visitor_flows: true, max_conversations: -1 };
  async function locks(on: boolean) {
    await q(`INSERT INTO public.billing_settings (edition, locks_enabled) VALUES (public.platform_edition(), $1) ON CONFLICT (edition) DO UPDATE SET locks_enabled = excluded.locks_enabled`, [on]);
    (await import('../../../server/services/billing/locks/state.js')).clearLockStateCache();
    forget();
  }
  /** The plan answers, but not for tickets: its read fails. Inside onPlan, where the plan is asked. */
  async function planUnreadable(run: () => Promise<void>) {
    const fn = 'public.check_workspace_entitlement';
    await q(`ALTER FUNCTION ${fn}(uuid, text) RENAME TO check_workspace_entitlement_real`);
    try {
      await q(`CREATE FUNCTION ${fn}(_workspace_id uuid, _feature text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
        BEGIN
          IF _feature = 'widget_tickets' THEN RAISE EXCEPTION 'no answer'; END IF;
          RETURN public.check_workspace_entitlement_real(_workspace_id, _feature);
        END $$`);
      await q(`GRANT EXECUTE ON FUNCTION ${fn}(uuid, text) TO PUBLIC`);
      forget();
      await run();
    } finally {
      await q(`DROP FUNCTION IF EXISTS ${fn}(uuid, text)`);
      await q(`ALTER FUNCTION ${fn}_real(uuid, text) RENAME TO check_workspace_entitlement`);
      forget();
    }
  }

  beforeAll(async () => {
    process.env.PLUGIN_SECRETS_MASTER_KEY = 'a'.repeat(64);
    world = await createTranslationPgWorld(DSN!, 'visitor_ticket_routes');
    ws = world.ws;
    for (const [path, load] of [
      ['/api/widget', async () => (await import('../../../server/routes/widget.js')).widgetRouter],
      ['/api/widget-settings', async () => (await import('../../../server/routes/widgetSettings.js')).widgetSettingsRouter],
      ['/api/widget-flows', async () => (await import('../../../server/routes/widgetFlows.js')).widgetFlowsRouter],
      ['/api/widget-forms', async () => (await import('../../../server/routes/widgetForms.js')).widgetFormsRouter],
    ] as const) world.app.use(path, await load());
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    tokenOf = (workspace) => createSessionToken(workspace, ORIGIN);
    credential = (v, w) => issueVisitorCredential({ v, w, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    const { invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');
    forget = () => { invalidateLocal(['all']); invalidateDepartmentCache(ws); __resetWidgetConfigCachesForTests(); clearEntitlementCache(); };

    other = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Next door', $2, $3)`, [other, `next-${other.slice(0, 8)}`, world.owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [other]);
    await q(`UPDATE public.widget_settings SET chat_enabled = true, attachments_enabled = true, locale = 'en', ticket_mode = 'both'`);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.widget_prechat_settings (workspace_id, require_email) VALUES ($1, false) ON CONFLICT (workspace_id) DO UPDATE SET require_email = false`, [id]);
    }
    for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const) {
      const real = console[method].bind(console);
      vi.spyOn(console, method).mockImplementation((...input: unknown[]) => { logged.push(format(...input)); real(...input); });
    }
  }, 600_000);
  afterAll(async () => { vi.restoreAllMocks(); await world?.close(); });
  let tests = 0;
  beforeEach(async () => {
    address = `45.33.42.${++tests}`;
    told.push.length = told.mail.length = told.store.length = logged.length = told.fail = 0;
    told.hold = null;
    await setting({ ticket_mode: 'both', ticket_form: {} });
  });
  // Whatever happened: no line of the server says what was written, by whom, or its reference (a uuid may hold what looks like one).
  afterEach(() => {
    expect(logged.join('\n').replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, '')).not.toMatch(/Broken parcel|came open|@mail\.example|[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}-[2-9A-HJKMNP-TV-Z]{4}/);
  });

  describe('the form', () => {
    it('asks what is not known of the visitor yet', async () => {
      const first = await list(newVisitor());
      expect(first).toMatchObject({ tickets: [], closed: null, form: { id: 'ticket', title: TICKET_WORDS.en.create, intro: '' } });
      expect(asked(first.form)).toEqual(['subject!', 'description!', 'contactname', 'contactemail!', 'attachment']);
      // What they said of themselves before, proven or not, is not asked again.
      const [known, claimed] = [newVisitor(), newVisitor()];
      await q(`INSERT INTO public.contacts (workspace_id, name, email, metadata) VALUES ($1, 'Sara', 'sara.known@mail.example', $2)`, [ws, JSON.stringify({ visitor_id: known.id })]);
      await q(`INSERT INTO public.contacts (workspace_id, name, metadata) VALUES ($1, 'Visitor', $2)`, [ws, JSON.stringify({ visitor_id: claimed.id, unverified_email: 'some@mail.example' })]);
      expect(asked((await list(known)).form)).toEqual(['subject!', 'description!', 'attachment']);
      expect(asked((await list(claimed)).form)).toEqual(['subject!', 'description!', 'contactname', 'attachment']);
      expect((await open(known, { contactemail: undefined })).ticket.state).toBe('waiting_for_team');
    });

    it('is in the visitor\'s language and the owner\'s words, with the departments of the chat', async () => {
      await setting({ ticket_form: { title: 'Tell us', done: 'We have it.', fields: { phone: 'required', attachment: 'hidden', name: 'hidden' } } });
      for (const [field, source, value] of [['title', 'Tell us', 'Bize yazin'], ['done', 'We have it.', 'Aldik.']]) {
        await q(`INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
                 VALUES ($1, 'widget_ticket_form', '', $2, 'tr', $3, 'manual', $4, now())`, [ws, field, value, sourceHash(source)]);
      }
      await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) SELECT e, '{"enabled":["en","tr"],"fallback":null}'::jsonb FROM unnest(ARRAY['iran', 'international']) e
        ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`);
      await departments(async (sales, repairs) => {
        const visit = newVisitor();
        const { form } = await list(visit, 'tr');
        const words = TICKET_WORDS.tr;
        expect(form.title).toBe('Bize yazin');
        expect(form.fields.map((f) => f.label)).toEqual([words.subject, words.department, words.description, words.email, words.phone]);
        expect(form.fields[1]).toMatchObject({ required: false, options: [{ id: sales, label: 'Sales' }, { id: repairs, label: 'Repairs' }] });
        expect((await list(visit)).form.title).toBe('Tell us');
        const made = await open(visit, { contactphone: '+۹۰ 555 (000) 00-00', department: repairs }, { locale: 'tr' });
        expect(made.text).toBe('Aldik.');
        expect((await chat(made.ticket.conversation_id)).metadata).toMatchObject({ department_id: repairs });
        expect((await messages(made.ticket.conversation_id))[0].metadata).toMatchObject({ department_id: repairs, source: 'widget', ui_language: 'tr' });
        const [contact] = await contactsOf(visit.id);
        expect(contact.phone ?? (contact.metadata as Row).unverified_phone).toBe('+905550000000');
        expect(await rowOf(made.ticket.conversation_id)).toMatchObject({ department_id: repairs });
        expect((await inInbox(made.ticket.conversation_id)).department_name).toBe('Repairs');
      });
    });

    it('is refused with the field that is wrong, or handed out again when something else is asked now', async () => {
      const visit = newVisitor();
      const { form } = await list(visit);
      const wrong: Array<[Row, string, string]> = [
        [{ subject: '' }, 'field_required', 'subject'], [{ description: ' ' }, 'field_required', 'description'], [{ contactemail: undefined }, 'field_required', 'contactemail'],
        [{ contactemail: 'nobody' }, 'field_invalid', 'contactemail'],
      ];
      for (const [answers, error, field] of wrong) {
        expect(answerOf(await visit.post('/tickets', sending(answers, { revision: form.revision })))).toEqual([400, { error, field, form: true }]);
      }
      // The owner asks for a phone now; what this visitor sees does not.
      await setting({ ticket_form: { fields: { phone: 'required', attachment: 'hidden' } } });
      const changed = await visit.post('/tickets', sending({}, { revision: form.revision }));
      expect(changed.status).toBe(409);
      expect(changed.body).toEqual({ error: 'form_changed', form: (await list(visit)).form });
      expect(changed.body.form.revision).not.toBe(form.revision);
      expect(answerOf(await visit.post('/tickets', sending({}, { revision: changed.body.form.revision })))).toEqual([400, { error: 'field_required', field: 'contactphone', form: true }]);
      // A file for a field that is gone is not left out unseen, whatever revision is named.
      expect((await visit.post('/tickets', sending({ contactphone: '+90 555 000 00 00', attachment: await upload(visit.id) }, { revision: changed.body.form.revision }))).body.error).toBe('form_changed');
      expect(await chatsOf(visit.id)).toEqual([]);
      expect(await contactsOf(visit.id)).toEqual([]);
      expect(told.push).toEqual([]);

      await departments(async (sales) => {
        const seen = (await list(visit)).form;
        const picked = { contactphone: '+90 555 000 00 00', department: sales };
        await q(`UPDATE public.workspace_departments SET enabled = false WHERE id = $1`, [sales]);
        forget();
        expect((await visit.post('/tickets', sending(picked, { revision: seen.revision }))).body.error).toBe('form_changed');
      });
      for (const body of [sending({}, { client_ticket_id: 'mine' }), sending({}, { source: 'mail' }), sending({}, { revision: -1 }), { answers: {} }, sending({}, { answers: null })]) {
        expect(answerOf(await visit.post('/tickets', body))).toEqual([400, { error: 'invalid_request' }]);
      }
    });
  });

  describe('a ticket', () => {
    it('is one conversation of the Inbox, told of once, with a reference and a state for its visitor', async () => {
      const visit = newVisitor();
      const session = randomUUID();
      await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id) VALUES ($1, $2, $3)`, [session, ws, visit.id]);
      const { ticket, ...rest } = await open(visit, { contactname: 'Sara' });
      const id = ticket.conversation_id;
      expect(rest).toEqual({ text: '', continued: false });
      expect(ticket).toEqual({
        reference: expect.stringMatching(TICKET_REFERENCE), subject: WRITTEN.subject, state: 'waiting_for_team', conversation_id: id,
        created_at: expect.any(String), updated_at: expect.any(String), unread: 0,
      });
      const made = await chat(id);
      expect(made).toMatchObject({ status: 'open', subject: WRITTEN.subject, tags: [], visitor_session_id: session, metadata: { visitor_id: visit.id, ai_state: 'needs_human' } });
      const [contact, ...more] = await contactsOf(visit.id);
      expect(more).toEqual([]);
      expect(contact).toMatchObject({ id: made.contact_id, name: 'Sara' });
      expect(contact.email ?? (contact.metadata as Row).unverified_email).toBe(WRITTEN.contactemail);
      // Every client reads it as an ordinary first message.
      expect(await said(id)).toEqual([['contact', BODY]]);
      expect(told.push).toMatchObject([{ conversationId: id, text: BODY, channel: 'widget' }]);
      expect(told.mail).toEqual([]);
      expect(await eventsOf(id)).toEqual([
        { event_type: 'created', actor_type: 'visitor', payload: { source: 'widget' } },
        { event_type: 'ticket_created', actor_type: 'visitor', payload: { reference: ticket.reference, source: 'chat', follow_up_of: null } },
      ]);
      expect(await rowOf(id)).toMatchObject({ workspace_id: ws, source: 'chat', delivered_at: expect.any(Date), follow_up_of: null, department_id: null });

      expect(await list(visit)).toEqual({ tickets: [same(ticket)], form: null, closed: 'busy' });
      const thread = (await threadOf(visit, id)).body;
      expect(thread.ticket).toEqual(same(ticket));
      expect(Object.keys((await visit.get(`/history?workspace_id=${ws}&conversation_id=${id}`)).body)).toEqual(['messages', 'with_team']);
      expect((thread.messages as Row[]).filter((m) => m.role === 'visitor').map((m) => m.text)).toEqual([BODY]);
      expect(((await visit.get(`/conversations?workspace_id=${ws}`)).body.conversations as Row[]).map((c) => c.id)).toEqual([id]);
      const row = await inInbox(id);
      expect(row.ticket).toEqual({ reference: ticket.reference, subject: WRITTEN.subject, source: 'chat', created_at: ticket.created_at, follow_up_of: null });
      expect((await world.get(`/api/conversations/${id}?workspace_id=${ws}`)).body.conversation.ticket).toEqual(row.ticket);
    });

    it('is waited for by one side or the other, is resolved, comes back and ends as its conversation does', async () => {
      const visit = newVisitor();
      const { ticket } = await open(visit);
      const id = ticket.conversation_id;
      const now = async () => { const [t] = (await list(visit)).tickets; return [t.state, t.unread]; };
      await reply(id);
      expect(await now()).toEqual(['waiting_for_you', 1]);
      expect((await visit.post(`/conversations/${id}/read`, {})).status).toBe(200);
      expect(await now()).toEqual(['waiting_for_you', 0]);
      await message(visit, 'Thank you', { conversation_id: id });
      expect(await now()).toEqual(['waiting_for_team', 0]);
      // What only the team reads is no answer.
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata) VALUES ($1, 'agent', $2, 'Ask the store first', '{"internal": true}')`, [id, world.owner]);
      expect(await now()).toEqual(['waiting_for_team', 0]);
      await status(id, 'pending');
      expect(await now()).toEqual(['waiting_for_you', 0]);
      await status(id, 'resolved');
      expect(await now()).toEqual(['resolved', 0]);
      // A resolved one is theirs to go on in: no second one beside it.
      expect((await visit.post('/tickets', sending())).body).toMatchObject({ error: 'ticket_open', ticket: { conversation_id: id, state: 'resolved' } });
      expect((await message(visit, 'Still broken', { conversation_id: id })).conversation_id).toBe(id);
      expect((await chat(id)).status).toBe('open');
      expect(await now()).toEqual(['waiting_for_team', 0]);
      await status(id, 'closed');
      expect(await now()).toEqual(['closed', 0]);
      expect((await list(visit)).form).not.toBeNull();
    });

    it('is one of the twenty touched last, and knows its last word however much was written in the others', async () => {
      const visit = newVisitor();
      const before = Array.from({ length: 21 }, () => randomUUID());
      await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata) SELECT id, $1, 'closed', jsonb_build_object('visitor_id', $2::text) FROM unnest($3::uuid[]) AS id`, [ws, visit.id, before]);
      for (const id of before) {
        await q(`INSERT INTO public.visitor_tickets (workspace_id, conversation_id, visitor_id, reference, subject, source, client_ticket_id, request_hash)
          VALUES ($1, $2, $3, $4, 'Before', 'list', gen_random_uuid(), repeat('0', 64))`, [ws, id, visit.id, ticketReference(randomBytes(12))]);
      }
      const { ticket } = await open(visit);
      await reply(ticket.conversation_id);
      // As many as are read for a whole list, one of them not for the visitor.
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata, created_at)
        SELECT $1, 'contact', 'More', CASE n WHEN 1 THEN '{"internal": true}'::jsonb ELSE '{}'::jsonb END, now() + interval '1 hour' FROM generate_series(1, 500) AS n`, [before[0]]);
      const { tickets } = await list(visit);
      expect(tickets).toHaveLength(20);
      expect(tickets.find((t) => t.conversation_id === ticket.conversation_id)).toMatchObject({ reference: ticket.reference, state: 'waiting_for_you' });
    });

    it('that is closed can be followed up, by its visitor alone, and both say so', async () => {
      const [visit, stranger] = [newVisitor(), newVisitor()];
      const first = (await open(visit)).ticket;
      const plain = (await message(stranger)).conversation_id;
      await status(first.conversation_id, 'closed');
      await status(plain, 'closed');
      const follow = (who: Visitor, of: unknown) => who.post('/tickets', sending({ subject: 'Again' }, { source: 'list', follow_up_of: of }));
      // Not theirs, unknown, or no ticket: all alike, and nothing is made.
      for (const res of [await follow(stranger, first.conversation_id), await follow(visit, randomUUID()), await follow(stranger, plain)]) expect(answerOf(res)).toEqual([403, DENIED]);
      expect(await ticketsOf(stranger.id)).toEqual([]);
      const second = (await follow(visit, first.conversation_id)).body.ticket;
      expect(second.conversation_id).not.toBe(first.conversation_id);
      expect((await chat(first.conversation_id)).status).toBe('closed');
      expect((await list(visit)).tickets.map((t) => [t.reference, t.state])).toEqual([[second.reference, 'waiting_for_team'], [first.reference, 'closed']]);
      expect((await inInbox(second.conversation_id)).ticket).toMatchObject({ source: 'list', follow_up_of: { reference: first.reference, conversation_id: first.conversation_id } });
      expect((await eventsOf(second.conversation_id)).at(-1)).toMatchObject({ payload: { source: 'list', follow_up_of: first.reference } });
      // One that is not closed is gone on in, never followed up.
      expect((await follow(visit, second.conversation_id)).body).toMatchObject({ error: 'ticket_open', ticket: { reference: second.reference } });
      // So it is while another chat of theirs is the one they write in (from another device, say).
      await q(`INSERT INTO public.conversations (workspace_id, status, metadata, updated_at) VALUES ($1, 'open', jsonb_build_object('visitor_id', $2::text), now() + interval '1 minute')`, [ws, visit.id]);
      expect((await follow(visit, second.conversation_id)).body).toMatchObject({ error: 'ticket_open', ticket: { reference: second.reference } });
    });

    it('sent while everybody is away waits quietly, tagged as a message left is, and mails nobody', async () => {
      const visit = newVisitor();
      for (const mode of ['both', 'prefer']) {
        await away(async () => {
          const { ticket } = await open(visit, {}, { source: 'offline' });
          const made = await routed(ticket.conversation_id);
          expect(made).toMatchObject({ status: 'open', tags: ['offline'], assigned_to: null });
          // The visitor read that nobody is there before they wrote: the thread does not say it again.
          expect(await q(`SELECT body FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'system'`, [made.id])).toEqual([]);
          expect(told.push).toHaveLength(1);
          expect(told.mail).toEqual([]);
          await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [made.id]);
          told.push.length = 0;
        }, { ticket_mode: mode });
      }
      // Beside it the leave-a-message form is as it was, with its mail.
      await away(async () => {
        expect((await visit.post('/offline-messages', { message: 'Call me back', email: 'sara@mail.example', locale: 'en' })).body).toMatchObject({ ok: true, captured: true });
        expect(told.mail).toHaveLength(1);
      });
    });

    it('is given out at once: it waits for no pre-chat form, nor does a chat that waited for one', async () => {
      // The pre-chat form asks who they are; this ticket's own does not.
      await setting({ ticket_form: { fields: { name: 'hidden', email: 'hidden' } } });
      const [first, visit] = [newVisitor(), newVisitor()];
      const made = await routed((await open(first, { contactemail: undefined })).ticket.conversation_id);
      expect(made).toMatchObject({ contact_id: null, metadata: { routing_pending: false, ai_state: 'needs_human' } });
      const id = (await message(visit)).conversation_id;
      await waiting(id);
      expect((await chat(id)).metadata).not.toHaveProperty('routing_outcome');
      expect((await open(visit, { contactemail: undefined })).ticket.conversation_id).toBe(id);
      expect(await routed(id)).toMatchObject({ metadata: { routing_pending: false, ai_state: 'needs_human' } });
    });

    it('is not taken while the workspace takes no message, and its form is not handed out', async () => {
      const visit = newVisitor();
      await away(async () => {
        expect(await list(visit)).toMatchObject({ form: null, closed: 'hidden' });
        expect(answerOf(await visit.post('/tickets', sending()))).toEqual([403, { error: 'offline_capture_disabled', code: 'offline_capture_disabled' }]);
        expect((await visit.post('/offline-messages', { message: 'Hi' })).status).toBe(403);
      }, { offline_mode: 'hide_widget' });
      expect(await chatsOf(visit.id)).toEqual([]);
    });

    it('goes past a filled honeypot quietly, and asks for the consent of the leave-a-message form', async () => {
      const visit = newVisitor();
      expect(answerOf(await visit.post('/tickets', sending({}, { honeypot: 'https://spam.example' })))).toEqual([200, { ticket: null, text: '', continued: false }]);
      expect(await chatsOf(visit.id)).toEqual([]);
      const privacy = (on: boolean) => q(
        `UPDATE public.widget_prechat_settings SET privacy_notice_enabled = $2, privacy_consent_required = $2, privacy_policy_url = 'https://shop.example/privacy' WHERE workspace_id = $1`, [ws, on]);
      await privacy(true);
      try {
        expect(answerOf(await visit.post('/tickets', sending()))).toEqual([400, { error: 'privacy_consent_required', field: 'privacy' }]);
        const { ticket } = await open(visit, {}, { privacy_consent: true });
        await vi.waitFor(async () => expect(JSON.stringify((await contactsOf(visit.id))[0].metadata)).toContain('https://shop.example/privacy'));
        expect((await chat(ticket.conversation_id)).contact_id).toBe((await contactsOf(visit.id))[0].id);
      } finally { await privacy(false); }
    });

    it('takes the answers of the pre-chat form along, as a first message does', async () => {
      const order = { id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required' };
      const made = await world.post(`/api/widget-forms/${ws}`, { placement: 'prechat', name: 'Order', document: { title: 'Your order', intro: '', fields: [order] } });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      try {
        const visit = newVisitor();
        const filled = await visit.post('/identity/prechat', {
          name: 'Sara', form: { id: made.body.form.id, client_submission_id: randomUUID(), revision: 1, locale: 'en', answers: { orderno1: 'A-1' }, sentences: {} },
        });
        expect(filled.status, JSON.stringify(filled.body)).toBe(200);
        const { ticket } = await open(visit);
        expect(await q(`SELECT conversation_id FROM public.widget_form_submissions WHERE visitor_id = $1`, [visit.id])).toEqual([{ conversation_id: ticket.conversation_id }]);
        expect(await contactsOf(visit.id)).toMatchObject([{ id: filled.body.contact_id, name: 'Sara' }]);
      } finally { await q(`DELETE FROM public.widget_forms WHERE workspace_id = $1`, [ws]); }
    });
  });

  describe('one submission, one ticket', () => {
    it('a double click, an answer that was lost and a reload', async () => {
      const visit = newVisitor();
      const body = sending({ contactname: 'Sara', attachment: await upload(visit.id) });
      const both = await Promise.all([visit.post('/tickets', body), visit.post('/tickets', body)]);
      const again = await visit.post('/tickets', body);
      expect([...both, again].map((r) => r.status), JSON.stringify(both.map((r) => r.body))).toEqual([200, 200, 200]);
      const { ticket } = again.body;
      expect(new Set([...both, again].map((r) => r.body.ticket.reference))).toEqual(new Set([ticket.reference]));
      expect(both.filter((r) => r.body.replayed)).toHaveLength(1);
      expect(again.body).toEqual({ ticket: same(ticket), text: '', continued: false, replayed: true });
      // The same page after a reload knows no id of it: it is shown the one that is there.
      expect(answerOf(await visit.post('/tickets', sending()))).toEqual([409, { error: 'ticket_open', ticket: same(ticket) }]);
      expect(await chatsOf(visit.id)).toHaveLength(1);
      expect(await ticketsOf(visit.id)).toHaveLength(1);
      expect(await contactsOf(visit.id)).toHaveLength(1);
      expect(await said(ticket.conversation_id)).toEqual([['contact', BODY]]);
      expect(told.push).toHaveLength(1);
      expect((await eventsOf(ticket.conversation_id)).map((e) => e.event_type)).toEqual(['created', 'ticket_created']);
      // Once it is closed, what was lost is still answered, and a new one is a new one.
      await status(ticket.conversation_id, 'closed');
      expect((await visit.post('/tickets', body)).body).toMatchObject({ replayed: true, ticket: { reference: ticket.reference, state: 'closed' } });
      expect((await open(visit)).ticket.reference).not.toBe(ticket.reference);
    });

    it('a second click that is checked once the first is through is answered as the first', async () => {
      const visit = newVisitor();
      const body = sending({ attachment: await upload(visit.id) });
      let go!: () => void;
      told.hold = new Promise<void>((resolve) => { go = resolve; });
      const second = visit.post('/tickets', body).then((res) => res);
      await vi.waitFor(() => expect(told.hold).toBeNull());
      const first = await visit.post('/tickets', body);
      go();
      expect([first.status, first.body.replayed]).toEqual([200, undefined]);
      // Its conversation is a ticket by now, and its file on a message.
      expect(answerOf(await second)).toEqual([200, { ...first.body, ticket: same(first.body.ticket), replayed: true }]);
      expect(await chatsOf(visit.id)).toHaveLength(1);
      expect(told.push).toHaveLength(1);
    });

    it('a reference that somebody\'s ticket has is drawn again', async () => {
      const taken = (await open(newVisitor())).ticket.reference;
      // The first two of the draws give the one that is taken.
      await q(`CREATE SEQUENCE public.ticket_draws`);
      await q(`CREATE FUNCTION public.ticket_draw() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF nextval('public.ticket_draws') <= 2 THEN NEW.reference := '${taken}'; END IF; RETURN NEW; END $$`);
      await q(`GRANT USAGE ON SEQUENCE public.ticket_draws TO PUBLIC`);
      await q(`CREATE TRIGGER ticket_draw BEFORE INSERT ON public.visitor_tickets FOR EACH ROW EXECUTE FUNCTION public.ticket_draw()`);
      const visit = newVisitor();
      try {
        const { ticket } = await open(visit);
        expect(ticket.reference).not.toBe(taken);
        expect(await said(ticket.conversation_id)).toEqual([['contact', BODY]]);
      } finally {
        await q(`DROP TRIGGER ticket_draw ON public.visitor_tickets`);
        await q(`DROP FUNCTION public.ticket_draw()`);
        await q(`DROP SEQUENCE public.ticket_draws`);
      }
      expect((await ticketsOf(visit.id))).toHaveLength(1);
      expect(await chatsOf(visit.id)).toHaveLength(1);
    });

    it('other words under the same id are told, and change nothing', async () => {
      const visit = newVisitor();
      const body = sending();
      const { ticket } = (await visit.post('/tickets', body)).body;
      for (const changed of [{ ...body, answers: { ...WRITTEN, description: 'Something else' } }, { ...body, source: 'home' }]) {
        expect(answerOf(await visit.post('/tickets', changed))).toEqual([409, { error: 'ticket_key_reused' }]);
      }
      expect(await said(ticket.conversation_id)).toEqual([['contact', BODY]]);
      // Somebody else may have drawn the same id: theirs is their own.
      const stranger = newVisitor();
      const theirs = await stranger.post('/tickets', body);
      expect([theirs.status, theirs.body.replayed]).toEqual([200, undefined]);
      expect(theirs.body.ticket.conversation_id).not.toBe(ticket.conversation_id);
    });

    it('two tabs that send different ones: the second is shown the first', async () => {
      for (let round = 0; round < 3; round += 1) {
        const visit = newVisitor();
        const both = await Promise.all([visit.post('/tickets', sending()), visit.post('/tickets', sending({ subject: 'Another one' }))]);
        expect(both.map((r) => r.status).sort(), JSON.stringify(both.map((r) => r.body))).toEqual([200, 409]);
        const [made, shown] = both[0].status === 200 ? both : [both[1], both[0]];
        expect(shown.body).toMatchObject({ error: 'ticket_open', ticket: { reference: made.body.ticket.reference } });
        expect(await chatsOf(visit.id)).toHaveLength(1);
        expect(await contactsOf(visit.id)).toHaveLength(1);
      }
      expect(told.push).toHaveLength(3);
    });

    it('a message at the same moment is in the ticket\'s conversation, whichever comes first', async () => {
      for (const known of [false, true]) {
        for (let round = 0; round < 3; round += 1) {
          const visit = newVisitor();
          if (known) await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, $2)`, [ws, visit.id]);
          const [ticket, sent] = await Promise.all([visit.post('/tickets', sending()), visit.post('/message', { message: 'Hello', client_message_id: randomUUID(), force_new_conversation: true })]);
          expect([ticket.status, sent.status], JSON.stringify([ticket.body, sent.body])).toEqual([200, 200]);
          const id = ticket.body.ticket.conversation_id;
          expect(sent.body.conversation_id).toBe(id);
          expect(await chatsOf(visit.id)).toHaveLength(1);
          expect((await said(id)).map(([, body]) => body).sort()).toEqual([BODY, 'Hello'].sort());
          // One contact, with what they typed, and it is the conversation's.
          const contacts = await contactsOf(visit.id);
          expect(contacts).toHaveLength(1);
          expect((await chat(id)).contact_id).toBe(contacts[0].id);
          expect(contacts[0].email ?? (contacts[0].metadata as Row).unverified_email).toBe(WRITTEN.contactemail);
        }
      }
    });

    it('so is one typed in the thread while the team is away', async () => {
      await away(async () => {
        for (let round = 0; round < 8; round += 1) {
          const visit = newVisitor();
          const before = await used();
          const left = { message: 'Hello', locale: 'en', client_message_id: randomUUID() };
          const [ticket, sent, twice] = await Promise.all([visit.post('/tickets', sending()), visit.post('/offline-messages', left), visit.post('/offline-messages', left)]);
          expect([ticket.status, sent.status, twice.status], JSON.stringify([ticket.body, sent.body, twice.body])).toEqual([200, 200, 200]);
          const id = ticket.body.ticket.conversation_id;
          expect([sent.body.conversation_id, twice.body.conversation_id]).toEqual([id, id]);
          expect(await chatsOf(visit.id)).toHaveLength(1);
          expect(await used()).toBe(before + 1);
          expect((await said(id)).map(([, body]) => body).sort()).toEqual([BODY, 'Hello'].sort());
          expect((await chat(id)).tags).toEqual(['offline']);
        }
      });
    });

    it('an answer that was lost, then the leave-a-message form: the same words are the ticket, others go on in it', async () => {
      await away(async () => {
        const visit = newVisitor();
        const before = await used();
        const body = sending({}, { source: 'offline' });
        const { ticket } = (await visit.post('/tickets', body)).body;
        const id = ticket.conversation_id;
        const form = { message: `${WRITTEN.subject}\n\n${WRITTEN.description} `, email: WRITTEN.contactemail, name: 'Sara', locale: 'en', client_ticket_id: body.client_ticket_id };
        const left = await visit.post('/offline-messages', form);
        expect(answerOf(left)).toEqual([200, { ok: true, captured: true, conversation_id: id, transitioning: false, message_id: (await messages(id))[0].id, continued: true }]);
        expect(await said(id)).toEqual([['contact', BODY]]);
        expect([told.push.length, told.mail.length]).toEqual([1, 0]);
        // What they add is no more lost than what they said.
        const more = { ...form, message: `${BODY}\nIt is the blue one.` };
        for (let i = 0; i < 2; i += 1) expect((await visit.post('/offline-messages', more)).body).toMatchObject({ conversation_id: id, continued: true });
        expect(await said(id)).toEqual([['contact', BODY], ['contact', more.message]]);
        expect([told.push.length, told.mail.length]).toEqual([2, 1]);
        expect(await chatsOf(visit.id)).toHaveLength(1);
        expect(await used()).toBe(before + 1);
        // Closed since: the same words were in it, other ones are a message of their own.
        await status(id, 'closed');
        expect((await visit.post('/offline-messages', form)).body.conversation_id).toBe(id);
        expect((await visit.post('/offline-messages', { ...form, message: 'Something else' })).body.conversation_id).not.toBe(id);
        // Somebody else's id says nothing, and one that made nothing is as none.
        for (const [who, key] of [[newVisitor(), body.client_ticket_id], [newVisitor(), randomUUID()]] as Array<[Visitor, string]>) {
          const own = await who.post('/offline-messages', { ...form, client_ticket_id: key });
          expect(own.status).toBe(200);
          expect(own.body).not.toHaveProperty('continued');
          expect(own.body.conversation_id).not.toBe(id);
          expect((await chat(own.body.conversation_id)).tags).toEqual(['offline']);
          expect(await chatsOf(who.id)).toHaveLength(1);
        }
      });
    });

    it('the same at one moment is one conversation, and a team that was not told is told', async () => {
      await away(async () => {
        for (let round = 0; round < 6; round += 1) {
          const visit = newVisitor();
          const body = sending();
          const [ticket, left] = await Promise.all([
            visit.post('/tickets', body),
            visit.post('/offline-messages', { message: BODY, email: WRITTEN.contactemail, locale: 'en', client_ticket_id: body.client_ticket_id }),
          ]);
          expect([ticket.status, left.status]).toEqual([200, 200]);
          expect(left.body.conversation_id).toBe(ticket.body.ticket.conversation_id);
          expect(await chatsOf(visit.id)).toHaveLength(1);
        }
        const visit = newVisitor();
        const body = sending();
        told.push.length = 0;
        told.fail = 1;
        expect((await visit.post('/tickets', body)).status).toBe(500);
        expect(told.push).toEqual([]);
        expect((await visit.post('/offline-messages', { message: BODY, email: WRITTEN.contactemail, locale: 'en', client_ticket_id: body.client_ticket_id })).status).toBe(200);
        expect(told.push).toHaveLength(1);
        expect(await chatsOf(visit.id)).toHaveLength(1);
      });
    });

    it('one ticket is open at a time, also behind a message that was left beside it', async () => {
      await away(async () => {
        const visit = newVisitor();
        const { ticket } = await open(visit);
        const left = await visit.post('/offline-messages', { message: 'From another tab', email: WRITTEN.contactemail, locale: 'en' });
        expect(left.body.conversation_id).not.toBe(ticket.conversation_id);
        expect(await list(visit)).toMatchObject({ closed: 'busy', form: null, tickets: [{ reference: ticket.reference }] });
        expect(answerOf(await visit.post('/tickets', sending({ subject: 'Another one' })))).toEqual([409, { error: 'ticket_open', ticket: same(ticket) }]);
        expect(await ticketsOf(visit.id)).toHaveLength(1);
      });
    });

    it('a reply on its way when the ticket is closed is given back, never put in another conversation', async () => {
      const visit = newVisitor();
      const { ticket } = await open(visit);
      const id = ticket.conversation_id;
      const before = await used();
      const kept = randomUUID();
      const reply_ = (over: Row = {}) => visit.post('/message', { message: 'It is still broken', conversation_id: id, client_message_id: randomUUID(), tickets: true, ...over });
      expect((await reply_({ client_message_id: kept })).status).toBe(200);
      await status(id, 'closed');
      const refused = [409, { error: 'ticket_closed', code: 'ticket_closed', ticket: { ...same(ticket), state: 'closed' } }];
      expect(answerOf(await reply_())).toEqual(refused);
      // One whose answer was lost is in it already.
      expect(answerOf(await reply_({ client_message_id: kept }))).toMatchObject([200, { conversation_id: id }]);
      expect((await said(id)).map(([, body]) => body)).toEqual([BODY, 'It is still broken']);
      expect(await chatsOf(visit.id)).toHaveLength(1);
      expect(await used()).toBe(before);
      // Nor in a chat of theirs that is live meanwhile.
      const { conversation_id: live } = await message(visit, 'Another matter', { force_new_conversation: true });
      expect(answerOf(await reply_())).toEqual(refused);
      expect((await said(live)).map(([, body]) => body)).toEqual(['Another matter']);
      await status(live, 'closed');
      // A widget that knows no tickets, and a workspace that has none any more: as any closed chat.
      expect((await reply_({ tickets: undefined })).status).toBe(200);
      await setting({ ticket_mode: 'off' });
      expect((await reply_()).status).toBe(200);
      // A chat that is no ticket is as it was.
      await setting({ ticket_mode: 'both' });
      const other_ = newVisitor();
      const { conversation_id: plain } = await message(other_);
      await status(plain, 'closed');
      const on = await other_.post('/message', { message: 'Again', conversation_id: plain, client_message_id: randomUUID(), tickets: true });
      expect(on.status).toBe(200);
      expect(on.body.conversation_id).not.toBe(plain);
    });

    it('so it is for a visitor of whom nothing could be kept: the message names them while there are tickets', async () => {
      await q(`CREATE FUNCTION public.no_contact() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no contact now'; END $$`);
      await q(`CREATE TRIGGER no_contact BEFORE INSERT ON public.contacts FOR EACH ROW EXECUTE FUNCTION public.no_contact()`);
      const [visit, plain, later] = [newVisitor(), newVisitor(), newVisitor()];
      let nobodys: unknown;
      try {
        const { conversation_id: id } = await message(visit);
        expect(await chat(id)).toMatchObject({ contact_id: null, visitor_session_id: null, metadata: { visitor_id: visit.id } });
        const out = await open(visit);
        expect([out.continued, out.ticket.conversation_id]).toEqual([true, id]);
        nobodys = (await message(later)).conversation_id;
        // With tickets off it says no more than it did.
        await setting({ ticket_mode: 'off' });
        expect((await chat((await message(plain)).conversation_id)).metadata).not.toHaveProperty('visitor_id');
      } finally {
        await q(`DROP TRIGGER no_contact ON public.contacts`);
        await q(`DROP FUNCTION public.no_contact()`);
      }
      // Who they are, said in the ticket, is said of the chat it is made of.
      await setting({ ticket_mode: 'both' });
      expect((await open(later)).ticket.conversation_id).toBe(nobodys);
      expect((await chat(nobodys)).contact_id).toBe((await contactsOf(later.id))[0].id);
    });

    it('the team that could not be told is told by the next request, once', async () => {
      const visit = newVisitor();
      const file = await upload(visit.id);
      const body = sending({ attachment: file });
      told.fail = 1;
      expect(answerOf(await visit.post('/tickets', body))).toEqual([500, { error: 'internal_error' }]);
      const [row] = await ticketsOf(visit.id);
      expect(row.delivered_at).toBeNull();
      expect(told.push).toEqual([]);
      expect(logged.join('\n')).toContain('the live inbox is away');
      const retried = await Promise.all([visit.post('/tickets', body), visit.post('/tickets', body)]);
      expect(retried.map((r) => [r.status, r.body.replayed])).toEqual([[200, true], [200, true]]);
      expect(told.push).toHaveLength(1);
      expect((await eventsOf(row.conversation_id)).map((e) => e.event_type)).toEqual(['created', 'ticket_created']);
      expect(await q(`SELECT status FROM public.conversation_attachments WHERE id = $1`, [file])).toEqual([{ status: 'attached' }]);

      // The request ended before it told them, and the page was loaded again: its next one does.
      const reloaded = newVisitor();
      const lost = (await open(reloaded)).ticket;
      await q(`UPDATE public.visitor_tickets SET delivered_at = NULL WHERE conversation_id = $1`, [lost.conversation_id]);
      told.push.length = 0;
      expect((await reloaded.post('/tickets', sending())).body.error).toBe('ticket_open');
      expect(told.push).toMatchObject([{ conversationId: lost.conversation_id }]);
      expect((await rowOf(lost.conversation_id)).delivered_at).not.toBeNull();
    });
  });

  describe('a live conversation', () => {
    it('becomes the ticket where it stands, without another of the month\'s', async () => {
      for (const at of ['open', 'pending', 'resolved']) {
        const visit = newVisitor();
        const { conversation_id: id } = await message(visit, 'Is anybody there?');
        await waiting(id);
        expect(await list(visit)).toMatchObject({ tickets: [], closed: null, form: { id: 'ticket' } });
        await q(`UPDATE public.conversations SET status = $2::conversation_status, subject = 'Is anybody there?', tags = '{vip}', metadata = metadata || '{"ai_state": "ai_managed"}' WHERE id = $1`, [id, at]);
        const before = await used();
        const out = await open(visit);
        expect(out).toMatchObject({ continued: true, ticket: { conversation_id: id, subject: WRITTEN.subject, state: 'waiting_for_team' } });
        expect(await used()).toBe(before);
        // The team's from now on, whoever answered in it so far.
        expect(await chat(id)).toMatchObject({ status: 'open', subject: 'Is anybody there?', tags: ['vip'], metadata: { ai_state: 'needs_human' } });
        expect(await said(id)).toEqual([['contact', 'Is anybody there?'], ['contact', BODY]]);
        expect((await eventsOf(id)).map((e) => e.event_type)).toEqual(['created', 'ticket_created']);
        expect((await contactsOf(visit.id))[0]).toMatchObject({ id: (await chat(id)).contact_id });
      }
    });

    it('keeps the operator it has, and the department it is in', async () => {
      await departments(async (sales, repairs) => {
        const [held, free] = [newVisitor(), newVisitor()];
        const [a, b] = [(await message(held)).conversation_id, (await message(free)).conversation_id];
        await q(`UPDATE public.conversations SET assigned_to = $2, metadata = metadata || $3 WHERE id = $1`, [a, world.owner, JSON.stringify({ department_id: sales })]);
        await q(`UPDATE public.conversations SET assigned_to = NULL, metadata = metadata || $2 WHERE id = $1`, [b, JSON.stringify({ department_id: sales })]);
        for (const visit of [held, free]) expect((await open(visit, { department: repairs })).continued).toBe(true);
        expect(await chat(a)).toMatchObject({ assigned_to: world.owner, metadata: { department_id: sales } });
        expect((await chat(b)).metadata).toMatchObject({ department_id: repairs });
        // What they chose is on their message, whoever has the conversation.
        expect((await messages(a)).at(-1)!.metadata).toMatchObject({ department_id: repairs });
      });
    });
  });

  describe('whose it is', () => {
    it('is the signed visitor\'s alone: nobody without one, and nothing by a reference, an address or an id', async () => {
      for (const res of [await as(null).get('/tickets?locale=en'), await as(null).post('/tickets', sending())]) expect(answerOf(res)).toEqual([401, { error: 'visitor_unknown' }]);
      const [visit, stranger] = [newVisitor(), newVisitor()];
      const { ticket } = await open(visit);
      // The same address, typed by somebody else: a contact and a ticket of their own.
      const theirs = (await open(stranger)).ticket;
      expect((await list(stranger)).tickets.map((t) => t.reference)).toEqual([theirs.reference]);
      const [mine, other_] = [(await contactsOf(visit.id))[0], (await contactsOf(stranger.id))[0]];
      expect(other_.id).not.toBe(mine.id);
      expect([other_.email, (other_.metadata as Row).unverified_email]).toEqual([null, WRITTEN.contactemail]);
      expect((await chat(theirs.conversation_id)).contact_id).toBe(other_.id);
      for (const path of [`/tickets?locale=en&reference=${ticket.reference}`, `/tickets?locale=en&conversation_id=${ticket.conversation_id}`]) {
        expect(JSON.stringify((await stranger.get(path)).body)).not.toContain(String(ticket.reference));
      }
      const thread = await threadOf(stranger, ticket.conversation_id);
      expect(JSON.stringify(thread.body)).not.toMatch(/Broken parcel|reference/);
      expect(thread.status).toBe(403);
    });

    it('stays in its workspace, for the same visitor and the same address in both', async () => {
      const visit = newVisitor();
      const next = as(visit.id, other);
      const [a, b] = [(await open(visit)).ticket, (await open(next)).ticket];
      expect((await list(visit)).tickets.map((t) => t.reference)).toEqual([a.reference]);
      expect((await list(next)).tickets.map((t) => t.reference)).toEqual([b.reference]);
      await q(`UPDATE public.conversations SET status = 'closed' WHERE id = ANY ($1)`, [[a.conversation_id, b.conversation_id]]);
      expect(answerOf(await next.post('/tickets', sending({}, { follow_up_of: a.conversation_id })))).toEqual([403, DENIED]);
      // This workspace's token never opens one of the other's.
      const crossed = await visit.post('/tickets', sending({}, { workspace_id: other }));
      expect(crossed.status).toBeGreaterThanOrEqual(400);
      expect(await world.count(`SELECT count(*) AS n FROM public.visitor_tickets WHERE workspace_id = $1`, [other])).toBe(1);
      expect((await inbox()).some((c) => c.id === b.conversation_id)).toBe(false);
    });

    it('follows its conversation: to another device of theirs, and away from who sent it once that is somebody else\'s', async () => {
      const visit = newVisitor();
      const body = sending();
      const { ticket } = (await visit.post('/tickets', body)).body;
      const id = ticket.conversation_id;
      // A session is linked to a contact once who they are is proven (widgetIdentity.ts).
      const device = newVisitor();
      expect((await list(device)).tickets).toEqual([]);
      await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3)`, [ws, device.id, (await chat(id)).contact_id]);
      expect(await list(device)).toEqual({ tickets: [same(ticket)], form: null, closed: 'busy' });
      expect(answerOf(await device.post('/tickets', sending()))).toEqual([409, { error: 'ticket_open', ticket: same(ticket) }]);
      const [someone] = await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'Someone') RETURNING id`, [ws]);
      await q(`UPDATE public.conversations SET contact_id = $2, visitor_session_id = NULL, metadata = '{}' WHERE id = $1`, [id, someone.id]);
      expect((await list(visit)).tickets).toEqual([]);
      expect(answerOf(await visit.post('/tickets', body))).toEqual([403, DENIED]);
      // Nor does what they write next go there.
      for (const over of [{ force_new_conversation: true }, {}]) {
        const next = await message(visit, 'Only for you', over);
        expect(next.conversation_id).not.toBe(id);
        await status(next.conversation_id, 'closed');
      }
      expect(JSON.stringify(await said(id))).not.toContain('Only for you');
    });

    it('a chat another device made a ticket of is not where that device writes once it is another customer\'s', async () => {
      const [first, device] = [newVisitor(), newVisitor()];
      const { conversation_id: id } = await message(first);
      const contact = (await chat(id)).contact_id;
      await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3)`, [ws, device.id, contact]);
      expect((await open(device)).ticket.conversation_id).toBe(id);
      const [customer] = await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'Customer two') RETURNING id`, [ws]);
      await q(`UPDATE public.visitor_sessions SET contact_id = $2 WHERE visitor_id = $1`, [device.id, customer.id]);
      for (const over of [{ force_new_conversation: true }, {}]) {
        const next = await message(device, 'Only for me', over);
        expect(next.conversation_id).not.toBe(id);
        expect((await threadOf(device, next.conversation_id)).status).toBe(200);
      }
      expect(JSON.stringify(await said(id))).not.toContain('Only for me');
    });

    it('a file is their own, there and unused, or none', async () => {
      const [visit, stranger] = [newVisitor(), newVisitor()];
      const mine = await upload(visit.id);
      const refused = [
        await upload(stranger.id), randomUUID(), await upload(visit.id, { status: 'failed' }), await upload(visit.id, { workspace_id: other }),
      ];
      for (const attachment of refused) {
        expect(answerOf(await visit.post('/tickets', sending({ attachment })))).toEqual([400, { error: 'file_missing', field: 'attachment', form: true }]);
      }
      expect(await chatsOf(visit.id)).toEqual([]);
      const { ticket } = await open(visit, { attachment: mine });
      const [first] = await messages(ticket.conversation_id);
      expect(first.metadata).toMatchObject({ attachment_id: mine });
      expect(await q(`SELECT status, message_id, conversation_id FROM public.conversation_attachments WHERE id = $1`, [mine])).toEqual([{ status: 'attached', message_id: first.id, conversation_id: ticket.conversation_id }]);
      expect(told.push).toMatchObject([{ attachmentCount: 1 }]);
      // It is on a message now: not for a second ticket.
      await status(ticket.conversation_id, 'closed');
      expect((await visit.post('/tickets', sending({ attachment: mine }))).body.error).toBe('file_missing');
      await setting({ attachments_enabled: false });
      try { expect(asked((await list(visit)).form)).not.toContain('attachment'); } finally { await setting({ attachments_enabled: true }); }
    });
  });

  describe('the month\'s conversations', () => {
    it('a ticket is one when it makes one, and a full month is told as the leave-a-message form is', async () => {
      const [visit, twice, fresh, known] = [newVisitor(), newVisitor(), newVisitor(), newVisitor()];
      const { conversation_id: live } = await message(known);
      const before = await used();
      await open(visit);
      expect(await used()).toBe(before + 1);
      await onPlan({ ...PLANNED, max_conversations: before + 2 }, async () => {
        // The last one of the month, sent twice at once.
        const body = sending();
        const both = await Promise.all([twice.post('/tickets', body), twice.post('/tickets', body)]);
        expect(both.map((r) => r.status), JSON.stringify(both.map((r) => r.body))).toEqual([200, 200]);
        expect(await used()).toBe(before + 2);
        const [refused, form] = [await fresh.post('/tickets', sending()), await fresh.post('/offline-messages', { message: 'Hi', locale: 'en' })];
        expect(refused.status).toBeGreaterThanOrEqual(400);
        expect(answerOf(refused)).toEqual(answerOf(form));
        expect(await chatsOf(fresh.id)).toEqual([]);
        // One that is there costs none.
        expect((await open(known)).ticket.conversation_id).toBe(live);
        expect(await used()).toBe(before + 2);
        await locks(true);
        try {
          expect((await chat((await open(fresh)).ticket.conversation_id)).tags).toEqual(['over_quota']);
          await away(async () => { expect((await chat((await open(newVisitor())).ticket.conversation_id)).tags).toEqual(['offline', 'over_quota']); });
        } finally { await locks(false); }
      });
    });

    it('a chat the plan locked keeps its ticket to itself', async () => {
      const visit = newVisitor();
      const { ticket } = await open(visit);
      await routed(ticket.conversation_id);
      await q(`UPDATE public.conversations SET created_at = now() - interval '60 days' WHERE id = $1`, [ticket.conversation_id]);
      await q(`ALTER TABLE public.conversations DISABLE TRIGGER USER`);
      await q(`UPDATE public.conversations SET updated_at = now() - interval '60 days' WHERE id = $1`, [ticket.conversation_id]);
      await q(`ALTER TABLE public.conversations ENABLE TRIGGER USER`);
      expect((await inInbox(ticket.conversation_id)).ticket).toMatchObject({ reference: ticket.reference });
      await onPlan({ ...PLANNED, data_retention_days: 7 }, async () => {
        await locks(true);
        try {
          const row = await inInbox(ticket.conversation_id);
          expect(row.locked_by_retention).toBe(true);
          expect(row).not.toHaveProperty('ticket');
          // The operator still reaches its visitor: in a new one, as past any chat the plan locked.
          const [{ id: session }] = await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id) VALUES ($1, $2) RETURNING id`, [ws, visit.id]);
          const out = await world.post('/api/conversations/start-from-visitor', { workspace_id: ws, visitor_session_id: session });
          expect(out.body).toMatchObject({ ok: true, created: true });
          expect(out.body.conversation_id).not.toBe(ticket.conversation_id);
          await reply(out.body.conversation_id, 'Is it solved?');
        } finally { await locks(false); }
      });
    });
  });

  it('is counted as a message is, and its list by itself', async () => {
    const visit = newVisitor();
    await setting({ ticket_mode: 'off' });
    const sent = [];
    for (let i = 0; i < 16; i += 1) sent.push((await visit.post('/tickets', sending())).status);
    expect(sent).toEqual([...Array(15).fill(403), 429]);
    const tooMany = await visit.post('/message', { message: 'Hi', client_message_id: randomUUID() });
    expect(tooMany.status).toBe(429);
    expect(Number(tooMany.headers['retry-after'])).toBeGreaterThan(0);
    const read = [];
    for (let i = 0; i < 31; i += 1) read.push((await visit.get('/tickets?locale=en')).status);
    expect(read).toEqual([...Array(30).fill(403), 429]);
  });

  describe('at the end of a guided flow', () => {
    const goto = (step: string) => ({ type: 'goto', step });
    const FLOW = {
      v: 1, start: 'topicask',
      steps: [
        { id: 'topicask', type: 'choices', text: 'What is it about?', style: 'quick', choices: [{ id: 'orderpick', label: 'An order', action: goto('whostep1') }] },
        { id: 'whostep1', type: 'department', text: 'Who do you need?', departments: [], next: 'ticketst' },
        { id: 'ticketst', type: 'ticket', text: 'Write it down for us.', department_id: '' },
      ],
    };
    async function flowToTicket(visit: Visitor, choose: string): Promise<Row> {
      const made = await world.post(`/api/widget-flows/${ws}`, { name: 'Help', draft: FLOW });
      expect(made.status, JSON.stringify(made.body)).toBe(201);
      const live = await world.post(`/api/widget-flows/${ws}/${made.body.flow.id}/publish`, { expected_version: 1 });
      expect(live.status, JSON.stringify(live.body)).toBe(200);
      forget();
      let state = (await visit.post('/flows/start', { flow_id: made.body.flow.id, start_id: randomUUID(), locale: 'en' })).body.state;
      for (const act of [{ do: 'choose', choice: 'orderpick' }, { do: 'department', department_id: choose }]) {
        const res = await visit.post(`/flows/runs/${state.run_id}/act`, { action_id: randomUUID(), step: state.step, node: state.node, conversation_id: null, locale: 'en', ...act });
        expect(res.status, JSON.stringify(res.body)).toBe(200);
        state = res.body.state;
      }
      return state;
    }
    const runOf = async (id: unknown) => (await q(`SELECT * FROM public.widget_flow_runs WHERE id = $1`, [id]))[0];
    afterEach(async () => { await q(`DELETE FROM public.widget_flows WHERE workspace_id = $1`, [ws]); });

    it('it ends the flow, once, with what was chosen on the way and the department it led to', async () => {
      await departments(async (_sales, repairs) => {
        const [visit, stranger] = [newVisitor(), newVisitor()];
        const state = await flowToTicket(visit, repairs);
        expect(state).toMatchObject({ status: 'active', outcome: null, node: 'ticketst', conversation_id: null });
        expect(await chatsOf(visit.id)).toEqual([]);
        // Somebody else's run is no flow of theirs.
        const theirs = (await open(stranger, {}, { source: 'flow', flow_run: state.run_id })).ticket;
        expect(await said(theirs.conversation_id)).toEqual([['contact', BODY]]);
        expect(await rowOf(theirs.conversation_id)).toMatchObject({ source: 'flow', department_id: null });

        const body = sending({}, { source: 'flow', flow_run: state.run_id });
        const [first, second] = await Promise.all([visit.post('/tickets', body), visit.post('/tickets', body)]);
        expect([first.status, second.status], JSON.stringify([first.body, second.body])).toEqual([200, 200]);
        const id = first.body.ticket.conversation_id;
        expect(await rowOf(id)).toMatchObject({ source: 'flow', department_id: repairs });
        expect((await chat(id)).metadata).toMatchObject({ department_id: repairs });
        const lines = await said(id);
        expect(lines).toHaveLength(2);
        expect(lines).toContainEqual(['contact', BODY]);
        expect(lines).toContainEqual(['bot', 'Chosen in the guided steps\nWhat is it about? An order\nWho do you need? Repairs']);
        expect(await runOf(state.run_id)).toMatchObject({ status: 'ended', outcome: 'ticket', conversation_id: id });
      });
    });

    it('a department it led to that is gone by then costs nobody their ticket', async () => {
      await departments(async (_sales, repairs) => {
        const visit = newVisitor();
        const state = await flowToTicket(visit, repairs);
        await q(`DELETE FROM public.workspace_departments WHERE id = $1`, [repairs]);
        forget();
        const id = (await open(visit, {}, { source: 'flow', flow_run: state.run_id })).ticket.conversation_id;
        expect(await rowOf(id)).toMatchObject({ source: 'flow', department_id: null });
        expect((await chat(id)).metadata).not.toHaveProperty('department_id');
        expect(await runOf(state.run_id)).toMatchObject({ status: 'ended', outcome: 'ticket', conversation_id: id });
      });
    });

    it('it leads to the team while there are none', async () => {
      await departments(async (sales) => {
        const visit = newVisitor();
        await setting({ ticket_mode: 'off' });
        const state = await flowToTicket(visit, sales);
        expect(state).toMatchObject({ outcome: 'human' });
        expect(await ticketsOf(visit.id)).toEqual([]);
        expect(await chatsOf(visit.id)).toHaveLength(1);
      });
    });
  });

  describe('the workspace\'s setting', () => {
    const save = async (patch: Row) => answerOf(await world.send('patch', `/api/widget-settings/${ws}`, patch));
    const stored = async () => (await q(`SELECT ticket_mode, ticket_form FROM public.widget_settings WHERE workspace_id = $1`, [ws]))[0];

    it('is saved whole, and refused with what is wrong with it', async () => {
      const form = { title: 'Tell us', fields: { phone: 'optional' } };
      const [code, body] = await save({ ticket_mode: 'prefer', ticket_form: form });
      expect(code, JSON.stringify(body)).toBe(200);
      expect(await stored()).toMatchObject({ ticket_mode: 'prefer', ticket_form: { title: 'Tell us', fields: { phone: 'optional', email: 'required' } } });
      for (const wrong of [{ ticket_mode: 'always' }, { ticket_form: { colour: 'red' } }, { ticket_form: { title: 'x'.repeat(81) } }, { ticket_form: [] }]) expect((await save(wrong))[0]).toBe(400);
      expect((await stored()).ticket_mode).toBe('prefer');
      expect((await save({ ticket_mode: 'off', ticket_form: {} }))[0]).toBe(200);
    });

    it('is not turned on without the plan, nor while that cannot be read; off is always taken', async () => {
      await setting({ ticket_mode: 'off' });
      await onPlan({ widget_chat: true }, async () => {
        const [code, body] = await save({ ticket_mode: 'both' });
        expect([code, (body as Row).error, (body as Row).denied]).toEqual([403, 'plan_upgrade_required', ['widget_tickets']]);
        expect((await save({ ticket_mode: 'off', ticket_form: {} }))[0]).toBe(200);
      });
      await onPlan(PLANNED, async () => {
        await planUnreadable(async () => {
          expect((await save({ ticket_mode: 'both' }))[0]).toBe(503);
          expect((await save({ ticket_mode: 'off' }))[0]).toBe(200);
        });
        expect((await save({ ticket_mode: 'both' }))[0]).toBe(200);
      });
      expect((await stored()).ticket_mode).toBe('both');
    });
  });

  describe('switched off', () => {
    it('there is no list, no form and no ticket; the ones that are there stay chats that are read and answered', async () => {
      const [visit, fresh] = [newVisitor(), newVisitor()];
      const { ticket } = await open(visit);
      const id = ticket.conversation_id;
      const isOff = async () => {
        for (const res of [await visit.get('/tickets?locale=en'), await fresh.post('/tickets', sending())]) expect(answerOf(res)).toEqual([403, OFF]);
        expect(Object.keys((await threadOf(visit, id)).body)).toEqual(['messages', 'with_team']);
        expect((await message(visit, 'Any news?', { conversation_id: id })).conversation_id).toBe(id);
        await reply(id, 'Tomorrow.');
        expect((await said(id)).slice(-2)).toEqual([['contact', 'Any news?'], ['agent', 'Tomorrow.']]);
        // The team still sees what it is.
        expect((await inInbox(id)).ticket).toMatchObject({ reference: ticket.reference, subject: WRITTEN.subject });
      };
      await setting({ ticket_mode: 'off' });
      await isOff();
      await setting({ ticket_mode: 'both' });
      await onPlan({ widget_chat: true, max_conversations: -1 }, isOff);
      // The setting was kept: with the plan it is as before.
      expect((await list(visit)).tickets.map((t) => t.reference)).toEqual([ticket.reference]);
      await setting({ chat_enabled: false });
      try {
        for (const res of [await visit.get('/tickets?locale=en'), await fresh.post('/tickets', sending())]) expect(answerOf(res)).toEqual([403, { error: 'Chat not enabled' }]);
      } finally { await setting({ chat_enabled: true }); }
      expect(await ticketsOf(fresh.id)).toEqual([]);
    });

    it('a plan that cannot be read is no "no": they ask again', async () => {
      const visit = newVisitor();
      await onPlan(PLANNED, async () => {
        await planUnreadable(async () => {
          for (const res of [await visit.get('/tickets?locale=en'), await visit.post('/tickets', sending())]) expect(answerOf(res)).toEqual([503, UNREADABLE]);
        });
        expect((await open(visit)).ticket.state).toBe('waiting_for_team');
      });
      expect(await ticketsOf(visit.id)).toHaveLength(1);
    });
  });

  describe('what it is not', () => {
    it('a thread of the platform\'s support, or a conversation of its workspace', async () => {
      const support = randomUUID();
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Support', $2, $3)`, [support, `support-${support.slice(0, 8)}`, world.owner]);
      await q(`INSERT INTO public.platform_support_settings (id, enabled, workspace_id) VALUES (true, true, $1) ON CONFLICT (id) DO UPDATE SET enabled = true, workspace_id = excluded.workspace_id`, [support]);
      const { ticket } = await open(newVisitor());
      expect((await chat(ticket.conversation_id)).workspace_id).toBe(ws);
      expect(await world.count('SELECT count(*) AS n FROM public.platform_support_threads')).toBe(0);
      expect(await world.count('SELECT count(*) AS n FROM public.conversations WHERE workspace_id = $1', [support])).toBe(0);
      expect(await world.count('SELECT count(*) AS n FROM public.contacts WHERE workspace_id = $1', [support])).toBe(0);
    });

    it('a ticket of the workspace\'s WHMCS: its customer opens one, and the WHMCS is not asked anything', async () => {
      const visit = newVisitor();
      const [installation] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, status) VALUES ($1, 'whmcs', 'installed') RETURNING id`, [ws]);
      const { storeInstallationSecret } = await import('../../../server/services/commerce/credentials.js');
      await storeInstallationSecret(world.config, installation.id as string, 'installation-secret-of-this-test-0123456789');
      await q(`INSERT INTO public.commerce_connections (workspace_id, installation_id, provider_type, store_id, approved_origin, health, permissions)
        VALUES ($1, $2, 'whmcs', $3, 'https://billing.example', 'connected', '{"tickets": true}')`, [ws, installation.id, 'https://billing.example/whmcs']);
      const [contact] = await q(`INSERT INTO public.contacts (workspace_id, name, email, metadata) VALUES ($1, 'Client', 'client@mail.example', $2) RETURNING id`,
        [ws, JSON.stringify({ visitor_id: visit.id, whmcs_user_id: '7' })]);
      await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3)`, [ws, visit.id, contact.id]);
      const { ticket } = await open(visit, { contactemail: undefined });
      await list(visit);
      await message(visit, 'And one more thing', { conversation_id: ticket.conversation_id });
      await reply(ticket.conversation_id);
      expect((await chat(ticket.conversation_id)).contact_id).toBe(contact.id);
      expect(told.store).toEqual([]);
      // The same client asking WHMCS something is seen here.
      const { WhmcsConnector } = await import('../../../server/services/commerce/connectors/whmcs.js');
      await new WhmcsConnector({ origin: 'https://billing.example', baseUrl: 'https://billing.example/whmcs', installationId: 'i', secret: 's'.repeat(32) })
        .call('health', {}, {} as never).catch(() => undefined);
      expect(told.store).toHaveLength(1);
    });
  });

  // The last one: it takes the table away.
  it('before migration 452 everything else is as it was, and a save says what it waits for', async () => {
    const visit = newVisitor();
    const { ticket } = await open(visit);
    await q('DROP FUNCTION public.visitor_ticket_create(uuid, text, uuid, text, text, text, uuid, text, uuid, uuid, uuid, text, jsonb, jsonb, text[], boolean)');
    await q('DROP TABLE public.visitor_tickets CASCADE');
    await q('ALTER TABLE public.widget_settings DROP COLUMN ticket_mode, DROP COLUMN ticket_form');
    // ensure_active_conversation() as it was: with 452's it would read the table.
    await applyMigrationSql(world.base.db, readFileSync(resolve(process.cwd(), 'database/migrations/334_widget_contact_match_own_channel.sql'), 'utf8'));
    forget();
    const id = ticket.conversation_id;
    for (const res of [await visit.get('/tickets?locale=en'), await visit.post('/tickets', sending())]) expect(answerOf(res)).toEqual([403, OFF]);
    expect((await message(visit, 'Still there?', { conversation_id: id })).conversation_id).toBe(id);
    expect((await threadOf(visit, id)).body).not.toHaveProperty('ticket');
    expect((await chat((await message(newVisitor())).conversation_id)).status).toBe('open');
    expect((await visit.post('/offline-messages', { message: 'Hi', locale: 'en' })).status).toBe(200);
    const row = await inInbox(id);
    expect(row.id).toBe(id);
    expect(row).not.toHaveProperty('ticket');
    for (const patch of [{ ticket_mode: 'both' }, { ticket_form: { title: 'Tell us' } }]) {
      const res = await world.send('patch', `/api/widget-settings/${ws}`, patch);
      expect(answerOf(res)).toEqual([409, { error: 'tickets_migration_required' }]);
    }
    expect((await world.send('patch', `/api/widget-settings/${ws}`, { brand_name: 'The shop' })).status).toBe(200);
  });
});

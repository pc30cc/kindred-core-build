// @vitest-environment node
/**
 * The workspace's own forms (migration 450;
 * docs/visitor-widget/P3A.md) through the real panel and widget routes, on a
 * database built by the whole chain: who may write a form and over whose
 * version, a form asked for and answered in a chat, a retry and a double click
 * that write once, the files and the visitors that are not theirs, changed
 * answers, the pre-chat and leave-a-message forms, what was agreed to, a merge, an export and an erasure.
 *
 * The visitor is a signed one, the operator has a real session. Only the push
 * and the owners' mail are caught (their text is looked at).
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { submissionHash } from '../../../server/services/widget/forms/submissions.js';
import { formFieldItemId } from '../../../shared/widgetForms';
import { createTranslationPgWorld, everyPlanKeyBut, type Row, type TranslationPgWorld } from './translationPgWorld';

const told = vi.hoisted(() => ({ push: [] as Array<Record<string, unknown>>, mail: [] as Array<Record<string, unknown>> }));
vi.mock('../../../server/services/push/index.js', async (original) => ({
  ...(await original<object>()), notifyInboundMessage: async (_c: unknown, input: Record<string, unknown>) => { told.push.push(input); },
}));
vi.mock('../../../server/services/widget/offlineNotice.js', async (original) => ({
  ...(await original<object>()), notifyOfflineCapture: async (_c: unknown, _ws: string, input: Record<string, unknown>) => { told.mail.push(input); },
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';

const order = { id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required', editable: true };
const reach = { id: 'reachby1', type: 'contact_preference', label: 'How should we answer?', state: 'optional' };
const offers = { id: 'offers01', type: 'agreement', label: 'Send me offers', state: 'optional', purpose: 'marketing', url: 'https://shop.example/offers' };
const terms = { id: 'terms001', type: 'agreement', label: 'I accept the terms', state: 'required', purpose: 'terms' };
const mail = { id: 'mailadd1', type: 'email', label: 'Invoice address', state: 'optional', saveTo: 'email' };
const photo = { id: 'photo001', type: 'attachment', label: 'Photo', state: 'optional' };
const day = { id: 'delivery', type: 'date', label: 'Delivery day', state: 'optional', editable: true };
const doc = (fields: Row[], title = 'Your order') => ({ title, intro: '', fields });

suite('the workspace\'s forms, by the routes (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let token: string;
  let credential: (visitor: string) => string;
  let forget: () => void;
  let address = '45.33.32.1';
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  const panel = (path = '') => `/api/widget-forms/${ws}${path}`;
  /** A visitor of the widget, signed. */
  const as = (visitor: string | null, headers: Record<string, string> = {}) => {
    const call = (method: 'get' | 'post' | 'patch', path: string, body?: Row) => {
      let r = request(world.app)[method](`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', token).set('X-Forwarded-For', address);
      if (visitor) r = r.set('x-widget-visitor', credential(visitor));
      for (const [k, v] of Object.entries(headers)) r = r.set(k, v);
      return body ? r.send({ workspace_id: ws, ...body }) : r;
    };
    return { get: (p: string) => call('get', p), post: (p: string, b: Row) => call('post', p, b), patch: (p: string, b: Row) => call('patch', p, b) };
  };
  async function newForm(placement: string, fields: Row[], over: Row = {}): Promise<Row> {
    if (placement !== 'chat') await q(`DELETE FROM public.widget_forms WHERE workspace_id = $1 AND placement = $2`, [ws, placement]);
    const made = await world.post(panel(), { placement, name: 'Order help', document: doc(fields), ...over });
    expect(made.status, JSON.stringify(made.body)).toBe(201);
    return made.body.form;
  }
  /** A visitor with a contact and an open conversation. */
  async function visitorWithChat(contact: Row = {}) {
    const [visitor, contactId, session, conversation] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await q(`INSERT INTO public.contacts (id, workspace_id, name, email, metadata) VALUES ($1, $2, $3, $4, $5)`,
      [contactId, ws, contact.name ?? null, contact.email ?? null, JSON.stringify({ visitor_id: visitor })]);
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, contact_id) VALUES ($1, $2, $3, $4)`, [session, ws, visitor, contactId]);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id, metadata) VALUES ($1, $2, 'open', $3, $4, $5)`,
      [conversation, ws, contactId, session, JSON.stringify({ visitor_id: visitor })]);
    return { visitor, contactId, conversation };
  }
  async function asked(fields: Row[], contact: Row = {}) {
    const [form, who] = [await newForm('chat', fields), await visitorWithChat(contact)];
    const sent = await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: who.conversation, form_id: form.id, client_message_id: randomUUID() });
    expect(sent.status, JSON.stringify(sent.body)).toBe(200);
    return { form, ...who, visit: as(who.visitor) };
  }
  /** The agreements as the widget drew them. */
  const sentencesOf = (form: Row): Row => Object.fromEntries(((form.document as Row).fields as Row[]).filter((f) => f.type === 'agreement').map((f) => [f.id, f.label]));
  const answer = (who: { conversation: string; form: Row }, answers: Row, over: Row = {}) => ({
    client_submission_id: randomUUID(), revision: who.form.revision, locale: 'en', answers, sentences: sentencesOf(who.form), conversation_id: who.conversation, ...over,
  });
  const upload = async (visitor: string) => (await q(
    `INSERT INTO public.conversation_attachments (workspace_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, uploaded_by_visitor_id, status)
     VALUES ($1, 'local', $2, 'crack.png', 'image/png', 10, 'visitor', $3, 'uploaded') RETURNING id`, [ws, `workspace/${ws}/attachments/chat/2026/12/${randomUUID()}-crack.png`, visitor]))[0].id as string;
  const messages = (conversation: string) => q(`SELECT id, sender_type::text, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id`, [conversation]);
  const submissions = (visitor: string) => q(`SELECT * FROM public.widget_form_submissions WHERE visitor_id = $1 ORDER BY created_at`, [visitor]);
  /** What was agreed to, or not: it is in the submission itself. */
  const agreed = (row: Row) => (row.answers as Row[]).filter((a) => a.type === 'agreement');

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'widget_forms_routes');
    ws = world.ws;
    const { widgetRouter } = await import('../../../server/routes/widget.js');
    world.app.use('/api/widget', widgetRouter);
    world.app.use('/api/widget-forms', (await import('../../../server/routes/widgetForms.js')).widgetFormsRouter);
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    token = createSessionToken(ws, ORIGIN);
    credential = (v) => issueVisitorCredential({ v, w: ws, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    forget = () => { __resetWidgetConfigCachesForTests(); clearEntitlementCache(); };
    await q(`UPDATE public.widget_settings SET chat_enabled = true, attachments_enabled = true, locale = 'en' WHERE workspace_id = $1`, [ws]);
    await q(`INSERT INTO public.widget_prechat_settings (workspace_id, require_email) VALUES ($1, false) ON CONFLICT (workspace_id) DO UPDATE SET require_email = false`, [ws]);
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  // Every test's visitors come from an address of their own (the widget's limits count by it).
  let tests = 0;
  beforeEach(() => { address = `45.33.32.${++tests}`; told.push.length = told.mail.length = 0; forget(); });

  /** The plan without the forms, or without what else is named, for one block. */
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

  /** The plan answers, but not for the forms: its read fails. Inside withoutPlan, where the plan is asked. */
  async function unreadableForms(run: () => Promise<void>) {
    const fn = 'public.check_workspace_entitlement';
    await q(`ALTER FUNCTION ${fn}(uuid, text) RENAME TO check_workspace_entitlement_real`);
    try {
      await q(`CREATE FUNCTION ${fn}(_workspace_id uuid, _feature text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
        BEGIN
          IF _feature = 'advanced_forms' THEN RAISE EXCEPTION 'no answer'; END IF;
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

  describe('the panel', () => {
    it('makes one pre-chat form, says what is wrong with a document, and never writes over another save', async () => {
      const form = await newForm('prechat', [order]);
      expect(form).toMatchObject({ placement: 'prechat', name: 'Order help', enabled: true, revision: 1 });
      expect((await world.post(panel(), { placement: 'prechat', name: 'Second', document: doc([order]) })).body).toEqual({ error: 'form_exists' });
      const bad = await world.post(panel(), { placement: 'chat', name: 'Pay', document: doc([{ ...order, label: 'Card number' }]) });
      expect([bad.status, bad.body]).toEqual([400, { error: 'form_invalid', problem: 'sensitive_field', field: 'orderno1', at: 'label' }]);

      // A name and a switch leave the revision; other words raise it.
      const at = panel(`/${form.id}`);
      expect((await world.send('put', at, { expected_revision: 1, name: 'Orders', enabled: false })).body.form).toMatchObject({ name: 'Orders', enabled: false, revision: 1 });
      expect((await world.send('put', at, { expected_revision: 1, document: doc([order, reach]) })).body.form.revision).toBe(2);
      expect((await world.send('put', at, { expected_revision: 2, document: doc([order, reach]) })).body.form.revision).toBe(2);
      const late = await world.send('put', at, { expected_revision: 1, document: doc([reach]) });
      expect([late.status, late.body.error, late.body.form.revision]).toEqual([409, 'form_conflict', 2]);
      // Two saves of one version at once: one of them is told.
      const both = await Promise.all(['A', 'B'].map((t) => world.send('put', at, { expected_revision: 2, document: doc([order], t) })));
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);

      const audit = await q(`SELECT action, new_value FROM public.audit_logs WHERE entity_type = 'widget_form' AND entity_id = $1 ORDER BY created_at`, [form.id]);
      expect(audit.map((a) => a.action)).toEqual(['widget_form.created', 'widget_form.updated', 'widget_form.updated', 'widget_form.updated', 'widget_form.updated']);
      expect(JSON.stringify(audit)).not.toContain('Order number');
      expect((await world.get(panel())).body).toMatchObject({ available: true, forms: [{ id: form.id, revision: 3 }] });
    });

    it('without the plan: forms are read, turned off and deleted, never written or turned on', async () => {
      const form = await newForm('chat', [order]);
      const change = (body: Row) => world.send('put', panel(`/${form.id}`), { expected_revision: 1, ...body });
      await withoutPlan(async () => {
        expect((await world.get(panel())).body.available).toBe(false);
        for (const refused of [
          await world.post(panel(), { placement: 'chat', name: 'X', document: doc([order]) }), await change({ name: 'X' }),
          await change({ enabled: false, name: 'X' }), await change({ enabled: false, document: doc([order, reach]) }),
        ]) {
          expect([refused.status, refused.body]).toEqual([403, { error: 'plan_upgrade_required', denied: ['advanced_forms'] }]);
        }
        const off = await change({ enabled: false });
        expect([off.status, off.body.form]).toMatchObject([200, { name: 'Order help', enabled: false, revision: 1 }]);
        expect((await change({ enabled: true })).body).toEqual({ error: 'plan_upgrade_required', denied: ['advanced_forms'] });
        // A plan that cannot be read is no reason to keep a form on.
        await q(`UPDATE public.widget_forms SET enabled = true WHERE id = $1`, [form.id]);
        await unreadableForms(async () => {
          expect((await change({ enabled: false })).status).toBe(200);
          expect((await change({ enabled: true })).body).toEqual({ error: 'entitlements_unavailable', retryable: true });
        });
        expect(await q(`SELECT name, enabled, revision FROM public.widget_forms WHERE id = $1`, [form.id])).toEqual([{ name: 'Order help', enabled: false, revision: 1 }]);
        expect((await world.send('delete', panel(`/${form.id}`), {})).body).toEqual({ ok: true });
      });
      expect((await world.send('delete', panel(`/${form.id}`), {})).status).toBe(404);
    });
  });

  describe('a form in a chat', () => {
    it('is an ordinary message, sent once, and only the server writes one', async () => {
      const form = await newForm('chat', [order, { ...reach, state: 'hidden' }], { document: { title: 'Your order', intro: 'So that we find it', fields: [order, { ...reach, state: 'hidden' }] } });
      const { conversation } = await visitorWithChat();
      const key = randomUUID();
      const send = (over: Row = {}) => world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, client_message_id: key, form_id: form.id, ...over });
      expect((await send()).status).toBe(200);
      expect((await send()).status).toBe(200);
      const rows = (await messages(conversation)).filter((m) => m.sender_type === 'agent');
      expect(rows).toHaveLength(1);
      expect(rows[0].body).toBe('Your order\nSo that we find it\nOrder number');
      expect(rows[0].metadata).toMatchObject({ kind: 'form_request', v: 1, form_id: form.id });

      expect((await send({ client_message_id: randomUUID(), form_id: randomUUID() })).body).toEqual({ error: 'form_not_found' });
      expect((await send({ client_message_id: randomUUID(), body: 'and a text' })).status).toBe(400);
      await send({ client_message_id: randomUUID(), form_id: undefined, body: 'hello', metadata: { kind: 'form_request', form_id: form.id, note: 1 } });
      expect((await messages(conversation)).at(-1)!.metadata).toMatchObject({ note: 1 });
      expect((await messages(conversation)).at(-1)!.metadata).not.toHaveProperty('kind');

      await q(`UPDATE public.conversations SET metadata = metadata || '{"channel":"telegram"}' WHERE id = $1`, [conversation]);
      expect((await send({ client_message_id: randomUUID() })).body).toEqual({ error: 'form_channel' });
    });

    it('is given and answered only where it was asked, by whose conversation it is', async () => {
      const who = await asked([order]);
      const other = await visitorWithChat();
      const path = `/forms/${who.form.id}`;
      expect((await who.visit.get(`${path}?conversation_id=${who.conversation}&locale=en`)).body).toMatchObject({ form: { id: who.form.id, title: 'Your order', fields: [{ id: 'orderno1', required: true }] }, submission: null });
      expect((await as(null).get(`${path}?conversation_id=${who.conversation}`)).body).toEqual({ error: 'visitor_unknown' });
      for (const [visit, conversation] of [[as(other.visitor), who.conversation], [as(other.visitor), other.conversation]] as const) {
        expect((await visit.get(`${path}?conversation_id=${conversation}`)).status).toBe(404);
        expect((await visit.post(`${path}/submissions`, answer({ ...who, conversation }, { orderno1: 'A-1' }))).body).toEqual({ error: 'form_not_found' });
      }
      expect(await submissions(other.visitor)).toEqual([]);
      await q(`UPDATE public.widget_forms SET enabled = false WHERE id = $1`, [who.form.id]);
      expect((await who.visit.get(`${path}?conversation_id=${who.conversation}`)).status).toBe(404);
    });

    it('keeps an answer once, says it in the chat, and pushes it once, however often it is sent', async () => {
      const who = await asked([order, reach, day, offers, terms]);
      const path = `/forms/${who.form.id}/submissions`;
      const body = answer(who, { orderno1: 'A-1024', reachby1: 'chat', delivery: '۲۰۲۶-۰۳-۲۱', offers01: false, terms001: true }, { locale: 'en' });
      const both = await Promise.all([who.visit.post(path, body), who.visit.post(path, body)]);
      const again = await who.visit.post(path, body);
      expect([...both, again].map((r) => r.status)).toEqual([200, 200, 200]);
      const [row] = await submissions(who.visitor);
      expect(await submissions(who.visitor)).toHaveLength(1);
      expect(row).toMatchObject({ contact_id: who.contactId, conversation_id: who.conversation, form_name: 'Order help', form_revision: 1, language: 'en', revision: 1 });
      const said = (await messages(who.conversation)).filter((m) => m.sender_type === 'contact');
      expect(said).toHaveLength(1);
      expect(said[0].metadata).toMatchObject({ kind: 'form_answers', v: 1, submission_id: row.id });
      expect(said[0].body).toBe('Your order\nOrder number: A-1024\nHow should we answer? In this chat\nDelivery day: March 21, 2026\nSend me offers: No\nI accept the terms: Yes');
      expect(told.push).toHaveLength(1);
      expect(again.body).toEqual({
        submission: { id: row.id, revision: 1, editable: true, answers: row.answers }, message_id: said[0].id,
      });
      expect(agreed(row)).toEqual([
        { field: 'offers01', type: 'agreement', label: 'Send me offers', value: false, purpose: 'marketing', language: 'en', url: 'https://shop.example/offers' },
        { field: 'terms001', type: 'agreement', label: 'I accept the terms', value: true, purpose: 'terms', language: 'en' },
      ]);
      expect((await who.visit.get(`/forms/${who.form.id}?conversation_id=${who.conversation}`)).body.submission).toMatchObject({ id: row.id, editable: true });
    });

    it('in Persian: Persian digits are read, the day is written Jalali and kept ISO', async () => {
      const region = (mode: string) => q(`UPDATE public.platform_settings SET region_mode = $1`, [mode]);
      if (!(await q(`SELECT 1 FROM public.platform_settings`)).length) await q(`INSERT INTO public.platform_settings DEFAULT VALUES`);
      const [{ region_mode: before }] = await q(`SELECT region_mode FROM public.platform_settings`);
      await region('iran');
      const { invalidatePlatformRegionCache } = await import('../../../server/services/platformRegion.js');
      invalidatePlatformRegionCache();
      await q(`UPDATE public.widget_settings SET locale = 'fa' WHERE workspace_id = $1`, [ws]);
      forget();
      const who = await asked([order, day, { id: 'amount01', type: 'phone', label: 'شماره‌ی تماس', state: 'required' }]);
      const res = await who.visit.post(`/forms/${who.form.id}/submissions`, answer(who, { orderno1: '۱۰۲۴', delivery: '2026-03-21', amount01: '۰۹۱۲۰۰۰۰۰۰۰' }, { locale: 'fa' }));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [row] = await submissions(who.visitor);
      expect(row.language).toBe('fa');
      expect((row.answers as Row[]).find((a) => a.field === 'delivery')!.value).toBe('2026-03-21');
      expect(String((row.answers as Row[]).find((a) => a.field === 'amount01')!.value)).toMatch(/^\+?[0-9]+$/);
      const body = (await messages(who.conversation)).find((m) => m.sender_type === 'contact')!.body as string;
      expect(body).toMatch(/۱ فروردین ۱۴۰۵/);
      await q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [ws]);
      await region(String(before));
      invalidatePlatformRegionCache();
    });

    it('a retry finishes what a failure left: the message is written, nothing twice', async () => {
      const who = await asked([order, terms]);
      const body = answer(who, { orderno1: 'B-7', terms001: true });
      await q(`INSERT INTO public.widget_form_submissions (workspace_id, form_id, placement, form_name, form_revision, client_submission_id, visitor_id, conversation_id, answers, language, request_hash)
               VALUES ($1, $2, 'chat', 'Order help', 1, $3, $4, $5, $6, 'en', $7)`,
      [ws, who.form.id, body.client_submission_id, who.visitor, who.conversation, JSON.stringify([
        { field: 'orderno1', type: 'short_text', label: 'Order number', value: 'B-7' }, { field: 'terms001', type: 'agreement', label: 'I accept the terms', value: true, purpose: 'terms' }]), submissionHash(String(who.form.id), body.answers)]);
      const res = await who.visit.post(`/forms/${who.form.id}/submissions`, body);
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [row] = await submissions(who.visitor);
      expect(row).toMatchObject({ contact_id: who.contactId, message_id: res.body.message_id });
      expect((await messages(who.conversation)).filter((m) => m.sender_type === 'contact')).toMatchObject([{ body: 'Your order\nOrder number: B-7\nI accept the terms: Yes' }]);
    });

    it('refuses with the field it is about, before anything is written', async () => {
      const who = await asked([order, reach, terms, photo]);
      const path = `/forms/${who.form.id}/submissions`;
      const stranger = await upload(randomUUID());
      const own = await upload(who.visitor);
      const good = { orderno1: 'A', terms001: true };
      const cases: Array<[Row, Row]> = [
        [{ terms001: true }, { error: 'field_required', field: 'orderno1', form: true }],
        [{ ...good, terms001: false }, { error: 'field_required', field: 'terms001', form: true }],
        [{ ...good, reachby1: 'email' }, { error: 'contact_missing', field: 'reachby1', form: true }],
        [{ ...good, photo001: stranger }, { error: 'file_missing', field: 'photo001', form: true }],
        [{ ...good, photo001: randomUUID() }, { error: 'file_missing', field: 'photo001', form: true }],
      ];
      for (const [answers, says] of cases) {
        const res = await who.visit.post(path, answer(who, answers));
        expect([res.status, res.body]).toEqual([400, says]);
      }
      const old = await who.visit.post(path, answer(who, good, { revision: 9 }));
      expect([old.status, old.body.error, old.body.form.revision]).toEqual([409, 'form_changed', 1]);
      expect(await submissions(who.visitor)).toEqual([]);

      // Their own file goes on the message, and on no second one.
      const sent = await who.visit.post(path, answer(who, { ...good, photo001: own }));
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      expect(await q(`SELECT status, message_id, conversation_id FROM public.conversation_attachments WHERE id = $1`, [own])).toEqual([{ status: 'attached', message_id: sent.body.message_id, conversation_id: who.conversation }]);
      expect((await who.visit.post(path, answer(who, { ...good, photo001: own }))).body.error).toBe('file_missing');
      const [listed] = (await world.get(panel(`/submissions?conversation_id=${who.conversation}`))).body.submissions;
      expect(listed).toMatchObject({ form_name: 'Order help', message_id: sent.body.message_id, attachment: { id: own, file_name: 'crack.png', status: 'attached' } });
      expect(listed).not.toHaveProperty('visitor_id');

      await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [who.conversation]);
      expect((await who.visit.post(path, answer(who, good))).body).toEqual({ error: 'conversation_closed' });
    });

    it('other answers under the id of kept ones are never "sent"; the corrected ones go under their own', async () => {
      const who = await asked([order]);
      const path = `/forms/${who.form.id}/submissions`;
      const first = answer(who, { orderno1: 'A-1' });
      const kept = await who.visit.post(path, first);
      const other = await who.visit.post(path, { ...first, answers: { orderno1: 'A-2' } });
      expect([other.status, other.body]).toEqual([409, { error: 'submission_changed' }]);
      expect((await who.visit.post(path, first)).body.message_id).toBe(kept.body.message_id);
      expect((await who.visit.post(path, answer(who, { orderno1: 'A-2' }))).status).toBe(200);
      expect((await submissions(who.visitor)).map((s) => (s.answers as Row[])[0].value)).toEqual(['A-1', 'A-2']);
      // Two different ones at the same moment: one is kept, the other is told.
      const raced = answer(who, { orderno1: 'B-1' });
      const both = await Promise.all([who.visit.post(path, raced), who.visit.post(path, { ...raced, answers: { orderno1: 'B-2' } })]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await submissions(who.visitor)).toHaveLength(3);
    });

    it('nothing is asked or taken while the chat is off, the widget is, or the plan has none', async () => {
      const who = await asked([order]);
      const path = `/forms/${who.form.id}`;
      const { submission } = (await who.visit.post(`${path}/submissions`, answer(who, { orderno1: 'A-1' }))).body;
      const shut = async () => {
        for (const res of [
          await who.visit.get(`${path}?conversation_id=${who.conversation}&locale=en`),
          await who.visit.post(`${path}/submissions`, answer(who, { orderno1: 'A-2' })),
          await who.visit.patch(`/forms/submissions/${submission.id}`, { client_edit_id: randomUUID(), expected_revision: 1, answers: { orderno1: 'A-3' }, locale: 'en' }),
          await who.visit.post('/message', { message: 'Hello', client_message_id: randomUUID(), conversation_id: who.conversation }),
        ]) expect([res.status, res.body.error]).toEqual([403, 'Chat not enabled']);
      };
      for (const column of ['chat_enabled', 'enabled']) {
        await q(`UPDATE public.widget_settings SET ${column} = false WHERE workspace_id = $1`, [ws]);
        forget();
        try { await shut(); } finally { await q(`UPDATE public.widget_settings SET ${column} = true WHERE workspace_id = $1`, [ws]); forget(); }
      }
      await withoutPlan(shut, { advanced_forms: true, chat: false });
      expect((await submissions(who.visitor)).map((s) => s.revision)).toEqual([1]);
      expect((await messages(who.conversation)).filter((m) => m.sender_type === 'contact')).toHaveLength(1);
    });

    it('a plan with every key but the forms: one that was asked is no more given, taken or changed, and the forms before a chat go on without their own fields', async () => {
      const [answered, waiting] = [await asked([order]), await asked([order])];
      const { submission } = (await answered.visit.post(`/forms/${answered.form.id}/submissions`, answer(answered, { orderno1: 'A-1' }))).body;
      const [pre, left] = [await newForm('prechat', [order]), await newForm('offline', [order])];
      const beside = (form: Row) => ({ ...answer({ conversation: '', form }, { orderno1: 'B-1' }), conversation_id: undefined, id: form.id });
      const [early, away] = [randomUUID(), randomUUID()];
      const path = `/forms/${waiting.form.id}`;
      const open = `${path}?conversation_id=${waiting.conversation}&locale=en`;
      expect((await waiting.visit.get(open)).status).toBe(200);
      await withoutPlan(async () => {
        for (const res of [await waiting.visit.get(open), await waiting.visit.post(`${path}/submissions`, answer(waiting, { orderno1: 'A-2' }))]) {
          expect([res.status, res.body]).toEqual([404, { error: 'form_not_found' }]);
        }
        const edit = await answered.visit.patch(`/forms/submissions/${submission.id}`, { client_edit_id: randomUUID(), expected_revision: 1, answers: { orderno1: 'A-3' }, locale: 'en' });
        expect([edit.status, edit.body]).toEqual([409, { error: 'edit_over' }]);
        const before = await as(early).post('/identity/prechat', { name: 'Sara', form: beside(pre) });
        const message = await as(away).post('/offline-messages', { message: 'My order did not come', email: 'sara@mail.example', name: 'Sara', locale: 'en', form: beside(left) });
        expect([before.status, message.status], JSON.stringify([before.body, message.body])).toEqual([200, 200]);
        expect((await messages(message.body.conversation_id)).map((m) => m.body)).toEqual(['My order did not come']);
      }, everyPlanKeyBut('advanced_forms'));
      expect((await submissions(answered.visitor)).map((s) => [s.revision, (s.answers as Row[])[0].value])).toEqual([[1, 'A-1']]);
      for (const visitor of [waiting.visitor, early, away]) expect(await submissions(visitor)).toEqual([]);
      // Room for the forms of the tests after this one: a workspace has at most twenty.
      for (const { form } of [answered, waiting]) expect((await world.send('delete', panel(`/${form.id}`), {})).status).toBe(200);
    });

    it('a form that asks something else now, at the same revision, is shown again instead of stored', async () => {
      const who = await asked([order, photo]);
      const path = `/forms/${who.form.id}/submissions`;
      const files = (on: boolean) => q(`UPDATE public.widget_settings SET attachments_enabled = $2 WHERE workspace_id = $1`, [ws, on]).then(() => forget());
      const seen = answer(who, { orderno1: 'A-1' }, { asked: ['orderno1', 'photo001'] });
      await files(false);
      const less = await who.visit.post(path, seen);
      expect([less.status, less.body.error, less.body.form.fields.map((f: Row) => f.id)]).toEqual([409, 'form_changed', ['orderno1']]);
      await files(true);
      const more = await who.visit.post(path, answer(who, { orderno1: 'A-1' }, { asked: ['orderno1'] }));
      expect([more.status, more.body.error, more.body.form.fields.map((f: Row) => f.id)]).toEqual([409, 'form_changed', ['orderno1', 'photo001']]);
      expect(await submissions(who.visitor)).toEqual([]);
      expect((await who.visit.post(path, seen)).status).toBe(200);
    });

    it('stores an agreement only under the sentence the visitor read: one published meanwhile is shown first', async () => {
      const who = await asked([order, terms]);
      const at = `/forms/${who.form.id}`;
      const says = async (text: string) => {
        await q(`INSERT INTO public.widget_edition_settings (edition, visitor_languages) SELECT e, '{"enabled":["en","tr"],"fallback":null}'::jsonb FROM unnest(ARRAY['iran', 'international']) e
          ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`);
        await q(`INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
          VALUES ($1, 'widget_form', $2, 'agreement', 'tr', $3, 'manual', $4, now())
          ON CONFLICT (workspace_id, kind, item_id, field, language) DO UPDATE SET published_text = excluded.published_text`, [ws, formFieldItemId(String(who.form.id), 'terms001'), text, createHash('sha256').update(terms.label).digest('hex')]);
        await world.forget();
        forget();
      };
      const read = async () => ((await who.visit.get(`${at}?conversation_id=${who.conversation}&locale=tr`)).body.form.fields as Row[]).find((f) => f.id === 'terms001')!.label;
      await says('Koşulları kabul ediyorum');
      expect(await read()).toBe('Koşulları kabul ediyorum');
      const ticked = answer(who, { orderno1: 'A-1', terms001: true }, { locale: 'tr', sentences: { terms001: 'Koşulları kabul ediyorum' } });
      await says('Koşulları ve bülteni kabul ediyorum');
      const late = await who.visit.post(`${at}/submissions`, ticked);
      expect([late.status, late.body.error, late.body.form.revision]).toEqual([409, 'form_changed', who.form.revision]);
      expect(late.body.form.fields.map((f: Row) => f.label)).toContain('Koşulları ve bülteni kabul ediyorum');
      // Nor is an agreement taken from a widget that does not say what it showed.
      expect((await who.visit.post(`${at}/submissions`, { ...ticked, sentences: undefined })).status).toBe(409);
      expect(await submissions(who.visitor)).toEqual([]);
      expect((await who.visit.post(`${at}/submissions`, { ...ticked, sentences: { terms001: 'Koşulları ve bülteni kabul ediyorum' } })).status).toBe(200);
      expect(agreed((await submissions(who.visitor))[0])).toMatchObject([{ label: 'Koşulları ve bülteni kabul ediyorum', value: true, language: 'tr' }]);
    });

    it('sending one says what is in the way: the plan, a plan that cannot be read, or a form that is gone', async () => {
      const form = await newForm('chat', [order]);
      const { conversation } = await visitorWithChat();
      const send = async (form_id: unknown) => { const r = await world.post('/api/conversations/send-message', { workspace_id: ws, conversation_id: conversation, form_id, client_message_id: randomUUID() }); return [r.status, r.body.error]; };
      await withoutPlan(async () => {
        expect(await send(form.id)).toEqual([403, 'plan_upgrade_required']);
        await unreadableForms(async () => { expect(await send(form.id)).toEqual([503, 'entitlements_unavailable']); });
      });
      expect(await send(randomUUID())).toEqual([404, 'form_not_found']);
      expect((await messages(conversation)).filter((m) => m.sender_type === 'agent')).toEqual([]);
      expect((await send(form.id))[0]).toBe(200);
    });

    it('while the plan cannot be read a form is neither given nor taken, and what was typed is not lost: try again', async () => {
      const who = await asked([order]);
      const at = `/forms/${who.form.id}`;
      const body = answer(who, { orderno1: 'A-1' });
      const pre = await newForm('prechat', [order]);
      const early = { name: 'Sara', form: { ...answer({ conversation: '', form: pre }, { orderno1: 'P-1' }), id: pre.id } };
      const visitor = randomUUID();
      const outage = [503, { error: 'entitlements_unavailable', retryable: true }];
      await withoutPlan(() => unreadableForms(async () => {
        for (const res of [await who.visit.get(`${at}?conversation_id=${who.conversation}`), await who.visit.post(`${at}/submissions`, body), await as(visitor).post('/identity/prechat', early)]) {
          expect([res.status, res.body]).toEqual(outage);
        }
        expect([...await submissions(who.visitor), ...await submissions(visitor)]).toEqual([]);
        expect(await q(`SELECT id FROM public.contacts WHERE metadata->>'visitor_id' = $1`, [visitor])).toEqual([]);
      }), { chat: true, widget_prechat_form: true });
      expect((await who.visit.post(`${at}/submissions`, body)).status).toBe(200);
      expect(await submissions(who.visitor)).toHaveLength(1);
    });

    it('saves an address as the claim it is, and a department only while nobody holds the chat', async () => {
      const [a, b] = [randomUUID(), randomUUID()];
      for (const [id, name] of [[a, 'Sales'], [b, 'Support']]) {
        await q(`INSERT INTO public.workspace_departments (id, workspace_id, name) VALUES ($1, $2, $3)`, [id, ws, name]);
        await q(`INSERT INTO public.workspace_department_members (workspace_id, department_id, user_id) VALUES ($1, $2, $3)`, [ws, id, world.owner]);
      }
      const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
      invalidateLocal(['all']);
      const { resolveWidgetVisibleDepartments, invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');
      const shown = await resolveWidgetVisibleDepartments(world.config, ws, 'chat');
      expect(shown.map((d) => d.name).sort()).toEqual(['Sales', 'Support']);
      const who = await asked([mail, { id: 'depart01', type: 'department', label: 'Team', state: 'required', saveTo: 'department' }]);
      const path = `/forms/${who.form.id}/submissions`;
      // The operator who sent the form holds the chat: here it is back in the queue.
      await q(`UPDATE public.conversations SET assigned_to = NULL WHERE id = $1`, [who.conversation]);
      expect((await who.visit.post(path, answer(who, { mailadd1: 'Sara@Mail.example', depart01: a }))).status).toBe(200);
      const [contact] = await q(`SELECT email, metadata FROM public.contacts WHERE id = $1`, [who.contactId]);
      expect(contact.email ?? (contact.metadata as Row).unverified_email).toBe('sara@mail.example');
      expect((await q(`SELECT metadata->>'department_id' AS d FROM public.conversations WHERE id = $1`, [who.conversation]))[0].d).toBe(a);
      await q(`UPDATE public.conversations SET assigned_to = $2 WHERE id = $1`, [who.conversation, world.owner]);
      expect((await who.visit.post(path, answer(who, { depart01: b }))).status).toBe(200);
      expect((await q(`SELECT metadata->>'department_id' AS d FROM public.conversations WHERE id = $1`, [who.conversation]))[0].d).toBe(a);
      // A team that was removed since the form was drawn: the visitor sees the ones there are, at a first answer and at a change.
      const teams = await asked([{ id: 'depart01', type: 'department', label: 'Team', state: 'required', editable: true }]);
      const sent = await teams.visit.post(`/forms/${teams.form.id}/submissions`, answer(teams, { depart01: b }));
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      const [c, d] = [randomUUID(), randomUUID()];
      await q(`INSERT INTO public.workspace_departments (id, workspace_id, name) VALUES ($1, $2, 'Repairs')`, [c, ws]);
      await q(`INSERT INTO public.workspace_department_members (workspace_id, department_id, user_id) VALUES ($1, $2, $3)`, [ws, c, world.owner]);
      await q(`DELETE FROM public.workspace_departments WHERE id = $1`, [a]);
      invalidateDepartmentCache(ws);
      forget();
      for (const gone of [
        await teams.visit.post(`/forms/${teams.form.id}/submissions`, answer(teams, { depart01: a }, { asked: ['depart01'] })),
        await teams.visit.patch(`/forms/submissions/${sent.body.submission.id}`, { client_edit_id: randomUUID(), expected_revision: 1, answers: { depart01: d }, locale: 'en' }),
      ]) {
        expect([gone.status, gone.body.error]).toEqual([409, 'form_changed']);
        expect(gone.body.form.fields[0].options.map((o: Row) => o.label).sort()).toEqual(['Repairs', 'Support']);
      }
      expect(await submissions(teams.visitor)).toHaveLength(1);
      await q(`DELETE FROM public.workspace_departments WHERE workspace_id = $1`, [ws]);
      invalidateLocal(['all']);
    });
  });

  describe('changed answers', () => {
    const change = (id: string, revision: number, answers: Row, over: Row = {}): [string, Row] =>
      [`/forms/submissions/${id}`, { client_edit_id: randomUUID(), expected_revision: revision, answers, locale: 'en', ...over }];

    it('are said in the chat, once, and only for the fields that allow it', async () => {
      const who = await asked([order, day, reach]);
      const first = (await who.visit.post(`/forms/${who.form.id}/submissions`, answer(who, { orderno1: 'A-1', reachby1: 'chat', delivery: '2026-03-21' }))).body;
      told.push.length = 0;
      const [path, body] = change(first.submission.id, 1, { orderno1: 'A-2', delivery: null, reachby1: 'phone' });
      const both = await Promise.all([who.visit.patch(path, body), who.visit.patch(path, body)]);
      expect(both.map((r) => r.status)).toEqual([200, 200]);
      expect((await who.visit.patch(path, body)).body.submission).toMatchObject({ revision: 2 });
      const [row] = await submissions(who.visitor);
      expect(row.revision).toBe(2);
      expect((row.answers as Row[]).map((a) => [a.field, a.value])).toEqual([['orderno1', 'A-2'], ['reachby1', 'chat']]);
      const said = (await messages(who.conversation)).filter((m) => m.sender_type === 'contact');
      expect(said.map((m) => m.body)).toEqual(['Your order\nOrder number: A-1\nDelivery day: March 21, 2026\nHow should we answer? In this chat', 'Changed answers\nOrder number: A-2\nDelivery day: —']);
      expect(said[1].metadata).toMatchObject({ kind: 'form_answers', submission_id: row.id, edited: true });
      expect(told.push).toHaveLength(1);

      // Another tab's older version, the same answers again, and another visitor.
      const stale = await who.visit.patch(...change(first.submission.id, 1, { orderno1: 'A-3' }));
      expect([stale.status, stale.body.error, stale.body.submission.revision]).toEqual([409, 'form_conflict', 2]);
      expect((await who.visit.patch(...change(first.submission.id, 2, { orderno1: 'A-2' }))).body.submission.revision).toBe(2);
      expect((await as((await visitorWithChat()).visitor).patch(...change(first.submission.id, 2, { orderno1: 'X' }))).status).toBe(404);
      expect((await who.visit.patch(...change(first.submission.id, 2, { orderno1: '' }))).body).toEqual({ error: 'field_required', field: 'orderno1', form: true });
      expect((await messages(who.conversation)).filter((m) => m.sender_type === 'contact')).toHaveLength(2);
    });

    it('another change under a used id is a conflict, never "saved"; the id never reaches the visitor', async () => {
      const who = await asked([order, day]);
      const { submission } = (await who.visit.post(`/forms/${who.form.id}/submissions`, answer(who, { orderno1: 'A-1', delivery: '2026-03-21' }))).body;
      const [path, body] = change(submission.id, 1, { orderno1: 'A-2' });
      expect((await who.visit.patch(path, body)).status).toBe(200);
      for (const other of [{ orderno1: 'A-3' }, { orderno1: 'A-2', delivery: null }]) {
        const res = await who.visit.patch(path, { ...body, answers: other });
        expect([res.status, res.body.error, res.body.submission.revision]).toEqual([409, 'form_conflict', 2]);
      }
      expect((await who.visit.patch(path, body)).body.submission.revision).toBe(2);
      const [, raced] = change(submission.id, 2, { orderno1: 'C-1' });
      const both = await Promise.all([who.visit.patch(path, raced), who.visit.patch(path, { ...raced, answers: { orderno1: 'C-2' } })]);
      expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
      const [row] = await submissions(who.visitor);
      expect(both.find((r) => r.status === 200)!.body.submission.answers).toEqual(row.answers);
      const seen = await who.visit.get(`/history?conversation_id=${who.conversation}&workspace_id=${ws}`);
      expect(JSON.stringify(seen.body)).toContain('Changed answers');
      expect(JSON.stringify(seen.body)).not.toContain('edit_hash');
    });

    it('end with the day, the chat and the form', async () => {
      const who = await asked([order]);
      const { submission } = (await who.visit.post(`/forms/${who.form.id}/submissions`, answer(who, { orderno1: 'A-1' }))).body;
      const over = async () => (await who.visit.patch(...change(submission.id, 1, { orderno1: 'A-2' }))).body;
      const reset = `UPDATE public.widget_form_submissions SET created_at = now() - $2::interval WHERE id = $1`;
      await q(reset, [submission.id, '25 hours']);
      expect(await over()).toEqual({ error: 'edit_over' });
      await q(reset, [submission.id, '1 hour']);
      await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [who.conversation]);
      expect(await over()).toEqual({ error: 'edit_over' });
      await q(`UPDATE public.conversations SET status = 'open' WHERE id = $1`, [who.conversation]);
      expect((await world.send('delete', panel(`/${who.form.id}`), {})).status).toBe(200);
      expect(await over()).toEqual({ error: 'edit_over' });
      // The answers stay readable once their form is gone.
      expect((await world.get(panel(`/submissions?conversation_id=${who.conversation}`))).body.submissions).toMatchObject([{ form_id: null, form_name: 'Order help', answers: [{ label: 'Order number', value: 'A-1' }] }]);
    });
  });

  describe('the pre-chat form', () => {
    const prechat = (form: Row, answers: Row, over: Row = {}) => ({ id: form.id, client_submission_id: randomUUID(), revision: form.revision, locale: 'en', answers, sentences: sentencesOf(form), ...over });

    it('keeps the extra answers with the contact, and the first message takes them into the chat', async () => {
      const form = await newForm('prechat', [order, mail, offers]);
      const visit = as(randomUUID());
      const body = { name: 'Sara', form: prechat(form, { orderno1: 'A-1', mailadd1: 'sara@mail.example', offers01: true }) };
      const first = await visit.post('/identity/prechat', body);
      const again = await visit.post('/identity/prechat', body);
      expect([first.status, again.status], JSON.stringify(first.body)).toEqual([200, 200]);
      const visitor = first.body.visitor_id;
      const [row] = await submissions(visitor);
      expect(await submissions(visitor)).toHaveLength(1);
      expect(row).toMatchObject({ placement: 'prechat', contact_id: first.body.contact_id, conversation_id: null, message_id: null });
      expect(agreed(row)).toEqual([{ field: 'offers01', type: 'agreement', label: 'Send me offers', value: true, purpose: 'marketing', language: 'en', url: 'https://shop.example/offers' }]);
      const [contact] = await q(`SELECT name, email, metadata FROM public.contacts WHERE id = $1`, [first.body.contact_id]);
      expect(contact.name).toBe('Sara');
      expect(contact.email ?? (contact.metadata as Row).unverified_email).toBe('sara@mail.example');

      const sent = await visit.post('/message', { message: 'Hello', client_message_id: randomUUID() });
      expect(sent.status, JSON.stringify(sent.body)).toBe(200);
      expect((await submissions(visitor))[0].conversation_id).toBe(sent.body.conversation_id);
      expect((await messages(sent.body.conversation_id)).filter((m) => m.sender_type === 'contact').map((m) => m.body)).toEqual(['Hello']);
      expect((await world.get(panel(`/submissions?contact_id=${first.body.contact_id}`))).body.submissions).toMatchObject([{ id: row.id, conversation_id: sent.body.conversation_id }]);
    });

    it('a chat takes the answers of its own visitor only: another\'s wait for the chat they start', async () => {
      const form = await newForm('prechat', [order]);
      const [one, two] = [randomUUID(), randomUUID()];
      for (const visitor of [one, two]) expect((await as(visitor).post('/identity/prechat', { name: 'Sara', form: prechat(form, { orderno1: 'A-1' }) })).status).toBe(200);
      const chats = async () => [...await submissions(one), ...await submissions(two)].map((s) => s.conversation_id);
      const start = async (visitor: string) => (await as(visitor).post('/message', { message: 'Hello', client_message_id: randomUUID() })).body.conversation_id;
      const second = await start(two);
      expect(await chats()).toEqual([null, second]);
      const first = await start(one);
      expect(await chats()).toEqual([first, second]);
      expect(new Set([first, second]).size).toBe(2);
    });

    it('is refused whole before a write, and goes on without a form that is off, gone or not sent', async () => {
      const form = await newForm('prechat', [order]);
      const visitor = randomUUID();
      const visit = as(visitor);
      expect((await visit.post('/identity/prechat', { name: 'Sara', form: prechat(form, {}) })).body).toEqual({ error: 'field_required', field: 'orderno1', form: true });
      expect((await visit.post('/identity/prechat', { name: 'Sara', form: prechat(form, { orderno1: 'A' }, { revision: 4 }) })).body).toMatchObject({ error: 'form_changed', form: { revision: 1 } });
      expect(await q(`SELECT id FROM public.contacts WHERE metadata->>'visitor_id' = $1`, [visitor])).toEqual([]);
      expect((await visit.post('/identity/prechat', { name: 'Sara' })).status).toBe(200);
      await q(`UPDATE public.widget_forms SET enabled = false WHERE id = $1`, [form.id]);
      expect((await visit.post('/identity/prechat', { name: 'Sara', form: prechat(form, {}) })).status).toBe(200);
      expect(await submissions(visitor)).toEqual([]);
    });

    it('something else typed under the id of a kept one is told, before a write', async () => {
      const form = await newForm('prechat', [order]);
      const visitor = randomUUID();
      const visit = as(visitor);
      const body = { name: 'Sara', form: prechat(form, { orderno1: 'A-1' }) };
      expect((await visit.post('/identity/prechat', body)).status).toBe(200);
      for (const other of [{ ...body, name: 'Sara B' }, { ...body, form: { ...body.form, answers: { orderno1: 'A-2' } } }]) {
        const res = await visit.post('/identity/prechat', other);
        expect([res.status, res.body]).toEqual([409, { error: 'submission_changed' }]);
      }
      expect((await visit.post('/identity/prechat', body)).status).toBe(200);
      expect((await submissions(visitor)).map((s) => (s.answers as Row[])[0].value)).toEqual(['A-1']);
      expect((await q(`SELECT name FROM public.contacts WHERE metadata->>'visitor_id' = $1`, [visitor]))).toEqual([{ name: 'Sara' }]);
    });

    it('its own fields alone are a form routing waits for, once', async () => {
      const { shouldDeferRoutingForPrechat } = await import('../../../server/services/chatRoutingPrechat.js');
      const waits = async (conversation: string) => { forget(); return shouldDeferRoutingForPrechat(world.config, ws, conversation); };
      const form = await newForm('prechat', [order]);
      await q(`UPDATE public.widget_prechat_settings SET ask_name = false, ask_email = false, ask_phone = false WHERE workspace_id = $1`, [ws]);
      try {
        const who = await visitorWithChat();
        expect(await waits(who.conversation)).toBe(true);
        await q(`UPDATE public.widget_forms SET enabled = false WHERE id = $1`, [form.id]);
        expect(await waits(who.conversation)).toBe(false);
        await q(`UPDATE public.widget_forms SET enabled = true WHERE id = $1`, [form.id]);
        expect((await as(who.visitor).post('/identity/prechat', { form: prechat(form, { orderno1: 'A' }) })).status).toBe(200);
        expect(await waits(who.conversation)).toBe(false);
      } finally {
        await q(`UPDATE public.widget_prechat_settings SET ask_name = true, ask_email = true WHERE workspace_id = $1`, [ws]);
      }
    });

    it('filled in at the hand-over, it belongs to the chat they are in', async () => {
      const [form, who] = [await newForm('prechat', [order]), await visitorWithChat({ name: 'Sara' })];
      expect((await as(who.visitor).post('/identity/prechat', { name: 'Sara', form: prechat(form, { orderno1: 'A' }) })).status).toBe(200);
      expect(await submissions(who.visitor)).toMatchObject([{ conversation_id: who.conversation, contact_id: who.contactId }]);
    });

    it('its privacy box is asked for as before, and marked on the contact', async () => {
      await q(`INSERT INTO public.widget_prechat_settings (workspace_id, privacy_notice_enabled, privacy_consent_required, privacy_policy_url) VALUES ($1, true, true, 'https://shop.example/privacy')
               ON CONFLICT (workspace_id) DO UPDATE SET privacy_notice_enabled = true, privacy_consent_required = true, privacy_policy_url = 'https://shop.example/privacy'`, [ws]);
      forget();
      const visitor = randomUUID();
      expect((await as(visitor).post('/identity/prechat', { name: 'Sara' })).body.error).toBe('privacy_consent_required');
      const agreedTo = await as(visitor).post('/identity/prechat', { name: 'Sara', privacy_consent: true });
      expect(agreedTo.status).toBe(200);
      await vi.waitFor(async () => {
        const [contact] = await q(`SELECT metadata FROM public.contacts WHERE id = $1`, [agreedTo.body.contact_id]);
        expect(JSON.stringify(contact?.metadata ?? {})).toContain('https://shop.example/privacy');
      });
      await q(`UPDATE public.widget_prechat_settings SET privacy_notice_enabled = false, privacy_consent_required = false WHERE workspace_id = $1`, [ws]);
    });
  });

  describe('the leave-a-message form', () => {
    const left = (form: Row, answers: Row, over: Row = {}) => ({
      message: 'My order did not come', email: 'sara@mail.example', name: 'Sara', locale: 'en',
      form: { id: form.id, client_submission_id: randomUUID(), revision: form.revision, locale: 'en', answers, sentences: sentencesOf(form) }, ...over,
    });

    it('leaves one conversation with the answers and the file, however often it is sent', async () => {
      const form = await newForm('offline', [order, photo, offers]);
      const visitor = randomUUID();
      const file = await upload(visitor);
      const body = left(form, { orderno1: 'A-1', photo001: file });
      const visit = as(visitor);
      const both = await Promise.all([visit.post('/offline-messages', body), visit.post('/offline-messages', body)]);
      const again = await visit.post('/offline-messages', body);
      expect([...both, again].map((r) => r.status), JSON.stringify(both.map((r) => r.body))).toEqual([200, 200, 200]);
      expect(new Set([...both, again].map((r) => r.body.conversation_id)).size).toBe(1);
      const conversation = again.body.conversation_id;
      expect(await world.count(`SELECT count(*) AS n FROM public.conversations WHERE metadata->>'visitor_id' = $1`, [visitor])).toBe(1);
      const said = (await messages(conversation)).filter((m) => m.sender_type === 'contact');
      const text = 'My order did not come\n\nOrder number: A-1\nPhoto: File attached\nSend me offers: No';
      expect(said.map((m) => m.body)).toEqual([text]);
      const [row] = await submissions(visitor);
      expect(row).toMatchObject({ placement: 'offline', conversation_id: conversation, message_id: said[0].id });
      expect(row.contact_id).not.toBeNull();
      expect(await q(`SELECT status, message_id FROM public.conversation_attachments WHERE id = $1`, [file])).toEqual([{ status: 'attached', message_id: said[0].id }]);
      expect(told.push.map((p) => p.text)).toEqual([text]);
      expect(told.mail.map((m) => m.message)).toEqual([text]);
      expect(agreed(row)).toMatchObject([{ field: 'offers01', label: 'Send me offers', value: false, language: 'en' }]);
    });

    it('other words under the id of a kept one are told, and leave no second conversation', async () => {
      const form = await newForm('offline', [order]);
      const visitor = randomUUID();
      const visit = as(visitor);
      const body = left(form, { orderno1: 'A-1' });
      const kept = await visit.post('/offline-messages', body);
      for (const other of [{ ...body, message: 'Another text' }, { ...body, form: { ...body.form, answers: { orderno1: 'A-2' } } }]) {
        const res = await visit.post('/offline-messages', other);
        expect([res.status, res.body]).toEqual([409, { error: 'submission_changed' }]);
      }
      expect((await visit.post('/offline-messages', body)).body.conversation_id).toBe(kept.body.conversation_id);
      // Nor is it changed later, whatever its form says: it stays in no thread to change it in.
      expect((form.document as { fields: Row[] }).fields[0]).not.toHaveProperty('editable');
      await q(`UPDATE public.widget_forms SET document = jsonb_set(document, '{fields,0,editable}', 'true') WHERE id = $1`, [form.id]);
      const [row] = await submissions(visitor);
      const edit = await visit.patch(`/forms/submissions/${row.id}`, { client_edit_id: randomUUID(), expected_revision: 1, answers: { orderno1: 'A-9' }, locale: 'en' });
      expect([edit.status, edit.body]).toEqual([409, { error: 'edit_over' }]);
      expect(await world.count(`SELECT count(*) AS n FROM public.conversations WHERE metadata->>'visitor_id' = $1`, [visitor])).toBe(1);
    });

    it('without a known visitor (cookies blocked, a first request) the answers are kept with a new one', async () => {
      const form = await newForm('offline', [order, offers]);
      const res = await as(null).post('/offline-messages', left(form, { orderno1: 'A-1', offers01: true }));
      expect(res.status, JSON.stringify(res.body)).toBe(200);
      const [row] = await q(`SELECT * FROM public.widget_form_submissions WHERE conversation_id = $1`, [res.body.conversation_id]);
      expect(row).toMatchObject({ placement: 'offline', answers: [{ value: 'A-1' }, { value: true }] });
      expect(String(res.headers['set-cookie'])).toContain('dvsid=');
    });

    it('is refused before a write, and is as before without the extra fields', async () => {
      const form = await newForm('offline', [order]);
      const visitor = randomUUID();
      expect((await as(visitor).post('/offline-messages', left(form, {}))).body).toEqual({ error: 'field_required', field: 'orderno1', form: true });
      expect(await world.count(`SELECT count(*) AS n FROM public.conversations WHERE metadata->>'visitor_id' = $1`, [visitor])).toBe(0);
      const plain = await as(visitor).post('/offline-messages', left(form, {}, { form: undefined }));
      expect((await messages(plain.body.conversation_id)).map((m) => m.body)).toEqual(['My order did not come']);
      expect(await submissions(visitor)).toEqual([]);
    });
  });

  it('a contact who proves who they are takes their answers along', async () => {
    const who = await asked([order, terms]);
    await who.visit.post(`/forms/${who.form.id}/submissions`, answer(who, { orderno1: 'A', terms001: true }));
    const known = randomUUID();
    await q(`INSERT INTO public.contacts (id, workspace_id, name, email) VALUES ($1, $2, 'Sara', 'proven@mail.example')`, [known, ws]);
    const { attachVisitorToContact } = await import('../../../server/services/widget/identityMerge.js');
    const { getServiceClient } = await import('../../../server/supabase.js');
    await attachVisitorToContact(getServiceClient(world.config), { workspaceId: ws, visitorId: who.visitor, contactId: known });
    expect((await submissions(who.visitor)).map((s) => s.contact_id)).toEqual([known]);
  });

  it('an export has the answers, an erasure deletes them, another person\'s stay', async () => {
    const [who, other] = [await asked([order, terms]), await asked([order, terms])];
    for (const p of [who, other]) await p.visit.post(`/forms/${p.form.id}/submissions`, answer(p, { orderno1: 'secret-A', terms001: true }));
    const { buildExportZip } = await import('../../../server/services/privacy/exporter.js');
    const { runAnonymize } = await import('../../../server/services/privacy/anonymizer.js');
    const job = {
      id: randomUUID(), workspace_id: ws, subject_type: 'contact', subject_id: who.contactId, actor_user_id: world.owner, scope: {},
      resolved_identity: { contact_ids: [who.contactId], visitor_ids: [who.visitor], emails: [] },
    } as never;
    const archive = await buildExportZip(world.config, job);
    expect(archive.manifestSummary).toMatchObject({ form_submissions: 1 });
    expect(await runAnonymize(world.config, job)).toMatchObject({ form_submissions_deleted: 1 });
    expect(await submissions(who.visitor)).toEqual([]);
    expect(JSON.stringify(await messages(who.conversation))).not.toContain('secret-A');
    expect(await submissions(other.visitor)).toHaveLength(1);
    expect(await runAnonymize(world.config, job)).toMatchObject({ form_submissions_deleted: 0 });
  });

  // The last one: it takes the tables away.
  it('before migration 450 the widget is as it was, and the panel says what it waits for', async () => {
    await q(`DROP TABLE public.widget_form_submissions, public.widget_forms CASCADE`);
    forget();
    expect((await world.get(panel())).body).toEqual({ available: true, forms: [] });
    expect((await world.post(panel(), { placement: 'chat', name: 'X', document: doc([order]) })).body).toEqual({ error: 'forms_migration_required' });
    const visitor = randomUUID();
    const form = { id: randomUUID(), client_submission_id: randomUUID(), revision: 1, locale: 'en', answers: {} };
    expect((await as(visitor).post('/identity/prechat', { name: 'Sara', form })).status).toBe(200);
    expect((await as(visitor).post('/offline-messages', { message: 'Hi', form })).status).toBe(200);
    const chat = await as(visitor).post('/message', { message: 'Hello', client_message_id: randomUUID() });
    expect(chat.status).toBe(200);
    expect((await as(visitor).get(`/forms/${form.id}?conversation_id=${chat.body.conversation_id}`)).status).toBe(404);
    expect((await world.get(panel(`/submissions?conversation_id=${chat.body.conversation_id}`))).body).toEqual({ submissions: [] });
  });
});

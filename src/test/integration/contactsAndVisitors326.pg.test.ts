// @vitest-environment node
/**
 * Contacts the team writes and the visitors it watches, against a database
 * built by the whole chain (326 and 327 included), through the real data
 * layer (postgres-only) and the real routes:
 *
 *   - contacts: one spelling for an e-mail and a phone, 409 `contact_exists`
 *     for one another contact has, and an import that leaves out the people
 *     who are already there, with the plan's limit checked on the rest;
 *   - visitor presence: one row per session (326), whoever starts it first,
 *     and a status read from realtime first on the visitor's card and in the
 *     Inbox, as in the Visitors list;
 *   - the place of every contact and conversation of a page, however many
 *     visits the others on it have;
 *   - Super Admin → Map & Geo: the raw IP's retention period (327), and the
 *     two switches that stop geo lookups.
 *
 * Only authentication, the origin check and the realtime read are stubbed.
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const who = vi.hoisted(() => ({ userId: '', role: 'owner' }));
/** What Centrifugo answers: null is realtime off (the stored row decides). */
const live = vi.hoisted(() => ({ online: null as Set<string> | null }));

vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: who.userId, isAdmin: false, role: who.role }),
  requirePlatformAdmin: async () => who.userId,
}));
vi.mock('../../../server/services/widget/public.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/widget/public.js')>()),
  isWorkspaceOriginAllowed: async () => true,
}));
vi.mock('../../../server/services/visitors/presenceSource.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/visitors/presenceSource.js')>()),
  resolveVisitorPresenceForSessions: async () => (live.online
    ? { mode: 'realtime', online: live.online, authoritative: true, handoffMs: 45_000 }
    : { mode: 'database', online: new Set(), authoritative: false, handoffMs: 45_000 }),
}));

type Row = Record<string, unknown>;

suite('contacts the team writes, visitors it watches (326, 327)', () => {
  let chain: FullChainDatabase;
  let config: never;
  let app: express.Express;
  let sb: never;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const owner = randomUUID();
  let plan = '';

  async function workspace(): Promise<string> {
    const ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled, visitor_tracking_enabled) VALUES ($1, true, true)
             ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, visitor_tracking_enabled = true`, [ws]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, billing_interval, provider_name, current_period_start, current_period_end)
             VALUES ($1, $2, 'active', 'monthly', 'account', now() - interval '10 days', now() + interval '20 days')
             ON CONFLICT (workspace_id) DO UPDATE SET plan_id = EXCLUDED.plan_id, status = 'active'`, [ws, plan]);
    return ws;
  }
  async function session(ws: string, fields: Row = {}): Promise<string> {
    const id = randomUUID();
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, last_seen_at, ip_raw, ip_hash)
             VALUES ($1, $2, $3, coalesce($4::timestamptz, now()), $5, $6)`,
      [id, ws, randomUUID(), fields.last_seen_at ?? null, fields.ip_raw ?? null, fields.ip_hash ?? null]);
    return id;
  }
  const presenceOf = (sessionId: string) =>
    q(`SELECT status::text, current_page FROM public.visitor_presence WHERE visitor_session_id = $1`, [sessionId]);
  const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
  async function geoSettings(geo: Row): Promise<void> {
    await q(`UPDATE public.app_runtime_config SET value = jsonb_set(value, '{geo}', (value -> 'geo') || $1::jsonb) WHERE key = 'map_geo_settings'`, [JSON.stringify(geo)]);
    (await import('../../../server/services/geo/settings.js')).invalidateMapGeoSettingsCache();
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `contacts_visitors_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await q(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    plan = String((await one(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active, is_free, is_hidden, sort_order)
       VALUES ('Small', 'small-326', $1, $2, $3, true, false, false, 10) RETURNING id`,
      [
        JSON.stringify({ USD: { monthly: 900, yearly: 9000 } }),
        JSON.stringify({ max_contacts: 4, max_visitors: -1 }),
        JSON.stringify({ contacts: true, contact_create: true, contact_edit: true, contact_tags: true, contact_notes: true, contact_import: true, chat_widget: true, visitor_tracking: true }),
      ])).id);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner-326@test.local', 'Owner')`, [owner]);
    who.userId = owner;

    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    sb = (await import('../../../server/supabase.js')).getServiceClient(config) as never;
    const { contactsRouter } = await import('../../../server/routes/contacts.js');
    const { conversationsRouter } = await import('../../../server/routes/conversations.js');
    const { visitorRouter, visitorsAdminRouter } = await import('../../../server/routes/visitors.js');
    const { mapGeoRouter } = await import('../../../server/routes/mapGeo.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use('/api/contacts', contactsRouter);
    app.use('/api/conversations', conversationsRouter);
    app.use('/api/visitors', visitorRouter);
    app.use('/api/visitor-intel', visitorsAdminRouter);
    app.use('/api/admin/map-geo', mapGeoRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => { live.online = null; who.role = 'owner'; });

  describe('a contact’s e-mail and phone', () => {
    it('are stored in one spelling, and a blank one is none', async () => {
      const ws = await workspace();
      const typed = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'Sara', email: ' Sara@Shop.com ', phone: '۰۹۱۲ ۱۲۳ ۴۵۶۷' });
      expect(typed.status).toBe(200);
      expect(typed.body.contact).toMatchObject({ email: 'sara@shop.com', phone: '09121234567' });
      const blank = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'No address', email: '', phone: '' });
      expect(blank.status).toBe(200);
      expect(blank.body.contact).toMatchObject({ email: null, phone: null });
      const edited = await request(app).patch(`/api/contacts/${blank.body.contact.id}`).send({ email: 'Omid@Shop.com', phone: '+98 935 123 4567' });
      expect(edited.status).toBe(200);
      expect(edited.body.contact).toMatchObject({ email: 'omid@shop.com', phone: '+989351234567' });
    });

    it('that another contact has are answered 409, on create and on edit', async () => {
      const ws = await workspace();
      const first = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'Sara', email: 'sara@shop.com', phone: '09121234567' });
      expect(first.status).toBe(200);
      const again = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'Sara 2', email: 'SARA@shop.com' });
      expect([again.status, again.body]).toEqual([409, { error: 'contact_exists', field: 'email' }]);
      const other = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'Omid' });
      const edit = await request(app).patch(`/api/contacts/${other.body.contact.id}`).send({ phone: '0912 123 4567' });
      expect([edit.status, edit.body]).toEqual([409, { error: 'contact_exists', field: 'phone' }]);
      // The same customer in another workspace is another contact.
      const elsewhere = await request(app).post('/api/contacts').send({ workspace_id: await workspace(), name: 'Sara', email: 'sara@shop.com' });
      expect(elsewhere.status).toBe(200);
    });

    it('a phone is one number in either spelling, also beside a contact stored before', async () => {
      const { invalidatePlatformRegionCache } = await import('../../../server/services/platformRegion.js');
      const region = async (mode: string) => {
        await q(`UPDATE public.platform_settings SET region_mode = $1`, [mode]);
        invalidatePlatformRegionCache();
      };
      const TAKEN = [409, { error: 'contact_exists', field: 'phone' }];
      const phones = async (ws: string) => (await q(`SELECT phone FROM public.contacts WHERE workspace_id = $1 AND phone IS NOT NULL ORDER BY phone COLLATE "C"`, [ws])).map((r) => r.phone);
      await region('iran');
      try {
        const ws = await workspace(); // max_contacts 4
        const [old] = await q(`INSERT INTO public.contacts (workspace_id, name, phone) VALUES ($1, 'Before', '0912 345 6789') RETURNING id`, [ws]);
        const add = async (phone: string) => request(app).post('/api/contacts').send({ workspace_id: ws, name: 'New', phone });
        const edit = async (id: unknown, body: Row) => request(app).patch(`/api/contacts/${id}`).send(body);
        const refused = await add('+98 912 345 6789');
        expect([refused.status, refused.body]).toEqual(TAKEN);
        const made = await add('0935 123 4567');
        expect(made.body.contact.phone).toBe('+989351234567');
        const twice = await add('۹۸۹۳۵۱۲۳۴۵۶۷');
        expect([twice.status, twice.body]).toEqual(TAKEN);
        const onEdit = await edit(made.body.contact.id, { phone: '+989123456789' });
        expect([onEdit.status, onEdit.body]).toEqual(TAKEN);
        const imported = await request(app).post('/api/contacts/bulk').send({
          workspace_id: ws, contacts: [{ phone: '00989123456789' }, { phone: '09351234567' }, { phone: '021 8888 7777' }, { phone: '+982188887777' }],
        });
        expect(imported.body).toEqual({ ok: true, inserted: 1, skipped_duplicates: 3 });
        // A save that leaves the number alone leaves its spelling alone; the contact's own number is not taken.
        expect((await edit(old.id, { name: 'Still', phone: '0912 345 6789' })).status).toBe(200);
        expect(await phones(ws)).toEqual(['+982188887777', '+989351234567', '0912 345 6789']);
        expect((await edit(old.id, { phone: '09123456789' })).body.contact.phone).toBe('+989123456789');
      } finally {
        await region('multi');
      }
      const ws = await workspace();
      await q(`INSERT INTO public.contacts (workspace_id, name, phone) VALUES ($1, 'Before', '00491701234567')`, [ws]);
      const abroad = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'New', phone: '+49 170 1234567' });
      expect([abroad.status, abroad.body]).toEqual(TAKEN);
    });

    it('a phone too short or too long is refused; a contact that has one is saved while it is not touched', async () => {
      const ws = await workspace();
      for (const phone of ['12', '0912 1', '1'.repeat(21), 'call me']) {
        const res = await request(app).post('/api/contacts').send({ workspace_id: ws, name: 'New', phone });
        expect([phone, res.status, Object.keys(res.body.details ?? {})]).toEqual([phone, 400, ['phone']]);
      }
      expect((await request(app).post('/api/contacts/bulk').send({ workspace_id: ws, contacts: [{ phone: '12' }] })).status).toBe(400);
      const [old] = await q(`INSERT INTO public.contacts (workspace_id, name, phone) VALUES ($1, 'Before', '12') RETURNING id`, [ws]);
      const edit = (body: Row) => request(app).patch(`/api/contacts/${old.id}`).send(body);
      expect((await edit({ name: 'Renamed', phone: '12' })).body.contact).toMatchObject({ name: 'Renamed', phone: '12' });
      const shorter = await edit({ phone: '13' });
      expect([shorter.status, shorter.body.details]).toEqual([400, { phone: ['Invalid phone'] }]);
      expect((await edit({ phone: '' })).body.contact.phone).toBeNull();
    });
  });

  describe('a contact’s metadata', () => {
    const FULL = { visitor_id: 'v-1', source: 'widget', first_ip: '203.0.113.77', city: 'Tehran', company: 'Old Ltd' };
    const contact = async (ws: string, metadata: Row = FULL) => String((await one(
      `INSERT INTO public.contacts (workspace_id, name, metadata) VALUES ($1, 'Sara', $2) RETURNING id`, [ws, JSON.stringify(metadata)])).id);
    const stored = async (id: string) => (await one(`SELECT metadata FROM public.contacts WHERE id = $1`, [id])).metadata as Row;

    it('never carries the visitor’s address: the IP has its own route and rule', async () => {
      const ws = await workspace();
      const id = await contact(ws);
      const answers = [
        (await request(app).get('/api/contacts').query({ workspace_id: ws })).body.contacts[0],
        (await request(app).get(`/api/contacts/${id}`)).body.contact,
        (await request(app).patch(`/api/contacts/${id}`).send({ name: 'Sara B' })).body.contact,
      ];
      const conversation = randomUUID();
      await q(`INSERT INTO public.conversations (id, workspace_id, contact_id, status) VALUES ($1, $2, $3, 'open')`, [conversation, ws, id]);
      const inbox = await request(app).get('/api/conversations').query({ workspace_id: ws, queue: 'main', status: 'all', scope: 'all' });
      answers.push(inbox.body.conversations.find((c: Row) => c.id === conversation).contacts);
      const visit = await session(ws);
      await q(`UPDATE public.visitor_sessions SET contact_id = $2 WHERE id = $1`, [visit, id]);
      answers.push((await request(app).get(`/api/visitor-intel/${visit}`).query({ workspace_id: ws })).body.contact);
      const { first_ip: address, ...rest } = FULL;
      for (const answer of answers) {
        expect(answer).toMatchObject({ id, metadata: rest });
        expect(JSON.stringify(answer)).not.toContain(address);
      }
    });

    it('does not get the visitor’s address from the pre-chat form', async () => {
      const ws = await workspace();
      await q(`UPDATE public.widget_settings SET store_raw_ip = true WHERE workspace_id = $1`, [ws]);
      const visitorId = randomUUID();
      const { mergeVisitorIdentity } = await import('../../../server/services/widget/identityMerge.js');
      const merged = await mergeVisitorIdentity(config, sb, {
        workspaceId: ws, visitorId, identity: { name: 'Omid' }, method: 'prechat', ipAddress: '203.0.113.77',
      } as never);
      expect(await stored(merged.contactId)).toMatchObject({ visitor_id: visitorId, first_method: 'prechat' });
      expect(await stored(merged.contactId)).not.toHaveProperty('first_ip');
    });

    it('keeps what the widget and a store wrote while the team edits the company', async () => {
      const ws = await workspace();
      const id = await contact(ws);
      // The page was open; the visitor typed an email and signed in to the store.
      const meanwhile = { ...FULL, city: 'Shiraz', unverified_email: 'sara@shop.com', whmcs_user_id: '7' };
      await q(`UPDATE public.contacts SET metadata = $2 WHERE id = $1`, [id, JSON.stringify(meanwhile)]);
      const save = (metadata: Row) => request(app).patch(`/api/contacts/${id}`).send({ name: 'Sara', metadata });

      // The page sends the whole metadata it read before that.
      expect((await save({ ...FULL, company: ' New Ltd ', visitor_id: 'someone-else' })).status).toBe(200);
      expect(await stored(id)).toEqual({ ...meanwhile, company: 'New Ltd' });
      expect((await save({ company: 'Newer Ltd' })).status).toBe(200);
      expect(await stored(id)).toEqual({ ...meanwhile, company: 'Newer Ltd' });
      // No company in it: the field was emptied.
      const { company: _was, ...emptied } = FULL;
      expect((await save(emptied)).status).toBe(200);
      const { company: _company, ...without } = meanwhile;
      expect(await stored(id)).toEqual(without);
      // A save that names no metadata leaves it alone.
      expect((await request(app).patch(`/api/contacts/${id}`).send({ name: 'Sara C' })).body.contact.metadata).not.toHaveProperty('company');
      expect(await stored(id)).toEqual(without);
    });
  });

  describe('an import', () => {
    const upload = (ws: string, contacts: Row[]) => request(app).post('/api/contacts/bulk').send({ workspace_id: ws, contacts });

    it('adds the new people and leaves out the ones who are contacts already', async () => {
      const ws = await workspace();
      await q(`INSERT INTO public.contacts (workspace_id, name, email, phone) VALUES ($1, 'Kept', 'Sara@Shop.com', '0912 345 6789')`, [ws]);
      const res = await upload(ws, [
        { name: 'Sara', email: 'sara@shop.com' },
        { name: 'By phone', phone: '0912-345-6789' },
        { name: 'Ali', email: 'Ali@shop.com' },
        { name: 'Ali again', email: 'ali@shop.com' },
        { name: 'No address' },
      ]);
      expect([res.status, res.body]).toEqual([200, { ok: true, inserted: 2, skipped_duplicates: 3 }]);
      expect((await q(`SELECT name FROM public.contacts WHERE workspace_id = $1 ORDER BY name`, [ws])).map((r) => r.name))
        .toEqual(['Ali', 'Kept', 'No address']);
      // The same file once more adds only the row nobody can recognise.
      expect((await upload(ws, [{ name: 'Ali', email: 'ali@shop.com' }])).body).toEqual({ ok: true, inserted: 0, skipped_duplicates: 1 });
    });

    it('is held to the plan’s limit by the contacts it would add', async () => {
      const ws = await workspace(); // max_contacts 4
      expect((await upload(ws, [{ email: 'a@shop.com' }, { email: 'b@shop.com' }, { email: 'c@shop.com' }])).body.inserted).toBe(3);
      const fits = await upload(ws, [{ email: 'a@shop.com' }, { email: 'b@shop.com' }, { email: 'd@shop.com' }]);
      expect([fits.status, fits.body.inserted]).toEqual([200, 1]);
      const over = await upload(ws, [{ email: 'a@shop.com' }, { email: 'e@shop.com' }]);
      expect([over.status, over.body.error]).toEqual([403, 'limit_exceeded']);
      expect((await one(`SELECT count(*)::int AS n FROM public.contacts WHERE workspace_id = $1`, [ws])).n).toBe(4);
    });
  });

  it('an install that runs without plan limits has none here either', async () => {
    const ws = await workspace();
    const visit = await session(ws, { ip_raw: '203.0.113.7', ip_hash: 'h1' });
    const rows = Array.from({ length: 6 }, (_, i) => ({ name: `P${i}`, email: `p${i}@shop.com` }));
    const add = () => request(app).post('/api/contacts/bulk').send({ workspace_id: ws, contacts: rows });
    const ip = async () => (await request(app).get('/api/visitor-intel/network').query({ workspace_id: ws, session_id: visit })).body.profile.ip as Row;

    expect((await add()).body).toMatchObject({ error: 'limit_exceeded', limit: 4 });
    expect(await ip()).toMatchObject({ raw: null, locked: true });
    const install = config as unknown as { selfHostBillingUnlimited: boolean };
    install.selfHostBillingUnlimited = true;
    try {
      expect((await add()).body).toMatchObject({ ok: true, inserted: 6 });
      expect((await one(`SELECT count(*)::int AS n FROM public.contacts WHERE workspace_id = $1`, [ws])).n).toBe(6);
      expect(await ip()).toMatchObject({ raw: '203.0.113.7', locked: false });
      who.role = 'agent';
      expect(await ip()).toMatchObject({ raw: null, display: '203.0.xxx.xxx', locked: false });
    } finally {
      install.selfHostBillingUnlimited = false;
    }
  });

  describe('visitor presence', () => {
    it('is one row per session, whoever starts it first', async () => {
      const ws = await workspace();
      const { upsertVisitorPresence } = await import('../../../server/services/widget/crossWidgetIdentity.js');
      const id = await session(ws);
      await Promise.all([
        upsertVisitorPresence(sb, ws, id, 'https://shop.example/a', { newSession: true }),
        upsertVisitorPresence(sb, ws, id, 'https://shop.example/a'),
        upsertVisitorPresence(sb, ws, id, 'https://shop.example/a'),
        upsertVisitorPresence(sb, ws, id, null, { keepExistingPage: true }),
      ]);
      expect(await presenceOf(id)).toEqual([{ status: 'online', current_page: 'https://shop.example/a' }]);
      // The one that comes second on a new session updates the row that is there.
      await q(`UPDATE public.visitor_presence SET status = 'offline' WHERE visitor_session_id = $1`, [id]);
      await upsertVisitorPresence(sb, ws, id, 'https://shop.example/b', { newSession: true });
      expect(await presenceOf(id)).toEqual([{ status: 'online', current_page: 'https://shop.example/b' }]);
    });

    it('is kept by the public tracking call too', async () => {
      const ws = await workspace();
      const visitor = randomUUID();
      const track = (page?: string) => request(app).post('/api/visitors/track').send({ workspace_id: ws, visitor_id: visitor, ...(page ? { current_page: page } : {}) });
      const first = await track('https://shop.example/a');
      expect(first.status).toBe(200);
      await track('https://shop.example/b');
      await track();
      expect(await presenceOf(first.body.session_id)).toEqual([{ status: 'online', current_page: 'https://shop.example/b' }]);
    });

    it('326 keeps the newest row of a session, and a second run changes nothing', async () => {
      const ws = await workspace();
      const [a, b] = [await session(ws), await session(ws)];
      await q(`DROP INDEX public.visitor_presence_session_unique`);
      await q(`CREATE INDEX idx_visitor_presence_session ON public.visitor_presence (visitor_session_id)`);
      await q(`INSERT INTO public.visitor_presence (workspace_id, visitor_session_id, status, updated_at) VALUES
        ($1, $2, 'offline', now() - interval '1 day'), ($1, $2, 'online', now()), ($1, $2, 'idle', NULL), ($1, $3, 'idle', now())`, [ws, a, b]);
      const sql = readFileSync(resolve(process.cwd(), 'database/migrations/326_visitor_presence_one_row_per_session.sql'), 'utf8');
      for (let run = 0; run < 2; run++) {
        await applyMigrationSql(chain.db, sql);
        expect((await presenceOf(a)).map((r) => r.status)).toEqual(['online']);
        expect((await presenceOf(b)).map((r) => r.status)).toEqual(['idle']);
      }
      await expect(q(`INSERT INTO public.visitor_presence (workspace_id, visitor_session_id) VALUES ($1, $2)`, [ws, a])).rejects.toThrow(/visitor_presence_session_unique/);
      expect(await q(`SELECT 1 FROM pg_class WHERE relname = 'idx_visitor_presence_session'`)).toEqual([]);
    });

    it('reads realtime first on the visitor’s card and in the Inbox, as the list does', async () => {
      const ws = await workspace();
      const [reading, gone, bare] = [await session(ws, { last_seen_at: daysAgo(0.05) }), await session(ws, { last_seen_at: daysAgo(0.05) }), await session(ws, { last_seen_at: daysAgo(0.05) })];
      // Both rows were last written over an hour ago, as "online".
      for (const id of [reading, gone]) {
        await q(`INSERT INTO public.visitor_presence (workspace_id, visitor_session_id, status, updated_at) VALUES ($1, $2, 'online', now() - interval '70 minutes')`, [ws, id]);
      }
      const conversation = async (sessionId: string) => {
        const id = randomUUID();
        await q(`INSERT INTO public.conversations (id, workspace_id, status, visitor_session_id) VALUES ($1, $2, 'open', $3)`, [id, ws, sessionId]);
        return id;
      };
      const [readingConv, goneConv] = [await conversation(reading), await conversation(gone)];
      const card = async (id: string) => (await request(app).get(`/api/visitor-intel/${id}`).query({ workspace_id: ws })).body.status;
      const inbox = async (id: string) => (await request(app).get('/api/visitor-intel/presence-by-conversation').query({ workspace_id: ws, conversation_id: id })).body.status;

      live.online = new Set([reading, bare]);
      expect([await card(reading), await card(gone), await card(bare)]).toEqual(['online', 'offline', 'online']);
      expect([await inbox(readingConv), await inbox(goneConv)]).toEqual(['online', 'offline']);
      // Gone for five minutes, the row still "online": offline everywhere, not idle.
      await q(`UPDATE public.visitor_presence SET updated_at = now() - interval '5 minutes' WHERE visitor_session_id = $1`, [gone]);
      const list = (await request(app).get('/api/visitor-intel/live').query({ workspace_id: ws, include_offline: '1' })).body.items as Row[];
      expect([await card(gone), await inbox(goneConv), list.find((v) => v.id === gone)?.status]).toEqual(['offline', 'offline', 'offline']);
      // Realtime off: the stored row, aged.
      live.online = null;
      expect([await card(reading), await card(bare)]).toEqual(['offline', 'offline']);
      expect(await inbox(readingConv)).toBe('offline');
    });
  });

  describe('the places of a page of contacts and conversations', () => {
    const contact = async (ws: string, metadata: Row = {}) => String((await one(
      `INSERT INTO public.contacts (workspace_id, name, metadata) VALUES ($1, 'V', $2) RETURNING id`, [ws, JSON.stringify(metadata)])).id);
    /** `count` visits, the newest `from` minutes ago and one a minute before that. */
    const visits = async (ws: string, link: { contact?: string; visitor?: string; ip?: string | null; country: string }, count: number, from: number) => q(
      `INSERT INTO public.visitor_sessions (workspace_id, visitor_id, contact_id, ip_hash, geo_country_code, geo_country_name, last_seen_at)
       SELECT $1, coalesce($2, 'v-' || gen_random_uuid()), $3, $4, $5, $5, now() - make_interval(mins => $6 + i) FROM generate_series(1, $7::int) i RETURNING id`,
      [ws, link.visitor ?? null, link.contact ?? null, link.ip === undefined ? 'some-hash' : link.ip, link.country, from, count]);
    const batch = async (ws: string, body: Row) => {
      const res = await request(app).post('/api/visitor-intel/network/batch').send({ workspace_id: ws, ...body });
      expect(res.status).toBe(200);
      const countries = (rows: Record<string, { geo: { country_code: string } }>) => Object.fromEntries(Object.entries(rows).map(([id, p]) => [id, p.geo.country_code]));
      return { contacts: countries(res.body.by_contact), conversations: countries(res.body.by_conversation) };
    };

    it('include the contacts whose last visit is older than a thousand visits of the others', async () => {
      const ws = await workspace();
      const [busy, quiet, noAddress, never] = [await contact(ws), await contact(ws), await contact(ws), await contact(ws)];
      await visits(ws, { contact: busy, country: 'NL' }, 1200, 0);
      await visits(ws, { contact: quiet, country: 'DE' }, 1, 9 * 1440);
      // One with an address wins over newer ones without; without any, the newest.
      await visits(ws, { contact: quiet, country: 'FR', ip: null }, 1, 8 * 1440);
      await visits(ws, { contact: noAddress, country: 'TR', ip: null }, 1, 10 * 1440);
      await visits(ws, { contact: noAddress, country: 'GB', ip: null }, 1, 11 * 1440);

      expect((await batch(ws, { contact_ids: [busy, quiet, noAddress, never] })).contacts).toEqual({ [busy]: 'NL', [quiet]: 'DE', [noAddress]: 'TR' });
    });

    it('include the contacts no visit points to, by their conversation or their visitor', async () => {
      const ws = await workspace();
      const talk = async (contactId: string, sessionId: string | null, minutes: number, count = 1) => q(
        `INSERT INTO public.conversations (workspace_id, contact_id, status, visitor_session_id, updated_at)
         SELECT $1, $2, 'closed', $3, now() - make_interval(mins => $4 + i) FROM generate_series(1, $5::int) i RETURNING id`, [ws, contactId, sessionId, minutes, count]);
      const visit = async (country: string, visitor?: string) => String((await visits(ws, { country, visitor }, 1, 0))[0].id);

      const [talkative, talkedOnce, telegram] = [await contact(ws), await contact(ws), await contact(ws)];
      await talk(talkative, await visit('NL'), 0, 1100);
      await talk(telegram, null, 0, 1100);
      await talk(talkedOnce, await visit('DE'), 5000);
      // The newest conversation's visit is gone: the one before it answers.
      await talk(talkedOnce, randomUUID(), 4000);

      const [frequent, rare] = [await contact(ws, { visitor_id: 'visitor-frequent' }), await contact(ws, { visitor_id: 'visitor-rare' })];
      await visits(ws, { visitor: 'visitor-frequent', country: 'FR' }, 1100, 0);
      await visits(ws, { visitor: 'visitor-rare', country: 'TR' }, 1, 5000);
      const recorded = await contact(ws, { session_id: await visit('GB') });

      expect((await batch(ws, { contact_ids: [talkative, talkedOnce, telegram, frequent, rare, recorded] })).contacts)
        .toEqual({ [talkative]: 'NL', [talkedOnce]: 'DE', [frequent]: 'FR', [rare]: 'TR', [recorded]: 'GB' });
    });

    it('include the conversations of earlier versions, whose visit is the contact’s newest', async () => {
      const ws = await workspace();
      const [busy, quiet] = [await contact(ws), await contact(ws)];
      await visits(ws, { contact: busy, country: 'NL' }, 1100, 0);
      await visits(ws, { contact: quiet, country: 'DE' }, 1, 5000);
      const of = async (contactId: string) => String((await one(`INSERT INTO public.conversations (workspace_id, contact_id, status) VALUES ($1, $2, 'open') RETURNING id`, [ws, contactId])).id);
      const [a, b] = [await of(busy), await of(quiet)];
      expect((await batch(ws, { conversation_ids: [a, b] })).conversations).toEqual({ [a]: 'NL', [b]: 'DE' });
    });
  });

  describe('Map & Geo', () => {
    const clear = async () => (await import('../../../server/services/geo/rawIpRetention.js')).clearExpiredRawIps(config);

    it('removes a raw IP after its retention period, and nothing else', async () => {
      const ws = await workspace();
      const old = await session(ws, { ip_raw: '203.0.113.7', ip_hash: 'h1', last_seen_at: daysAgo(8) });
      const recent = await session(ws, { ip_raw: '203.0.113.8', ip_hash: 'h2', last_seen_at: daysAgo(6) });
      const contact = async (at: string) => String((await one(
        `INSERT INTO public.contacts (workspace_id, name, metadata, created_at, updated_at) VALUES ($1, 'V', '{"first_ip":"203.0.113.7","source":"widget"}', $2, $2) RETURNING id`, [ws, at])).id);
      const [oldContact, newContact] = [await contact(daysAgo(8)), await contact(daysAgo(1))];
      for (const [c, at] of [[oldContact, daysAgo(8)], [newContact, daysAgo(1)]]) {
        await q(`INSERT INTO public.identity_merges (workspace_id, visitor_id, contact_id, method, metadata, merged_at) VALUES ($1, 'v', $2, 'prechat', '{"ip":"203.0.113.7","is_new_contact":true}', $3)`, [ws, c, at]);
      }
      const contactsBefore = await one(`SELECT updated_at FROM public.contacts WHERE id = $1`, [oldContact]);

      await geoSettings({ raw_ip_retention_days: 7 });
      expect(await clear()).toEqual({ status: 'done', days: 7, cleared: 3 });
      expect(await one(`SELECT ip_raw, ip_hash FROM public.visitor_sessions WHERE id = $1`, [old])).toEqual({ ip_raw: null, ip_hash: 'h1' });
      expect((await one(`SELECT ip_raw FROM public.visitor_sessions WHERE id = $1`, [recent])).ip_raw).toBe('203.0.113.8');
      expect(await one(`SELECT metadata, updated_at FROM public.contacts WHERE id = $1`, [oldContact])).toEqual({ metadata: { source: 'widget' }, ...contactsBefore });
      expect((await one(`SELECT metadata FROM public.contacts WHERE id = $1`, [newContact])).metadata).toMatchObject({ first_ip: '203.0.113.7' });
      expect((await q(`SELECT metadata FROM public.identity_merges WHERE workspace_id = $1 ORDER BY merged_at`, [ws])).map((r) => r.metadata))
        .toEqual([{ is_new_contact: true }, { ip: '203.0.113.7', is_new_contact: true }]);
      expect(await clear()).toEqual({ status: 'done', days: 7, cleared: 0 });
    });

    it('places a returning address with its timezone, and a changed one without the old place', async () => {
      const ws = await workspace();
      const { enrichVisitorSessionGeo } = await import('../../../server/services/geo/index.js');
      const cached = async (hash: string, geo: Row) => q(
        `INSERT INTO public.geo_ip_cache (ip_hash, country_code, country_name, city, latitude, longitude, timezone) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
        [hash, geo.code, geo.name, geo.city ?? null, geo.lat ?? null, geo.lng ?? null, geo.timezone ?? null]);
      await cached('nl-hash', { code: 'NL', name: 'Netherlands', city: 'Amsterdam', lat: 52.37, lng: 4.9, timezone: 'Europe/Amsterdam' });
      // Only the country is known of this one.
      await cached('de-hash', { code: 'DE', name: 'Germany' });
      // The cache of earlier versions knows the first one too, without a timezone.
      await q(`INSERT INTO public.visitor_geo_cache (ip_hash, country, country_code, city, latitude, longitude, source) VALUES ('nl-hash', 'Netherlands', 'NL', 'Amsterdam', 52.37, 4.9, 'maxmind_local')`);
      const place = (id: string) => one(`SELECT geo_country_code, geo_city, geo_timezone, country, city FROM public.visitor_sessions WHERE id = $1`, [id]);
      const enrich = (sessionId: string, ipHash: string, previousIpHash: string | null) =>
        enrichVisitorSessionGeo(config, { sessionId, workspaceId: ws, ipHash, rawIp: null, country: null, previousIpHash });

      const amsterdam = { geo_country_code: 'NL', geo_city: 'Amsterdam', geo_timezone: 'Europe/Amsterdam', country: 'NL', city: 'Amsterdam' };
      const fresh = await session(ws, { ip_hash: 'nl-hash' });
      await enrich(fresh, 'nl-hash', null);
      expect(await place(fresh)).toEqual(amsterdam);

      const moved = await session(ws, { ip_hash: 'nl-hash' });
      await q(`UPDATE public.visitor_sessions SET geo_country_code = 'IR', geo_city = 'Tehran', geo_timezone = 'Asia/Tehran', country = 'IR', city = 'Tehran', geo_resolved_at = now() WHERE id = $1`, [moved]);
      await enrich(moved, 'nl-hash', 'ir-hash');
      expect(await place(moved)).toEqual(amsterdam);
      await enrich(moved, 'de-hash', 'nl-hash');
      expect(await place(moved)).toEqual({ geo_country_code: 'DE', geo_city: null, geo_timezone: null, country: 'DE', city: null });

      // "Re-resolve" on the Visitors page skips what this cache answers.
      const warm = await request(app).post('/api/visitor-intel/warm-geo').send({ workspace_id: ws });
      expect(warm.body).toMatchObject({ status: 'ok', processed: 2, skipped: 2 });
    });

    it('removes the places of addresses past their expiry, from both caches', async () => {
      const { clearExpiredGeoCaches } = await import('../../../server/services/geo/rawIpRetention.js');
      const places = async () => [
        ...(await q(`SELECT ip_hash FROM public.geo_ip_cache WHERE ip_hash LIKE 'exp-%' ORDER BY 1`)),
        ...(await q(`SELECT ip_hash FROM public.visitor_geo_cache WHERE ip_hash LIKE 'exp-%' ORDER BY 1`)),
      ].map((r) => r.ip_hash);
      await clearExpiredGeoCaches(config);
      await q(`INSERT INTO public.geo_ip_cache (ip_hash, city, expires_at) SELECT 'exp-' || i, 'Berlin', now() - interval '1 day' FROM generate_series(1, 2300) i`);
      await q(`INSERT INTO public.visitor_geo_cache (ip_hash, city, source, expires_at) SELECT 'exp-' || i, 'Berlin', 'maxmind_local', now() - interval '1 day' FROM generate_series(1, 3) i`);
      for (const table of ['geo_ip_cache', 'visitor_geo_cache']) {
        await q(`INSERT INTO public.${table} (ip_hash, city, source, expires_at) VALUES ('exp-kept', 'Berlin', 'maxmind_local', now() + interval '1 hour')`);
      }
      expect(await clearExpiredGeoCaches(config)).toBe(2303);
      expect(await places()).toEqual(['exp-kept', 'exp-kept']);

      // Super Admin's "Purge expired cache rows" is the same purge.
      await q(`UPDATE public.visitor_geo_cache SET expires_at = now() - interval '1 minute' WHERE ip_hash = 'exp-kept'`);
      const purge = await request(app).post('/api/admin/map-geo/cache/purge').send({});
      expect(purge.body).toEqual({ ok: true, purged: 1 });
      expect(await places()).toEqual(['exp-kept']);
    });

    it('goes on batch after batch, and removes nothing on a period it cannot read', async () => {
      const ws = await workspace();
      await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, ip_raw, last_seen_at) SELECT $1, 'v' || i, '203.0.113.9', now() - interval '40 days' FROM generate_series(1, 2300) i`, [ws]);
      const left = async () => (await one(`SELECT count(*)::int AS n FROM public.visitor_sessions WHERE workspace_id = $1 AND ip_raw IS NOT NULL`, [ws])).n;
      for (const bad of [null, -1, 366, 'seven', 1.5]) {
        await geoSettings({ raw_ip_retention_days: bad });
        expect(await clear()).toEqual({ status: 'skipped', reason: 'invalid_period' });
      }
      await expect(q(`SELECT * FROM public.visitor_raw_ip_clear_expired(NULL, 10)`)).rejects.toThrow(/retention_days_out_of_range/);
      expect(await left()).toBe(2300);
      await geoSettings({ raw_ip_retention_days: 30, enabled: false });
      expect(await clear()).toEqual({ status: 'done', days: 30, cleared: 2300 });
      expect(await left()).toBe(0);
      await geoSettings({ raw_ip_retention_days: 7, enabled: true });
      const roles = await one(`SELECT has_function_privilege('anon', f, 'EXECUTE') AS anon, has_function_privilege('authenticated', f, 'EXECUTE') AS auth, has_function_privilege('service_role', f, 'EXECUTE') AS service
        FROM (SELECT 'public.visitor_raw_ip_clear_expired(integer, integer)'::regprocedure::oid AS f) x`);
      expect(roles).toEqual({ anon: false, auth: false, service: true });
    });

    it('saves only what something reads, and refuses a period out of range', async () => {
      const put = (geo: Row) => request(app).put('/api/admin/map-geo/settings').send({ geo });
      expect((await put({ raw_ip_retention_days: 366 })).status).toBe(400);
      // A page still open from before sends the fields that are gone: ignored.
      const saved = await put({ raw_ip_retention_days: 14, enabled: false, preferred_precision: 'country', store_raw_ip: true });
      expect(saved.status).toBe(200);
      expect(saved.body.settings.geo).toMatchObject({ raw_ip_retention_days: 14, enabled: false });
      const stored = (await one(`SELECT value -> 'geo' AS geo FROM public.app_runtime_config WHERE key = 'map_geo_settings'`)).geo as Row;
      expect(stored).toMatchObject({ raw_ip_retention_days: 14, enabled: false, preferred_precision: 'city', store_raw_ip: false });
      await put({ raw_ip_retention_days: 7, enabled: true });
    });
  });
});

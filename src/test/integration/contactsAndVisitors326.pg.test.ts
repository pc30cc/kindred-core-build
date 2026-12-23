// @vitest-environment node
/**
 * Contacts the team writes and the visitors it watches, against a database
 * built by the whole chain (326 included), through the real data
 * layer (postgres-only) and the real routes:
 *
 *   - contacts: one spelling for an e-mail and a phone, 409 `contact_exists`
 *     for one another contact has, and an import that leaves out the people
 *     who are already there, with the plan's limit checked on the rest;
 *   - visitor presence: one row per session (326), whoever starts it first,
 *     and a status read from realtime first on the visitor's card and in the
 *     Inbox, as in the Visitors list.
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

const who = vi.hoisted(() => ({ userId: '' }));
/** What Centrifugo answers: null is realtime off (the stored row decides). */
const live = vi.hoisted(() => ({ online: null as Set<string> | null }));

vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: who.userId, isAdmin: false, role: 'owner' }),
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

suite('contacts the team writes, visitors it watches (326)', () => {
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
    const { visitorRouter, visitorsAdminRouter } = await import('../../../server/routes/visitors.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = config; next(); });
    app.use('/api/contacts', contactsRouter);
    app.use('/api/visitors', visitorRouter);
    app.use('/api/visitor-intel', visitorsAdminRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => { live.online = null; });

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
      // Realtime off: the stored row, aged.
      live.online = null;
      expect([await card(reading), await card(bare)]).toEqual(['offline', 'offline']);
      expect(await inbox(readingConv)).toBe('offline');
    });
  });
});

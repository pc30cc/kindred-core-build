// @vitest-environment node
/**
 * 310 — "your message has a reply", against a database built by the whole
 * migration chain, through the real send route, ticker, email outbox row and
 * unsubscribe page (server/services/visitorReplyEmail.ts):
 *
 *   - an operator's reply notes the conversation once; five minutes later one
 *     mail is queued, in the visitor's language, with the site and nothing
 *     the visitor or the operator typed;
 *   - nobody is mailed who read the reply, wrote after it, was told already,
 *     never wrote, has no real address, pressed "stop", or whose workspace
 *     turned it off, names no site, or is another channel's customer; nor
 *     for the AI's answer or an internal row;
 *   - a claim is taken once, and held until it is settled (436): one that
 *     could not even be noted again is looked at later; the per-address limit
 *     holds; the link asks on GET and stops on POST; the setting saves; 310
 *     and 436 run twice, server-only.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;
interface Mail {
  to: string; templateSlug: string; locale: string; category: string; subject: string; html: string; text: string;
  templateData: Record<string, string>; listUnsubscribe: { url: string }; footer: { html: string; text: string };
}

type Opts = { dedupeKey?: string; expiresAt?: Date };
const state = vi.hoisted(() => ({
  queued: [] as Array<{ request: unknown; opts: Opts }>, locales: ['en', 'fa', 'tr'], outbox: true, onMail: null as null | (() => unknown),
}));
vi.mock('../../../server/services/email/outbox.js', () => ({
  enqueueEmail: async (_c: unknown, req: unknown, opts: Opts) => {
    await state.onMail?.();
    if (!state.outbox) return { queued: false, error: 'outbox_unavailable' };
    state.queued.push({ request: req, opts });
    return { queued: true, id: 'q' };
  },
}));
vi.mock('../../../server/services/calls/rtcResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/rtcResolver.js')>()),
  resolveApiBaseUrl: async () => 'https://api.test',
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => state.locales,
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishOperatorEvent: async () => undefined,
  publishConversationEvent: async () => ({ ok: true }),
}));

const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '310_visitor_reply_email.sql';

suite('310 — the visitor\'s reply email (real PostgreSQL)', () => {
  let admin: pg.Client;
  let db: pg.Client;
  const name = `visitor_reply_310_${Date.now()}`;
  const owner = randomUUID();
  const ws = randomUUID();
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let app: express.Express;
  let token = '';
  let svc: typeof import('../../../server/services/visitorReplyEmail.js');
  let resetOrigins: () => void;
  const q = async (sql: string, p: unknown[] = []): Promise<Row[]> => (await db.query(sql, p)).rows as Row[];

  const mails = () => state.queued.map((m) => m.request as Mail);
  const message = (cid: string, sender: string, ago: string, meta: Row = {}) => q(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata, created_at)
     VALUES ($1, $2::sender_type, $3, 'متن محرمانه', $4::jsonb, now() - $5::interval)`,
    [cid, sender, sender === 'agent' ? owner : null, JSON.stringify(meta), ago]);
  const visitorChat = async (o: { said?: string; email?: string | null; page?: string; language?: string | null; meta?: Row; wrote?: boolean; workspace?: string } = {}) => {
    const [session, cid] = [randomUUID(), randomUUID()];
    const w = o.workspace ?? ws;
    // One contact per address and workspace, as the widget keeps them.
    const known = o.email ? (await q(`SELECT id FROM public.contacts WHERE workspace_id = $1 AND lower(email) = lower($2)`, [w, o.email]))[0] : undefined;
    const contact = (known?.id as string | undefined) ?? randomUUID();
    if (!known) await q(`INSERT INTO public.contacts (id, workspace_id, name, email) VALUES ($1, $2, 'Click evil.test', $3)`,
      [contact, w, o.email === undefined ? `v-${contact.slice(0, 8)}@mail.io` : o.email]);
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, current_page, language) VALUES ($1, $2, $3, $4, $5)`,
      [session, w, `v-${contact}`, o.page ?? 'https://www.acme.io/cart?token=secret', o.language === undefined ? 'fa-IR' : o.language]);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id, metadata)
             VALUES ($1, $2, 'open', $3, $4, $5::jsonb)`, [cid, w, contact, session, JSON.stringify(o.meta ?? {})]);
    if (o.wrote !== false) await message(cid, 'contact', '20 minutes', o.said ? { ui_language: o.said } : {});
    return cid;
  };
  const reply = async (cid: string) => {
    const res = await request(app).post('/api/conversations/send-message').set({ Authorization: `Bearer ${token}` })
      .send({ workspace_id: ws, conversation_id: cid, body: 'متن محرمانه' });
    expect(res.status, JSON.stringify(res.body)).toBeLessThan(300);
  };
  const noticeOf = async (cid: string) => (await q(`SELECT due_at, last_sent_at FROM public.visitor_reply_notices WHERE conversation_id = $1`, [cid]))[0];
  const noted = async (cid: string) => {
    for (let i = 0; i < 80 && !(await noticeOf(cid)); i++) await new Promise((r) => setTimeout(r, 25));
    return noticeOf(cid);
  };
  /** The five minutes are over, of what is noted and of what a backend holds. */
  const later = () => q(`UPDATE public.visitor_reply_notices
    SET due_at = due_at - interval '301 seconds', claimed_until = claimed_until - interval '301 seconds'`);
  /** One pass, five minutes from now. */
  const passLater = () => svc.runVisitorReplyEmailOnce(config, Date.now() + (svc.REPLY_NOTICE_DELAY_SECONDS + 1) * 1000);
  /** A reply written in the database and due, then one pass. */
  const passFor = async (cid: string, ago = '6 minutes', sender = 'agent', meta: Row = {}, w = ws) => {
    await message(cid, sender, ago, meta);
    await svc.noteReplyForVisitor(config, { workspaceId: w, conversationId: cid });
    await later();
    return svc.runVisitorReplyEmailOnce(config);
  };

  beforeAll(async () => {
    const adminUrl = new URL(DSN!);
    adminUrl.pathname = '/postgres';
    admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(DSN!);
    url.pathname = `/${name}`;
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    await db.query('SET client_min_messages = warning');
    for (const file of readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort()) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'o@mail.io', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.workspace_domains (workspace_id, domain, verified, is_primary) VALUES ($1, 'acme.io', true, true)`, [ws]);

    Object.assign(process.env, {
      DATABASE_URL: url.toString(),
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    svc = await import('../../../server/services/visitorReplyEmail.js');
    const { conversationsRouter } = await import('../../../server/routes/conversations.js');
    const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
    const { contactsRouter } = await import('../../../server/routes/contacts.js');
    const { visitorEmailUnsubscribeRouter } = await import('../../../server/routes/visitorEmailUnsubscribe.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    const { invalidateRegisteredWebsiteCache } = await import('../../../server/services/callCenter/callWidgetDomains.js');
    const { __resetWidgetOriginCaches } = await import('../../../server/services/widget/public.js');
    resetOrigins = () => { invalidateRegisteredWebsiteCache(); __resetWidgetOriginCaches(); };
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    app.use('/api/widget-settings', widgetSettingsRouter);
    app.use('/api/contacts', contactsRouter);
    app.use('/api/visitor-email/unsubscribe', visitorEmailUnsubscribeRouter);
    token = (await createSession(config as never, { userId: owner, email: 'o@mail.io' })).token;
  }, 600_000);

  afterAll(async () => {
    await db?.end().catch(() => undefined);
    await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    state.queued.length = 0;
    state.locales = ['en', 'fa', 'tr'];
    state.outbox = true;
    state.onMail = null;
    resetOrigins();
    await q('DELETE FROM public.visitor_reply_notices');
    await q('DELETE FROM public.email_send_quota');
    await q('UPDATE public.widget_settings SET visitor_reply_email = true');
  });

  it('a run of operator replies is one mail, five minutes after the first, with nothing anybody typed', async () => {
    const cid = await visitorChat({ email: 'Ali@Mail.io' });
    await reply(cid);
    const first = await noted(cid);
    const wait = new Date(first.due_at as string).getTime() - Date.now();
    expect(wait).toBeGreaterThan(280_000);
    expect(wait).toBeLessThanOrEqual(301_000);
    await reply(cid);
    await new Promise((r) => setTimeout(r, 150));
    expect(await noticeOf(cid)).toEqual(first);
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({});

    await later();
    expect(await passLater()).toEqual({ queued: 1 });
    const [mail] = mails();
    expect(mail).toMatchObject({
      to: 'Ali@Mail.io', templateSlug: 'visitor_reply_notice', locale: 'fa', category: 'notification',
      templateData: { workspace: 'Acme', site: 'acme.io', action_url: 'https://www.acme.io/' },
    });
    expect(mail.footer.html).toContain(mail.listUnsubscribe.url);
    expect(JSON.stringify(mail)).not.toMatch(/محرمانه|evil|secret|cart/);
    expect((await noticeOf(cid)).last_sent_at).not.toBeNull();

    // Told once: another reply before they come back says nothing, until a day has passed.
    expect(await passFor(cid, '0 seconds')).toEqual({ already_told: 1 });
    await q(`UPDATE public.visitor_reply_notices SET last_sent_at = now() - interval '25 hours'`);
    await q(`UPDATE public.conversation_messages SET created_at = now() - interval '2 days' WHERE conversation_id = $1 AND sender_type = 'contact'`, [cid]);
    expect(await passFor(cid, '6 minutes')).toEqual({ queued: 1 });
  });

  it('a visitor who read the reply, or wrote after it, is not mailed', async () => {
    const read = await visitorChat();
    await q(`INSERT INTO public.widget_conversation_reads (workspace_id, conversation_id, visitor_id, last_read_at) VALUES ($1, $2, 'v', now())`, [ws, read]);
    expect(await passFor(read)).toEqual({ seen: 1 });
    const wrote = await visitorChat();
    await message(wrote, 'contact', '1 minute');
    expect(await passFor(wrote)).toEqual({ seen: 1 });
    // Read before the reply is not having read it.
    const before = await visitorChat();
    await q(`INSERT INTO public.widget_conversation_reads (workspace_id, conversation_id, visitor_id, last_read_at) VALUES ($1, $2, 'v', now() - interval '10 minutes')`, [ws, before]);
    expect(await passFor(before)).toEqual({ queued: 1 });
  });

  it('a visitor who came back and read up to the reply they were told of is told of the next one', async () => {
    // The marker names the newest line shown (older than the mail about it);
    // when it was written says they were there since.
    const cid = await visitorChat();
    expect(await passFor(cid, '9 minutes')).toEqual({ queued: 1 });
    await q(`UPDATE public.visitor_reply_notices SET last_sent_at = now() - interval '8 minutes' WHERE conversation_id = $1`, [cid]);
    await q(`INSERT INTO public.widget_conversation_reads (workspace_id, conversation_id, visitor_id, last_read_at, updated_at)
             VALUES ($1, $2, 'v', now() - interval '9 minutes', now() - interval '7 minutes')`, [ws, cid]);
    expect(await passFor(cid)).toEqual({ queued: 1 });
  });

  it('a new reply in a chat that goes on waits its own five minutes', async () => {
    const cid = await visitorChat();
    // Answered, read and written in again; then the next reply, ten seconds
    // before the look the first one noted.
    await message(cid, 'agent', '5 minutes');
    await q(`INSERT INTO public.widget_conversation_reads (workspace_id, conversation_id, visitor_id, last_read_at) VALUES ($1, $2, 'v', now() - interval '3 minutes')`, [ws, cid]);
    await message(cid, 'contact', '2 minutes');
    expect(await passFor(cid, '10 seconds')).toEqual({ too_soon: 1 });
    expect(mails()).toEqual([]);
    const wait = new Date((await noticeOf(cid)).due_at as string).getTime() - Date.now();
    expect(wait).toBeGreaterThan(280_000);
    expect(wait).toBeLessThanOrEqual(291_000);
    // Read in between: nobody is mailed. Not read: they are.
    await later();
    expect(await passLater()).toEqual({ queued: 1 });
    expect(mails()).toHaveLength(1);
  });

  it('nor for the AI, an internal row, a chat the visitor never wrote in, no real address, or another channel', async () => {
    expect(await passFor(await visitorChat(), '6 minutes', 'ai')).toEqual({ seen: 1 });
    expect(await passFor(await visitorChat(), '6 minutes', 'agent', { internal: true })).toEqual({ seen: 1 });
    expect(await passFor(await visitorChat({ wrote: false }))).toEqual({ no_visitor_message: 1 });
    expect(await passFor(await visitorChat({ email: null }))).toEqual({ no_email: 1 });
    expect(await passFor(await visitorChat({ email: 'someone@example.com' }))).toEqual({ no_email: 1 });
    const telegram = await visitorChat({ meta: { channel: 'telegram' } });
    expect(await passFor(telegram)).toEqual({ not_widget: 1 });
    await q('DELETE FROM public.visitor_reply_notices');
    await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: telegram, channel: 'telegram' });
    expect(await noticeOf(telegram)).toBeUndefined();
    expect(mails()).toEqual([]);
  });

  it('an address another contact holds is mailed as the visitor typed it', async () => {
    const cid = await visitorChat({ email: null });
    await q(`UPDATE public.contacts SET metadata = jsonb_build_object('unverified_email', 'sara@mail.io')
             WHERE id = (SELECT contact_id FROM public.conversations WHERE id = $1)`, [cid]);
    expect(await passFor(cid)).toEqual({ queued: 1 });
    expect(mails()[0].to).toBe('sara@mail.io');
  });

  it('an address the team took off the contact is mailed no more, until the visitor gives it again', async () => {
    const { storeMessageIdentity } = await import('../../../server/services/widget/messageIdentity.js');
    const { mergeVisitorIdentity } = await import('../../../server/services/widget/identityMerge.js');
    const { getServiceClient } = await import('../../../server/supabase.js');
    const sb = getServiceClient(config);
    const cid = await visitorChat({ email: 'gone@mail.io' });
    const [{ contact_id: id }] = await q('SELECT contact_id FROM public.conversations WHERE id = $1', [cid]);
    const visitorId = `v-${id}`;
    const typed = { visitor_id: visitorId, source: 'widget', unverified_email: 'gone@mail.io', other_email: 'Gone@mail.io', unverified_phone: '+989120000001' };
    await q('UPDATE public.contacts SET metadata = $2::jsonb WHERE id = $1', [id, JSON.stringify(typed)]);
    const edit = (body: Row) => request(app).patch(`/api/contacts/${id}`).set({ Authorization: `Bearer ${token}` }).send(body);
    const stored = async () => (await q('SELECT email, metadata FROM public.contacts WHERE id = $1', [id]))[0] as { email: string | null; metadata: Row };

    // The page sends every field: one that stays as it is changes no claim.
    expect((await edit({ name: 'Ali', email: 'gone@mail.io', phone: null })).status).toBe(200);
    expect((await stored()).metadata).toEqual(typed);
    // Another address in its place, then none.
    expect((await edit({ email: 'instead@mail.io' })).status).toBe(200);
    const emptied = await edit({ email: null, metadata: { company: 'Acme' } });
    expect(emptied.status, JSON.stringify(emptied.body)).toBe(200);
    const after = await stored();
    expect(after.email).toBeNull();
    expect(after.metadata).toMatchObject({ company: 'Acme', visitor_id: visitorId, unverified_phone: '+989120000001' });
    expect(JSON.stringify(after.metadata)).not.toMatch(/gone@|instead@/i);
    expect(await passFor(cid)).toEqual({ no_email: 1 });

    // What a site sends with every message (identify()) does not bring it back; another address is news.
    const message1 = (email: string) => storeMessageIdentity(config, sb, { workspaceId: ws, visitorId, details: { email } });
    await message1('Gone@Mail.io');
    await message1('instead@mail.io');
    expect(await stored()).toEqual(after);
    await mergeVisitorIdentity(config, sb, { workspaceId: ws, visitorId, identity: { email: 'gone@mail.io' }, method: 'prechat' });
    expect(await stored()).toMatchObject({ email: 'gone@mail.io', metadata: { unverified_email: 'gone@mail.io' } });
    expect(await passFor(cid)).toEqual({ queued: 1 });
  });

  it('the workspace\'s name is one short line that is no link; a Persian domain reads as it is written', async () => {
    const named = async (brand: string | null) => {
      await q('UPDATE public.widget_settings SET brand_name = $2 WHERE workspace_id = $1', [ws, brand]);
      state.queued.length = 0;
      expect(await passFor(await visitorChat())).toEqual({ queued: 1 });
      return mails()[0].templateData.workspace;
    };
    expect(await named('فروشگاه\n  آکمه')).toBe('فروشگاه آکمه');
    expect(await named('Your bank account is blocked, open www.evil.test now')).toBe('Acme');
    expect(await named('evil.test')).toBe('Acme');
    for (const link of [
      'جایزه‌ی شما آماده است t.me/free_gift', 'Claim it at g.co/win', 'همین حالا x.coرا باز کنید', 'site\u200b.\u200bcom', 'سایت\u200c.com',
      'open evil．com', 'xn--mgb.xn--mgba3a4f16a', 'فروشگاه.ایران/جایزه', 'http://a', '192.0.2.7 /win', 'write to a@b.io',
    ]) expect(await named(link), link).toBe('Acme');
    // Acronyms and a full stop are no link.
    for (const shop of [
      'ام.دی.اف ایران', 'آی.تی شاپ', 'پی.سی مارکت', 'Yılmaz Ltd.Şti.', 'Yılmaz Tekstil Ltd.Şti.', 'Dr. Ali & Co.', 'No.1 Shop', 'H&M 2.0', 'می‌خرم ❤️',
    ]) expect(await named(shop), shop).toBe(shop);
    // What turns the line round, or is not seen at all, goes.
    expect(await named('\u202eتست\u2066 Shop\u2069\u200f')).toBe('تست Shop');
    expect(await named('\u200c \u200d')).toBe('Acme');
    const long = await named('ب'.repeat(200));
    expect([...long]).toHaveLength(60);
    expect(long.endsWith('…')).toBe(true);
    await named(null);

    const persian = new URL('https://فروشگاه.com').hostname;
    expect(persian).toMatch(/^xn--/);
    expect(svc.visitorSite(null, [persian])).toEqual({ site: 'فروشگاه.com', url: `https://${persian}/` });
    // Letters of another alphabet that look like an English name stay as they are.
    const lookalike = new URL('https://аррӏе.com').hostname;
    expect(svc.visitorSite(`https://${lookalike}/x`, [lookalike])).toEqual({ site: lookalike, url: `https://${lookalike}/` });
  });

  it('names only the workspace\'s own site: a foreign page falls back to the registered one, no site means no mail', async () => {
    expect(await passFor(await visitorChat({ page: 'https://evil.test/acme.io' }))).toEqual({ queued: 1 });
    expect(await passFor(await visitorChat({ page: 'https://notacme.io/' }))).toEqual({ queued: 1 });
    expect(await passFor(await visitorChat({ page: 'https://shop.acme.io/x' }))).toEqual({ queued: 1 });
    expect(mails().map((m) => m.templateData.action_url)).toEqual(['https://acme.io/', 'https://acme.io/', 'https://shop.acme.io/']);

    const bare = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Bare', $2, $3)`, [bare, `ws-${bare.slice(0, 8)}`, owner]);
    await q('DELETE FROM public.workspace_domains WHERE workspace_id = $1', [bare]);
    expect(await passFor(await visitorChat({ workspace: bare }), '6 minutes', 'agent', {}, bare)).toEqual({ no_site: 1 });
  });

  it('speaks the visitor\'s language as far as the platform offers it, or the widget\'s one language', async () => {
    await passFor(await visitorChat({ language: 'tr-TR' }));
    await q(`UPDATE public.widget_settings SET widget_language = 'en' WHERE workspace_id = $1`, [ws]);
    await passFor(await visitorChat({ language: 'tr-TR' }));
    await q(`UPDATE public.widget_settings SET widget_language = 'auto' WHERE workspace_id = $1`, [ws]);
    state.locales = ['fa'];
    await passFor(await visitorChat({ language: 'en-US' }));
    expect(mails().map((m) => m.locale)).toEqual(['tr', 'en', 'fa']);
  });

  it('a widget fixed to a visitor language with no e-mail of its own mails in the visitor\'s, else the workspace\'s, never an empty one', async () => {
    try {
      await q(`UPDATE public.widget_settings SET widget_language = 'de', locale = 'tr' WHERE workspace_id = $1`, [ws]);
      await passFor(await visitorChat({ language: 'fa-IR' }));
      await passFor(await visitorChat({ language: 'de-DE' }));
      expect(mails().map((m) => m.locale)).toEqual(['fa', 'tr']);
      for (const mail of mails()) expect(mail.subject.trim()).not.toBe('');
      state.locales = ['fa'];
      state.queued.length = 0;
      await passFor(await visitorChat({ language: 'de-DE' }));
      expect(mails().map((m) => m.locale)).toEqual(['fa']);
    } finally {
      await q(`UPDATE public.widget_settings SET widget_language = 'auto', locale = 'en' WHERE workspace_id = $1`, [ws]);
    }
  });

  it('no visitor languages: a browser the mail has no words for mails in the platform\'s first, as before, not in the workspace\'s', async () => {
    try {
      await q(`UPDATE public.widget_settings SET locale = 'tr' WHERE workspace_id = $1`, [ws]);
      state.locales = ['en', 'tr'];
      await passFor(await visitorChat({ language: 'de-DE' }));
      expect(mails().map((m) => m.locale)).toEqual(['en']);
    } finally {
      await q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [ws]);
    }
  });

  it('what the widget spoke when they wrote comes first: the language they picked, not the browser\'s', async () => {
    try {
      await q(`UPDATE public.widget_settings SET locale = 'tr' WHERE workspace_id = $1`, [ws]);
      state.locales = ['en', 'fa', 'tr'];
      await passFor(await visitorChat({ language: 'en-US', said: 'fa' }));
      // One the mail does not have: the browser's, else the workspace's.
      await passFor(await visitorChat({ language: 'en-US', said: 'de' }));
      await passFor(await visitorChat({ language: 'de-DE', said: 'de' }));
      expect(mails().map((m) => m.locale)).toEqual(['fa', 'en', 'tr']);
    } finally {
      await q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [ws]);
    }
  });

  it('the link asks on GET, stops on POST, for that workspace\'s mails alone; a forged one does nothing', async () => {
    await passFor(await visitorChat({ email: 'stop@mail.io', language: 'en' }));
    const path = new URL(mails()[0].listUnsubscribe.url).pathname;
    expect(path).toMatch(/^\/api\/visitor-email\/unsubscribe\//);
    expect(Buffer.from(path.split('/').pop()!.split('.')[0], 'base64url').toString()).not.toContain('stop@');
    const asked = await request(app).get(path);
    expect(asked.status).toBe(200);
    expect(asked.text).toContain('<form method="post">');
    expect(await q('SELECT 1 FROM public.visitor_email_optouts')).toHaveLength(0);
    expect((await request(app).post(`${path}x`)).status).toBe(400);
    expect(await q('SELECT 1 FROM public.visitor_email_optouts')).toHaveLength(0);

    const stopped = await request(app).post(path).type('form').send('List-Unsubscribe=One-Click');
    expect(stopped.status).toBe(200);
    expect((await request(app).post(path)).status).toBe(200);
    expect(await q('SELECT workspace_id, address_hash FROM public.visitor_email_optouts'))
      .toEqual([{ workspace_id: ws, address_hash: svc.visitorAddressHash('STOP@mail.io') }]);
    expect(await passFor(await visitorChat({ email: 'Stop@Mail.io' }))).toEqual({ opted_out: 1 });
  });

  it('the workspace\'s switch saves and holds; one address gets a few mails a day', async () => {
    const off = await request(app).patch(`/api/widget-settings/${ws}`).set({ Authorization: `Bearer ${token}` }).send({ visitor_reply_email: false });
    expect(off.status, JSON.stringify(off.body)).toBe(200);
    expect(off.body.settings.visitor_reply_email).toBe(false);
    expect(await passFor(await visitorChat())).toEqual({ off: 1 });
    await q('UPDATE public.widget_settings SET visitor_reply_email = true');

    const outcomes: string[] = [];
    for (let i = 0; i <= svc.REPLY_NOTICES_PER_ADDRESS_DAY; i++) {
      outcomes.push(...Object.keys(await passFor(await visitorChat({ email: 'victim@mail.io' }))));
    }
    expect(outcomes).toEqual([...Array(svc.REPLY_NOTICES_PER_ADDRESS_DAY).fill('queued'), 'capped']);
  });

  it('two processes claim a due reply once; a failed read is looked at again', async () => {
    const cid = await visitorChat();
    await message(cid, 'agent', '6 minutes');
    await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    await later();
    const passes = await Promise.all([svc.runVisitorReplyEmailOnce(config), svc.runVisitorReplyEmailOnce(config)]);
    expect(passes.map((p) => p.queued ?? 0).sort()).toEqual([0, 1]);
    expect(mails()).toHaveLength(1);

    const again = await visitorChat();
    await q('ALTER TABLE public.widget_conversation_reads RENAME TO reads_away');
    try {
      expect(await passFor(again)).toEqual({ error: 1 });
    } finally {
      await q('ALTER TABLE public.reads_away RENAME TO widget_conversation_reads');
    }
    expect((await noticeOf(again)).due_at).not.toBeNull();
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 1 });
  });

  it('a mail that cannot be queued just now counts nothing and is looked at again; a queued one is given up after some hours', async () => {
    state.outbox = false;
    const cid = await visitorChat();
    expect(await passFor(cid)).toEqual({ error: 1 });
    expect(await q('SELECT 1 FROM public.email_send_quota')).toHaveLength(0);
    expect(await noticeOf(cid)).toMatchObject({ last_sent_at: null });
    expect((await noticeOf(cid)).due_at).not.toBeNull();
    state.outbox = true;
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 1 });
    expect(await q('SELECT hits FROM public.email_send_quota')).toEqual([{ hits: 1 }, { hits: 1 }]);
    const left = state.queued[0].opts.expiresAt!.getTime() - Date.now();
    expect(left).toBeGreaterThan(60 * 60_000);
    expect(left).toBeLessThan(24 * 60 * 60_000);
  });

  it('one that could neither be mailed nor noted again is looked at later, and one settled is not', async () => {
    const cid = await visitorChat();
    await message(cid, 'agent', '6 minutes');
    await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    await later();
    // The database goes away while the mail is being queued.
    state.outbox = false;
    state.onMail = () => q('ALTER TABLE public.visitor_reply_notices RENAME TO notices_away');
    try {
      expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ error: 1 });
    } finally {
      await q('ALTER TABLE public.notices_away RENAME TO visitor_reply_notices');
    }
    state.outbox = true;
    state.onMail = null;
    // Held for five minutes; then its turn comes again.
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({});
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 1 });
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({});
    // A reply written while the conversation is held is noted beside it.
    state.onMail = () => svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    await q('UPDATE public.visitor_reply_notices SET last_sent_at = NULL');
    expect(await passFor(cid)).toEqual({ queued: 1 });
    expect((await noticeOf(cid)).due_at).not.toBeNull();
  });

  it('a reply older than a day is given up: what fails for good is not tried for ever', async () => {
    state.outbox = false;
    const cid = await visitorChat();
    await q(`UPDATE public.conversation_messages SET created_at = now() - interval '2 days' WHERE conversation_id = $1`, [cid]);
    expect(await passFor(cid, '23 hours')).toEqual({ error: 1 });
    await q(`UPDATE public.conversation_messages SET created_at = now() - interval '25 hours' WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]);
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ given_up: 1 });
    await later();
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({});
  });

  it('a reply whose five minutes end while a pass runs is mailed in that pass', async () => {
    for (const ago of ['6 minutes', '299 seconds']) {
      const cid = await visitorChat();
      await message(cid, 'agent', ago);
      await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
      await q(`UPDATE public.visitor_reply_notices SET due_at = now() - $2::interval WHERE conversation_id = $1`, [cid, ago === '6 minutes' ? '1 minute' : '1 second']);
    }
    state.onMail = () => new Promise((r) => setTimeout(r, 1_200));
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 2 });
  });

  it('before 436 the code claims as 310 does; the code of 310 never takes a held row', async () => {
    const cid = await visitorChat();
    await q('ALTER FUNCTION public.visitor_reply_notice_take(integer, integer) RENAME TO take_away');
    await q('ALTER TABLE public.visitor_reply_notices RENAME COLUMN claimed_until TO claimed_away');
    try {
      await message(cid, 'agent', '6 minutes');
      await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
      await q(`UPDATE public.visitor_reply_notices SET due_at = now()`);
      expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 1 });
      expect(await noticeOf(cid)).toMatchObject({ due_at: null });
    } finally {
      await q('ALTER TABLE public.visitor_reply_notices RENAME COLUMN claimed_away TO claimed_until');
      await q('ALTER FUNCTION public.take_away(integer, integer) RENAME TO visitor_reply_notice_take');
    }
    await q(`UPDATE public.visitor_reply_notices SET claimed_until = now() - interval '1 minute'`);
    expect(await q('SELECT * FROM public.visitor_reply_notice_claim(50)')).toEqual([]);
    expect(await q('SELECT conversation_id FROM public.visitor_reply_notice_take(50, 300)')).toEqual([{ conversation_id: cid }]);
    expect(await q('SELECT * FROM public.visitor_reply_notice_take(50, 300)')).toEqual([]);
  });

  it('the stop waits for the conversation in hand for a while, not without end', async () => {
    const cid = await visitorChat();
    await message(cid, 'agent', '6 minutes');
    await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    await later();
    let release = () => undefined as void;
    let began = false;
    state.onMail = () => { began = true; return new Promise<void>((r) => { release = r; }); };
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval'] });
    try {
      svc.startVisitorReplyEmailTicker(config);
      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }
    for (let i = 0; i < 200 && !began; i++) await new Promise((r) => setTimeout(r, 25));
    const outcome = await Promise.race([
      svc.shutdownVisitorReplyEmailTicker(50).then(() => 'stopped'),
      new Promise((r) => setTimeout(() => r('still waiting'), 2_000)),
    ]);
    release();
    await svc.shutdownVisitorReplyEmailTicker();
    expect(outcome).toBe('stopped');
    expect(mails()).toHaveLength(1);
  });

  it('a backend told to stop finishes the conversation in hand and leaves the others due', async () => {
    for (let i = 0; i < 3; i++) {
      const cid = await visitorChat();
      await message(cid, 'agent', '6 minutes');
      await svc.noteReplyForVisitor(config, { workspaceId: ws, conversationId: cid });
    }
    await later();
    vi.useFakeTimers({ toFake: ['setInterval', 'setTimeout', 'clearInterval'] });
    let stopped: Promise<void> | null = null;
    state.onMail = () => { stopped ??= svc.shutdownVisitorReplyEmailTicker(); };
    try {
      svc.startVisitorReplyEmailTicker(config);
      vi.advanceTimersByTime(60_000);
    } finally {
      vi.useRealTimers();
    }
    for (let i = 0; i < 200 && !stopped; i++) await new Promise((r) => setTimeout(r, 25));
    await stopped;
    expect(mails()).toHaveLength(1);
    expect(await q('SELECT 1 FROM public.visitor_reply_notices WHERE due_at IS NOT NULL')).toHaveLength(2);
    expect(await q('SELECT 1 FROM public.visitor_reply_notices WHERE last_sent_at IS NOT NULL')).toHaveLength(1);

    // The next backend goes on.
    state.onMail = null;
    svc.startVisitorReplyEmailTicker(config);
    expect(await svc.runVisitorReplyEmailOnce(config)).toEqual({ queued: 2 });
    await svc.shutdownVisitorReplyEmailTicker();
  });

  it('310 and 436 run a second time without a change, and their tables and functions are the server\'s alone', async () => {
    await q(`UPDATE public.email_templates SET subject = 'EDITED' WHERE slug = 'visitor_reply_notice' AND edition = 'iran' AND locale = 'fa'`);
    for (const file of [FILE, '436_visitor_reply_notice_hold.sql']) await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    const rows = await q(`SELECT edition, locale, subject FROM public.email_templates WHERE slug = 'visitor_reply_notice'`);
    // 310's own three languages; 449e adds the other visitor languages (its test: multilingualAi449e).
    expect(rows.filter((r) => ['en', 'fa', 'tr'].includes(String(r.locale)))).toHaveLength(6);
    expect(new Set(rows.map((r) => `${r.edition} ${r.locale}`)).size).toBe(rows.length);
    expect(rows.filter((r) => r.subject === 'EDITED')).toHaveLength(1);
    for (const role of ['anon', 'authenticated', 'service_role']) {
      const [can] = await q(`SELECT has_table_privilege($1, 'public.visitor_reply_notices', 'select') AS a,
        has_table_privilege($1, 'public.visitor_email_optouts', 'select') AS b,
        has_function_privilege($1, 'public.visitor_reply_notice_claim(integer)', 'execute') AS c,
        has_function_privilege($1, 'public.visitor_reply_notice_schedule(uuid, uuid, integer)', 'execute') AS d,
        has_function_privilege($1, 'public.visitor_reply_notice_take(integer, integer)', 'execute') AS e`, [role]);
      expect(Object.values(can)).toEqual(Array(5).fill(role === 'service_role'));
    }
  });
});

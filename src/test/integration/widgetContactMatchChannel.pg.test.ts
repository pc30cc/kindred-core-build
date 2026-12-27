// @vitest-environment node
/**
 * The website widget keeps to its own channel (migration 334), on a real
 * database built by the whole chain:
 *
 *   C1  ensure_active_conversation's contact match finds the contact's live
 *       widget conversations only (no channel recorded, or 'widget'), newest
 *       first; another channel's is passed over and a new one is created. The
 *       two other keys, and EXECUTE for service_role only, are as before; a
 *       second run of 334 and of 452 (which adds a fourth match, a ticket's) changes nothing;
 *   C2  an address typed in the pre-chat form is a claim: the operator with
 *       that address who then writes to platform support gets a contact of
 *       their own with it, and the visitor keeps theirs without it;
 *   C3  even when one contact carries both a visitor and a support
 *       conversation, the widget's POST /message starts a conversation of its
 *       own, and naming the support one is refused by /history.
 *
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

type Row = Record<string, unknown>;
type Next = () => void;
const state = vi.hoisted(() => ({ visitor: 'visitor-1' as string }));

vi.mock('../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (req: { query?: Row; body?: Row; _widgetWorkspaceId?: string }, _res: unknown, next: Next) => {
    const named = req.query?.workspace_id ?? req.body?.workspace_id;
    if (typeof named === 'string') req._widgetWorkspaceId = named;
    next();
  },
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: state.visitor }),
  resolveVisitorIdentity: () => ({ visitorId: state.visitor, isNew: false }),
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
  publishSupportEvent: async () => undefined,
}));
vi.mock('../../../server/services/ai-agent/platformGuards.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/ai-agent/platformGuards.js')>()),
  isAutoAnswerAllowedForWorkspace: async () => ({ allowed: false, reason: 'platform_ai_disabled' }),
}));

suite('the website widget keeps to its own channel, on a real database', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const operator = randomUUID();
  const operatorEmail = `op-${operator.slice(0, 8)}@test.local`;
  const ws = randomUUID();

  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  let resetRateLimits: () => void;
  let support: typeof import('../../../server/services/platformSupport/service.js');
  let app: express.Express;

  const contact = async (fields: Row = {}): Promise<string> => String((await one(
    `INSERT INTO public.contacts (workspace_id, name, email, metadata) VALUES ($1, $2, $3, $4::jsonb) RETURNING id`,
    [ws, fields.name ?? null, fields.email ?? null, JSON.stringify(fields.metadata ?? {})],
  )).id);
  const conversation = async (contactId: string, metadata: Row, minutesAgo: number, status = 'open'): Promise<string> => String((await one(
    `INSERT INTO public.conversations (workspace_id, contact_id, status, priority, metadata, updated_at)
     VALUES ($1, $2, $3, 'normal', $4::jsonb, now() - make_interval(mins => $5)) RETURNING id`,
    [ws, contactId, status, JSON.stringify(metadata), minutesAgo],
  )).id);
  const ensure = (args: { threadKey?: string; contactId?: string }) => one(
    `SELECT id, created, matched_by FROM public.ensure_active_conversation(
       p_workspace_id => $1, p_lock_key => 'lock', p_match_thread_key => $2, p_match_contact_id => $3, p_contact_id => $3)`,
    [ws, args.threadKey ?? null, args.contactId ?? null],
  );

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `widgetchannel_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner'), ($3, $4, 'Sara Ahmadi')`,
      [owner, `p-${owner.slice(0, 8)}@test.local`, operator, operatorEmail]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Support', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true)`, [ws]);
    await q(`INSERT INTO public.platform_support_settings (id, enabled, workspace_id) VALUES (true, true, $1)
             ON CONFLICT (id) DO UPDATE SET enabled = true, workspace_id = EXCLUDED.workspace_id`, [ws]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const security = await import('../../../server/services/widget/security.js');
    resetRateLimits = () => security.__resetWidgetRateLimitsForTests();
    support = await import('../../../server/services/platformSupport/service.js');
    const { widgetRouter } = await import('../../../server/routes/widget.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/widget', widgetRouter);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => { resetRateLimits?.(); });

  it('C1 the contact match finds the contact\'s widget conversations only', async () => {
    for (const metadata of [{}, { channel: 'widget' }]) {
      const person = await contact();
      const mine = await conversation(person, metadata, 30);
      await conversation(person, metadata, 60, 'resolved');
      await conversation(person, { channel: 'platform_support' }, 1);
      await conversation(person, { channel: 'telegram' }, 2);
      expect(await ensure({ contactId: person })).toMatchObject({ id: mine, created: false, matched_by: 'contact' });
    }

    const elsewhere = await contact();
    const theirs = [
      await conversation(elsewhere, { channel: 'platform_support' }, 1),
      await conversation(elsewhere, { channel: 'telegram', channel_thread_key: 'telegram:7' }, 2, 'resolved'),
    ];
    const fresh = await ensure({ contactId: elsewhere });
    expect(fresh).toMatchObject({ created: true, matched_by: 'created' });
    expect(theirs).not.toContain(fresh.id);
    // The channel's own key still finds its conversation.
    expect(await ensure({ threadKey: 'telegram:7' })).toMatchObject({ id: theirs[1], created: false, matched_by: 'thread_key' });
  });

  it('C1 a second run of 334 and of 452, which adds a fourth match to it, changes nothing, and EXECUTE stays with service_role', async () => {
    const definition = () => one(
      `SELECT pg_get_functiondef(oid) AS def, prosecdef, proconfig,
              has_function_privilege('service_role', oid, 'EXECUTE') AS service,
              has_function_privilege('authenticated', oid, 'EXECUTE') AS authenticated,
              has_function_privilege('anon', oid, 'EXECUTE') AS anon
         FROM pg_proc WHERE proname = 'ensure_active_conversation'`,
    );
    const before = await definition();
    expect(before).toMatchObject({ prosecdef: true, proconfig: ['search_path=public'], service: true, authenticated: false, anon: false });
    for (const file of ['334_widget_contact_match_own_channel.sql', '452_visitor_tickets.sql']) {
      await applyMigrationSql(chain.db, readFileSync(resolve(process.cwd(), 'database/migrations', file), 'utf8'));
    }
    expect(await definition()).toEqual(before);
  });

  it('C2 an address typed in the pre-chat form does not make the operator\'s support contact the visitor\'s', async () => {
    state.visitor = `visitor-${randomUUID().slice(0, 8)}`;
    const typed = await request(app).post('/api/widget/identity/prechat').send({ workspace_id: ws, name: 'Somebody', email: operatorEmail });
    expect(typed.status).toBe(200);
    const visitorContact = String(typed.body.contact_id);

    const { conversation: thread } = await support.sendMessage(config, operator, {
      body: 'about my account', clientMessageId: 'client-c2-0001', client: 'ios',
    });
    const conv = await one(`SELECT contact_id FROM public.conversations WHERE id = $1`, [thread.id]);
    expect(conv.contact_id).not.toBe(visitorContact);
    const mine = await one(`SELECT name, email, metadata FROM public.contacts WHERE id = $1`, [conv.contact_id]);
    expect(mine).toMatchObject({ name: 'Sara Ahmadi', email: operatorEmail, metadata: { platform_user_id: operator } });
    expect((mine.metadata as Row).visitor_id).toBeUndefined();
    const theirs = await one(`SELECT name, email, metadata FROM public.contacts WHERE id = $1`, [visitorContact]);
    expect(theirs).toMatchObject({ name: 'Somebody', email: null, metadata: { visitor_id: state.visitor, unverified_email: operatorEmail } });

    // The visitor's next message is a conversation of their own.
    const sent = await request(app).post('/api/widget/message').send({ workspace_id: ws, message: 'hi', client_message_id: 'cmid-c2-0001' });
    expect(sent.status).toBe(200);
    expect(sent.body.conversation_id).not.toBe(thread.id);
    expect((await request(app).get('/api/widget/history').query({ workspace_id: ws, conversation_id: thread.id })).status).toBe(403);
  });

  it('C3 a contact with both a visitor and a support conversation: the widget starts its own, and the support one is refused', async () => {
    state.visitor = `visitor-${randomUUID().slice(0, 8)}`;
    const person = await contact({ name: 'Both', metadata: { visitor_id: state.visitor, channel: 'platform_support' } });
    const thread = await conversation(person, { channel: 'platform_support' }, 1);
    const sent = await request(app).post('/api/widget/message').send({ workspace_id: ws, message: 'hi', client_message_id: 'cmid-c3-0001' });
    expect(sent.status).toBe(200);
    expect(sent.body.conversation_id).not.toBe(thread);
    expect(await q(`SELECT 1 FROM public.conversation_messages WHERE conversation_id = $1`, [thread])).toEqual([]);
    expect((await one(`SELECT contact_id FROM public.conversations WHERE id = $1`, [sent.body.conversation_id])).contact_id).toBe(person);
    expect((await request(app).get('/api/widget/history').query({ workspace_id: ws, conversation_id: thread })).status).toBe(403);
    // The next one goes on in the widget's.
    const next = await request(app).post('/api/widget/message').send({ workspace_id: ws, message: 'two', client_message_id: 'cmid-c3-0002' });
    expect(next.body.conversation_id).toBe(sent.body.conversation_id);
  });
});

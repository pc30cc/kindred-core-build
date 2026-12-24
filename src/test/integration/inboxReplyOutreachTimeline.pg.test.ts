// @vitest-environment node
/**
 * Rules of the operator's conversation routes, on a real database built by
 * the whole chain and through the real routes:
 *
 *   · a reply that is only a file is refused when the file cannot be sent
 *     (409 `attachment_unavailable`), with nothing written, shown or moved;
 *     with a text the text leaves, and the answer says the file did not;
 *   · reaching out to one visitor twice at the same moment, or while the
 *     visitor writes, makes one conversation;
 *   · the timeline is the newest events, oldest first;
 *   · a note that names a colleague tells that colleague.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  published: [] as Array<{ cid: string; type: string }>,
  pushes: [] as Array<Record<string, unknown>>,
  /** Conversations the plan has locked. */
  locked: new Set<string>(),
}));

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async (_c: unknown, _ws: string, cid: string, envelope: { type: string }) => {
    state.published.push({ cid, type: envelope.type });
    return { ok: true };
  },
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyInboundMessage: async (_c: unknown, input: Record<string, unknown>) => { state.pushes.push(input); },
  notifyHandoff: async () => undefined,
  notifyAssignment: async () => undefined,
}));
vi.mock('../../../server/services/contactChatLocks.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/contactChatLocks.js')>();
  return {
    ...real,
    conversationLockedNow: async (...args: Parameters<typeof real.conversationLockedNow>) => (state.locked.has(String(args[2]?.id ?? ''))
      ? { locked: true, state: { enabled: true, kb: null, contact: null, member: null, conversation: { limit: 30 } } as never }
      : real.conversationLockedNow(...args)),
  };
});

suite('operator replies, outreach, timeline and notes', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const ali = randomUUID();
  const bahar = randomUUID();
  const seo = randomUUID(); // no Inbox
  const ws = randomUUID();
  const other = randomUUID();
  let app: express.Express;
  const tokens: Record<string, string> = {};
  const as = (user: string) => ({ Authorization: `Bearer ${tokens[user]}` });

  const conversation = async (fields: { status?: string; assigned?: string | null } = {}) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status, assigned_to, updated_at) VALUES ($1, $2, $3::conversation_status, $4, now() - interval '1 hour')`,
      [id, ws, fields.status ?? 'open', fields.assigned ?? null]);
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at) VALUES ($1, 'contact', 'Hello', now() - interval '1 hour')`, [id]);
    return id;
  };
  const file = async (fields: { status?: string; workspace?: string } = {}) => {
    const id = randomUUID();
    const workspace = fields.workspace ?? ws;
    await q(`INSERT INTO public.conversation_attachments (id, workspace_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, uploaded_by_id, status)
             VALUES ($1, $2, 'local', $3, 'invoice.pdf', 'application/pdf', 1000, 'agent', $4, $5)`,
    [id, workspace, `workspace/${workspace}/attachments/chat/${id}`, ali, fields.status ?? 'uploaded']);
    return id;
  };
  const send = (cid: string, body: Row, user = ali) => request(app).post('/api/conversations/send-message').set(as(user))
    .send({ workspace_id: ws, conversation_id: cid, ...body });
  const rows = (cid: string) => q(`SELECT sender_type::text, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type <> 'contact' ORDER BY created_at, id`, [cid]);
  const reachOut = (user: string, session: string) => request(app).post('/api/conversations/start-from-visitor').set(as(user)).send({ workspace_id: ws, visitor_session_id: session });
  const visitorSession = async (visitor = `v-${randomUUID().slice(0, 8)}`) => {
    const id = randomUUID();
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id) VALUES ($1, $2, $3)`, [id, ws, visitor]);
    return id;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `reply_rules_${Date.now()}`);
    for (const [id, name] of [[owner, 'Olivia Owner'], [ali, 'Ali Rezaei'], [bahar, 'بهار کریمی'], [seo, 'Sara Smith']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    for (const id of [ws, other]) await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'agent'), ($1, $4, 'agent'), ($1, $5, 'seo_manager')`,
      [ws, owner, ali, bahar, seo]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true)`, [ws]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    const config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { conversationsRouter } = await import('../../../server/routes/conversations.js');
    const { conversationNotesRouter } = await import('../../../server/routes/conversationNotes.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    app.use('/api/conversations', conversationNotesRouter);
    for (const id of [owner, ali, bahar, seo]) {
      tokens[id] = (await createSession(config as never, { userId: id, email: `p-${id.slice(0, 8)}@test.local` })).token;
    }
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.conversations WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.conversation_attachments WHERE workspace_id IN ($1, $2)`, [ws, other]);
    state.published.length = 0;
    state.pushes.length = 0;
  });

  // ─── A reply that is only a file ───────────────────────────────────────

  it.each([
    ['one the janitor retired', () => file({ status: 'failed' })],
    ['one still uploading', () => file({ status: 'uploading' })],
    ['one another message already carries', () => file({ status: 'attached' })],
    ['another workspace\'s', () => file({ workspace: other })],
    ['one that does not exist', async () => randomUUID()],
  ])('a reply that is only a file it cannot send (%s): refused, and nothing changed', async (_what, attachment) => {
    const cid = await conversation({ status: 'closed' });
    const before = await one(`SELECT status::text, assigned_to, updated_at FROM public.conversations WHERE id = $1`, [cid]);
    const res = await send(cid, { body: '', attachment_id: await attachment(), client_message_id: `cm-${randomUUID()}` });
    expect(res.status).toBe(409);
    expect(res.body).toMatchObject({ code: 'attachment_unavailable' });
    // No empty message, no "Ali joined" announcing one, nothing on the wire.
    expect(await rows(cid)).toEqual([]);
    expect(state.published).toEqual([]);
    expect(await one(`SELECT status::text, assigned_to, updated_at FROM public.conversations WHERE id = $1`, [cid])).toEqual(before);
  });

  it('two replies naming one file at the same moment: one carries it, the other is refused and leaves no message', async () => {
    const cid = await conversation({ assigned: ali });
    const attachment = await file();
    const results = await Promise.all([send(cid, { attachment_id: attachment }), send(cid, { attachment_id: attachment })]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const sent = (await rows(cid)).filter((r) => r.sender_type === 'agent');
    expect(sent).toHaveLength(1);
    expect((sent[0].metadata as Row).attachment_id).toBe(attachment);
    expect(state.published.filter((p) => p.type === 'message')).toHaveLength(2); // the join line and the file
  });

  it('a file that can be sent still is, and a replay of it is the same message', async () => {
    const cid = await conversation({ assigned: ali });
    const body = { body: '', attachment_id: await file(), client_message_id: `cm-${randomUUID()}` };
    const first = await send(cid, body);
    expect(first.status).toBe(200);
    expect(first.body).toMatchObject({ duplicate: false, message: { attachment: { file_name: 'invoice.pdf' } } });
    expect(first.body.attachment_unavailable).toBeUndefined();
    const again = await send(cid, body);
    expect(again.status).toBe(200);
    expect(again.body).toMatchObject({ duplicate: true, message: { id: first.body.message.id } });
  });

  it('a text with a file it cannot send: the text leaves, and the answer says the file did not', async () => {
    const cid = await conversation({ assigned: ali });
    const res = await send(cid, { body: 'Here you are', attachment_id: await file({ status: 'failed' }) });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ ok: true, attachment_unavailable: true, message: { body: 'Here you are' } });
    const sent = (await rows(cid)).filter((r) => r.sender_type === 'agent');
    expect(sent).toHaveLength(1);
    expect((sent[0].metadata as Row).attachment_id).toBeUndefined();
    await new Promise((r) => setTimeout(r, 200));
    expect(await q(`SELECT 1 FROM public.conversation_events WHERE conversation_id = $1 AND event_type = 'attachment_added'`, [cid])).toEqual([]);
  });

  // ─── Outreach ──────────────────────────────────────────────────────────

  it('two operators reaching out to one visitor at once: one conversation, one holder', async () => {
    for (let round = 0; round < 5; round++) {
      const session = await visitorSession();
      const results = await Promise.all([ali, bahar, ali].map((user) => reachOut(user, session)));
      expect(results.map((r) => r.status)).toEqual([200, 200, 200]);
      expect(results.filter((r) => r.body.created === true)).toHaveLength(1);
      expect(new Set(results.map((r) => r.body.conversation_id)).size).toBe(1);
      const made = await q(`SELECT id, status::text, priority::text, assigned_to FROM public.conversations WHERE visitor_session_id = $1`, [session]);
      expect(made).toEqual([expect.objectContaining({ id: results[0].body.conversation_id, status: 'open', priority: 'normal' })]);
      expect([ali, bahar]).toContain(made[0].assigned_to);
    }
  });

  it('reaching out waits for the visitor\'s own first message, and continues the conversation it makes', async () => {
    const visitor = `v-${randomUUID().slice(0, 8)}`;
    const session = await visitorSession(visitor);
    // The visitor's first message is being written: the widget's own creation
    // (POST /message, ensure_active_conversation) holds the visitor's lock.
    const client = new pg.Client({ connectionString: chain.url });
    await client.connect();
    let widgets = '';
    try {
      await client.query('BEGIN');
      widgets = String((await client.query(
        `SELECT id FROM public.ensure_active_conversation(p_workspace_id => $1, p_lock_key => $2, p_visitor_session_id => $3)`,
        [ws, `visitor:${visitor}`, session],
      )).rows[0].id);
      const outreach = reachOut(ali, session).then((r) => r);
      await new Promise((r) => setTimeout(r, 400));
      await client.query('COMMIT');
      const res = await outreach;
      expect(res.body).toEqual({ ok: true, conversation_id: widgets, created: false });
    } finally {
      await client.end();
    }
    expect(await q(`SELECT id, assigned_to FROM public.conversations WHERE visitor_session_id = $1`, [session])).toEqual([{ id: widgets, assigned_to: ali }]);
  });

  it('reaching out twice at once past a chat the plan locked: one new conversation in its place, the locked one untouched', async () => {
    const visitor = `v-${randomUUID().slice(0, 8)}`;
    const session = await visitorSession(visitor);
    const old = await conversation({ status: 'resolved' });
    await q(`UPDATE public.conversations SET visitor_session_id = $2 WHERE id = $1`, [old, session]);
    const before = await one(`SELECT status::text, assigned_to, updated_at FROM public.conversations WHERE id = $1`, [old]);
    state.locked.add(old);
    // Both have read that nothing can be continued before either creates.
    const client = new pg.Client({ connectionString: chain.url });
    await client.connect();
    try {
      await client.query(`SELECT pg_advisory_lock(hashtextextended($1, 0))`, [`${ws}|visitor:${visitor}`]);
      const both = Promise.all([ali, bahar].map((user) => reachOut(user, session)));
      const waiting = `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND wait_event = 'advisory'`;
      for (let i = 0; i < 400 && (await q(waiting)).length < 2; i++) await new Promise((r) => setTimeout(r, 25));
      expect(await q(waiting)).toHaveLength(2);
      await client.query(`SELECT pg_advisory_unlock_all()`);
      const results = await both;
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect(results.filter((r) => r.body.created === true)).toHaveLength(1);
      expect(new Set(results.map((r) => r.body.conversation_id)).size).toBe(1);
      expect(results[0].body.conversation_id).not.toBe(old);
      // Once closed, that one has ended too: the next outreach starts afresh.
      await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [results[0].body.conversation_id]);
      const later = await reachOut(ali, session);
      expect(later.body.created).toBe(true);
      expect([old, results[0].body.conversation_id]).not.toContain(later.body.conversation_id);
    } finally {
      state.locked.clear();
      await client.end();
    }
    expect(await one(`SELECT status::text, assigned_to, updated_at FROM public.conversations WHERE id = $1`, [old])).toEqual(before);
  });

  // ─── Timeline ──────────────────────────────────────────────────────────

  it('a long timeline is its newest events, oldest first', async () => {
    const cid = await conversation({ assigned: ali });
    await q(`INSERT INTO public.conversation_events (conversation_id, workspace_id, event_type, actor_type, payload, created_at)
             SELECT $1, $2, 'tag_added', 'system', jsonb_build_object('tag', 't' || n), now() - interval '1 day' + make_interval(secs => n) FROM generate_series(1, 250) n`, [cid, ws]);
    const tags = async (query: Row = {}) => ((await request(app).get(`/api/conversations/${cid}/timeline`).query({ workspace_id: ws, ...query }).set(as(ali))).body.events as Row[])
      .map((e) => (e.payload as Row).tag);
    expect(await tags()).toEqual(Array.from({ length: 200 }, (_, i) => `t${i + 51}`));
    expect(await tags({ limit: 3 })).toEqual(['t248', 't249', 't250']);
    expect(await tags({ limit: 500 })).toHaveLength(250);
  });

  // ─── Notes ─────────────────────────────────────────────────────────────

  it('a note that names a colleague tells them; hidden members and people outside the workspace are never named', async () => {
    const outsider = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Omar Outside')`, [outsider, `p-${outsider.slice(0, 8)}@test.local`]);
    const cid = await conversation({ assigned: owner });
    const note = async (body: string, user = ali) => {
      state.pushes.length = 0;
      expect((await request(app).post(`/api/conversations/${cid}/notes`).set(as(user)).send({ workspace_id: ws, body })).status).toBe(200);
      for (let i = 0; i < 60 && !state.pushes.length; i++) await new Promise((r) => setTimeout(r, 25));
      expect(state.pushes).toHaveLength(1);
      expect(state.pushes[0]).toMatchObject({ eventType: 'internal_note', conversationId: cid, text: body, actorId: user });
      return state.pushes[0].mentionedUserIds;
    };
    expect(await note('Waiting for the bank')).toEqual([]);
    expect(await note('@Olivia can you check this?')).toEqual([owner]);
    expect(await note('از بهار كريمي بپرسید')).toEqual([bahar]);
    expect(await note('@Omar Outside knows')).toEqual([]);

    const [low, high] = [ali, bahar].sort();
    await q(`INSERT INTO public.workspace_member_hidden_pairs (workspace_id, user_a, user_b) VALUES ($1, $2, $3)`, [ws, low, high]);
    try {
      expect(await note('@بهار و @Olivia')).toEqual([owner]);
      expect(await note('@بهار و @Ali', owner)).toEqual(expect.arrayContaining([ali, bahar]));
    } finally {
      await q(`DELETE FROM public.workspace_member_hidden_pairs WHERE workspace_id = $1`, [ws]);
    }
  });
});

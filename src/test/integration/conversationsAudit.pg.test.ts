// @vitest-environment node
/**
 * The operator-side conversations API, on a real database built by the whole
 * chain, through the real routes, with DATABASE_MAX_ROWS at 5 so every read
 * the data layer cuts short shows with a handful of rows (audit 2026-11-04):
 *
 *   F2  `assigned_to_me` names the caller, or anyone for a supervisor only.
 *   F3  a contact's conversations are the Inbox's: staff without one get
 *       403 `inbox_not_allowed`; the last message and the count see every
 *       message.
 *   F4  "Delete all conversations" deletes all of them, their notes and
 *       timeline with them, and cancels the replies still waiting to be sent.
 *   F5  a thread's full read is its newest page; `older` pages back to the
 *       start, rows written in the same instant included.
 *   F6  the notes and the timeline keep the plan's retention lock.
 *   F7  a message never describes another workspace's file.
 *   F8  a reply with a file leaves for a messenger as one delivery, also when
 *       its first request was cut off or the database did not answer it, under
 *       a name the customer can open, and a messenger that is switched off is
 *       refused before anything is written.
 *   +   the contacts list (and its "N contacts") sees every contact.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  /** Conversation ids the plan's retention locks. */
  locked: new Set<string>(),
  /** What the database gives no answer to ("PATCH conversation_messages"). */
  unanswered: new Set<string>(),
}));

vi.mock('../../../server/db/pgFetch.js', async (orig) => {
  const real = await orig<typeof import('../../../server/db/pgFetch.js')>();
  return {
    ...real,
    createPgFetch: (...args: Parameters<typeof real.createPgFetch>) => {
      const answer = real.createPgFetch(...args);
      const answerOrNot: typeof answer = async (input, init) => {
        const { pathname } = new URL(input instanceof Request ? input.url : input);
        return state.unanswered.has(`${init?.method ?? 'GET'} ${pathname.split('/').pop()}`)
          ? Response.json({ message: 'connection terminated' }, { status: 503 })
          : answer(input, init);
      };
      return answerOrNot;
    },
  };
});

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyInboundMessage: async () => undefined,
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

suite('the operator conversations API, rows past DATABASE_MAX_ROWS (audit 2026-11-04)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const owner = randomUUID();
  const a = randomUUID(); // agent
  const b = randomUUID(); // agent
  const lead = randomUUID(); // team_lead
  const seo = randomUUID(); // seo_manager: no Inbox
  const ws = randomUUID();
  const other = randomUUID(); // another workspace
  const otherOwner = randomUUID();

  let app: express.Express;
  const tokens: Record<string, string> = {};
  const as = (user: string) => ({ Authorization: `Bearer ${tokens[user]}` });

  const conversation = async (fields: { assigned?: string | null; contact?: string | null; workspace?: string } = {}) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status, assigned_to, contact_id)
             VALUES ($1, $2, 'open', $3, $4)`, [id, fields.workspace ?? ws, fields.assigned ?? null, fields.contact ?? null]);
    return id;
  };
  /** `n` messages, one second apart, the last one newest; returns their bodies in order. */
  const messages = async (cid: string, n: number, sender = 'contact') => {
    const bodies: string[] = [];
    for (let i = 0; i < n; i++) {
      const body = `m${String(i).padStart(3, '0')}`;
      bodies.push(body);
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at)
               VALUES ($1, $2, $3, now() - make_interval(secs => $4))`, [cid, sender, body, n - i]);
    }
    return bodies;
  };

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `conv_audit_${Date.now()}`);
    for (const [id, name] of [[owner, 'Owner'], [a, 'Ali'], [b, 'Bahar'], [lead, 'Leila'], [seo, 'Seo'], [otherOwner, 'Other']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [other, `ws-${other.slice(0, 8)}`, otherOwner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES
               ($1, $2, 'owner'), ($1, $3, 'agent'), ($1, $4, 'agent'), ($1, $5, 'team_lead'), ($1, $6, 'seo_manager')`,
    [ws, owner, a, b, lead, seo]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [other, otherOwner]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      DATABASE_MAX_ROWS: '5',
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
    const { contactsRouter } = await import('../../../server/routes/contacts.js');
    const { conversationAttachmentsRouter } = await import('../../../server/routes/conversationAttachments.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    app.use('/api/conversations', conversationNotesRouter);
    app.use('/api/contacts', contactsRouter);
    app.use('/api/conversation-attachments', conversationAttachmentsRouter);
    for (const id of [owner, a, b, lead, seo, otherOwner]) {
      tokens[id] = (await createSession(config as never, { userId: id, email: `p-${id.slice(0, 8)}@test.local` })).token;
    }
  }, 600_000);

  afterAll(async () => {
    delete process.env.DATABASE_MAX_ROWS;
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    state.locked.clear();
    await q(`DELETE FROM public.conversations WHERE workspace_id IN ($1, $2)`, [ws, other]);
    await q(`DELETE FROM public.conversation_notes WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.conversation_events WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.contacts WHERE workspace_id = $1`, [ws]);
  });

  it('F2 assigned_to_me: the caller\'s own id, or anyone\'s for a supervisor; an agent naming a colleague is refused', async () => {
    const bahars = await conversation({ assigned: b });
    const alis = await conversation({ assigned: a });
    const list = (user: string, id: string) => request(app).get(`/api/conversations?workspace_id=${ws}&assigned_to_me=${id}`).set(as(user));

    const peek = await list(a, b);
    expect(peek.status).toBe(403);
    expect(peek.body).toEqual({ error: 'assignment_scope_not_allowed' });

    const mine = await list(a, a);
    expect(mine.status).toBe(200);
    expect((mine.body.conversations as Row[]).map((r) => r.id)).toEqual([alis]);

    for (const sup of [lead, owner]) {
      const res = await list(sup, b);
      expect(res.status).toBe(200);
      expect((res.body.conversations as Row[]).map((r) => r.id)).toEqual([bahars]);
    }
  });

  it('F3 a contact\'s conversations: 403 inbox_not_allowed without the Inbox; the last message and count read every message', async () => {
    const contact = String((await one(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'Sara') RETURNING id`, [ws])).id);
    const cid = await conversation({ contact });
    const bodies = await messages(cid, 8);

    const refused = await request(app).get(`/api/contacts/${contact}/conversations`).set(as(seo));
    expect(refused.status).toBe(403);
    expect(refused.body).toEqual({ error: 'inbox_not_allowed' });

    const res = await request(app).get(`/api/contacts/${contact}/conversations`).set(as(a));
    expect(res.status).toBe(200);
    const [row] = res.body.conversations as Row[];
    expect(row.message_count).toBe(8);
    expect(row.last_message_body).toBe(bodies[7]);
    // The contact itself stays readable to every member.
    expect((await request(app).get(`/api/contacts/${contact}`).set(as(seo))).status).toBe(200);
  });

  it('the contacts list (and its total) sees every contact', async () => {
    for (let i = 0; i < 12; i++) await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, $2)`, [ws, `c${i}`]);
    const res = await request(app).get(`/api/contacts?workspace_id=${ws}`).set(as(a));
    expect(res.status).toBe(200);
    expect(res.body.contacts).toHaveLength(12);
    expect(new Set((res.body.contacts as Row[]).map((c) => c.id)).size).toBe(12);
  });

  it('F4 delete all: every conversation, with its notes and timeline; pending channel replies cancelled; another workspace untouched', async () => {
    const cids: string[] = [];
    for (let i = 0; i < 12; i++) {
      const cid = await conversation();
      cids.push(cid);
      await messages(cid, 2);
      await q(`INSERT INTO public.conversation_notes (workspace_id, conversation_id, author_id, body) VALUES ($1, $2, $3, 'note')`, [ws, cid, a]);
      await q(`INSERT INTO public.conversation_events (workspace_id, conversation_id, event_type, actor_type) VALUES ($1, $2, 'created', 'system')`, [ws, cid]);
    }
    const job = String((await one(`INSERT INTO public.channel_jobs (provider, job_type, workspace_id, payload)
      VALUES ('telegram', 'telegram_outbound_message', $1, jsonb_build_object('conversation_id', $2::text, 'message_id', gen_random_uuid()::text))
      RETURNING id`, [ws, cids[11]])).id);
    const kept = await conversation({ workspace: other });

    // Not for an agent.
    expect((await request(app).delete('/api/conversations').set(as(a)).send({ workspace_id: ws })).status).toBe(403);

    const res = await request(app).delete('/api/conversations').set(as(owner)).send({ workspace_id: ws });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 12 });
    expect(await q(`SELECT 1 FROM public.conversations WHERE workspace_id = $1`, [ws])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM public.conversation_messages WHERE conversation_id = ANY($1::uuid[])`, [cids])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM public.conversation_notes WHERE workspace_id = $1`, [ws])).toHaveLength(0);
    expect(await q(`SELECT 1 FROM public.conversation_events WHERE workspace_id = $1`, [ws])).toHaveLength(0);
    expect(await one(`SELECT status, last_error FROM public.channel_jobs WHERE id = $1`, [job])).toEqual({ status: 'cancelled', last_error: 'conversation_deleted' });
    expect(await q(`SELECT 1 FROM public.conversations WHERE id = $1`, [kept])).toHaveLength(1);

    // Nothing left: 0, not an error.
    expect((await request(app).delete('/api/conversations').set(as(owner)).send({ workspace_id: ws })).body).toEqual({ deleted: 0 });
  });

  it('F5 a long thread\'s full read is its newest page, and `older` pages back to the start (rows of one instant included)', async () => {
    const cid = await conversation();
    const bodies = await messages(cid, 6);
    // Three rows written in the same instant, the newest of the thread.
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body)
             SELECT $1, 'contact', 'same' || g FROM generate_series(1, 3) g`, [cid]);
    const all = [...bodies, 'same1', 'same2', 'same3'];

    const seen: string[] = [];
    let path = `/api/conversations/${cid}/messages`;
    for (let i = 0; i < 5; i++) {
      const res = await request(app).get(path).set(as(a));
      expect(res.status).toBe(200);
      const page = (res.body.messages as Row[]).map((m) => String(m.body));
      expect(page.length).toBeLessThanOrEqual(5);
      seen.unshift(...page);
      if (i === 0) {
        // The newest five, in thread order (the three of one instant in id order).
        expect(page.slice(0, 2)).toEqual([bodies[4], bodies[5]]);
        expect(new Set(page.slice(2))).toEqual(new Set(['same1', 'same2', 'same3']));
        expect(res.body.sync.mode).toBe('full');
      }
      const older = res.body.older as { before: string; before_id: string } | null;
      if (!older) break;
      path = `/api/conversations/${cid}/messages?before=${encodeURIComponent(older.before)}&before_id=${older.before_id}`;
    }
    expect(seen).toHaveLength(all.length);
    expect(new Set(seen)).toEqual(new Set(all));
    expect(seen.slice(0, 6)).toEqual(bodies);

    expect((await request(app).get(`/api/conversations/${cid}/messages?before=yesterday&before_id=x`).set(as(a))).status).toBe(400);
  });

  it('F5 `limit` makes a page smaller, for the newest page and older ones alike; without it a page is THREAD_PAGE (capped here at 5)', async () => {
    const cid = await conversation();
    const bodies = await messages(cid, 7);
    const seen: string[] = [];
    let path = `/api/conversations/${cid}/messages?limit=2`;
    for (let i = 0; i < 6; i++) {
      const res = await request(app).get(path).set(as(a));
      expect(res.status).toBe(200);
      const page = (res.body.messages as Row[]).map((m) => String(m.body));
      expect(page.length).toBeLessThanOrEqual(2);
      seen.unshift(...page);
      const older = res.body.older as { before: string; before_id: string } | null;
      if (!older) break;
      path = `/api/conversations/${cid}/messages?limit=2&before=${encodeURIComponent(older.before)}&before_id=${older.before_id}`;
    }
    expect(seen).toEqual(bodies);
    // No limit: the page is the cap's (DATABASE_MAX_ROWS is 5 here; 1000 in production).
    expect(((await request(app).get(`/api/conversations/${cid}/messages`).set(as(a))).body.messages as Row[]).length).toBe(5);
    for (const bad of ['0', '1001', '-1', 'x', '2.5']) {
      expect((await request(app).get(`/api/conversations/${cid}/messages?limit=${bad}`).set(as(a))).status, bad).toBe(400);
    }
  });

  it('F6 the notes (list, add, edit) and the timeline of a chat the plan locked: 403 conversation_locked; deleting a note stays allowed', async () => {
    const cid = await conversation();
    const note = String((await one(`INSERT INTO public.conversation_notes (workspace_id, conversation_id, author_id, body) VALUES ($1, $2, $3, 'before') RETURNING id`, [ws, cid, a])).id);
    state.locked.add(cid);
    for (const res of [
      await request(app).get(`/api/conversations/${cid}/notes?workspace_id=${ws}`).set(as(a)),
      await request(app).post(`/api/conversations/${cid}/notes`).set(as(a)).send({ workspace_id: ws, body: 'new' }),
      await request(app).patch(`/api/conversations/${cid}/notes/${note}`).set(as(a)).send({ workspace_id: ws, body: 'edited' }),
      await request(app).get(`/api/conversations/${cid}/timeline?workspace_id=${ws}`).set(as(a)),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.error).toBe('conversation_locked');
    }
    expect(await q(`SELECT body FROM public.conversation_notes WHERE conversation_id = $1`, [cid])).toEqual([{ body: 'before' }]);
    expect((await request(app).delete(`/api/conversations/${cid}/notes/${note}?workspace_id=${ws}`).set(as(a))).status).toBe(200);

    state.locked.clear();
    expect((await request(app).get(`/api/conversations/${cid}/notes?workspace_id=${ws}`).set(as(a))).status).toBe(200);
    expect((await request(app).get(`/api/conversations/${cid}/timeline?workspace_id=${ws}`).set(as(a))).status).toBe(200);
  });

  it('F7 another workspace\'s file: not kept on the message sent, never described by the thread or the list', async () => {
    const theirs = randomUUID();
    await q(`INSERT INTO public.conversation_attachments (id, workspace_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, status)
             VALUES ($1, $2, 'local', $3, 'secret-contract.pdf', 'application/pdf', 4242, 'agent', 'uploaded')`,
    [theirs, other, `workspace/${other}/attachments/${theirs}`]);
    const cid = await conversation({ assigned: a });

    const sent = await request(app).post('/api/conversations/send-message').set(as(a))
      .send({ workspace_id: ws, conversation_id: cid, body: 'see file', attachment_id: theirs });
    expect(sent.status).toBe(200);
    const stored = await one(`SELECT metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]);
    expect((stored.metadata as Row).attachment_id).toBeUndefined();
    // Their file is still theirs, unbound.
    expect(await one(`SELECT status, message_id FROM public.conversation_attachments WHERE id = $1`, [theirs])).toEqual({ status: 'uploaded', message_id: null });

    // A row that names it anyway (written before this fix): nothing of it is read back.
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata)
             VALUES ($1, 'agent', $2, '', jsonb_build_object('attachment_id', $3::text))`, [cid, a, theirs]);
    const thread = await request(app).get(`/api/conversations/${cid}/messages`).set(as(a));
    expect(thread.status).toBe(200);
    expect(JSON.stringify(thread.body)).not.toContain('secret-contract.pdf');
    for (const m of thread.body.messages as Row[]) expect(m.attachments).toBeUndefined();
    const list = await request(app).get(`/api/conversations?workspace_id=${ws}`).set(as(a));
    const row = (list.body.conversations as Row[]).find((r) => r.id === cid)!;
    expect(JSON.stringify(row)).not.toContain('application/pdf');
  });

  /** A connected bot, and a chat of it. */
  const messenger = async (provider: string, account: string) => {
    const installation = String((await one(
      `INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id, installed_by) VALUES ($1, $2, $3) RETURNING id`, [ws, provider, owner])).id);
    const integration = String((await one(
      `INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, external_account_id, status)
       VALUES ($1, $2, $3, $4, $5, 'connected') RETURNING id`, [ws, installation, provider, randomUUID(), account])).id);
    const cid = await conversation({ assigned: a });
    await q(`UPDATE public.conversations SET metadata = $2 WHERE id = $1`, [
      cid, JSON.stringify({ channel: provider, channel_integration_id: integration, channel_chat_id: '55' }),
    ]);
    const send = (body: Row) => request(app).post('/api/conversations/send-message').set(as(a)).send({ workspace_id: ws, conversation_id: cid, ...body });
    const deliveries = () => q(`SELECT job_type, status, payload->>'text' AS text, jsonb_array_length(payload->'attachments') AS files
                                FROM public.channel_jobs WHERE integration_id = $1 ORDER BY created_at`, [integration]);
    const upload = async () => {
      const file = randomUUID();
      await q(`INSERT INTO public.conversation_attachments (id, workspace_id, conversation_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, uploaded_by_id, status)
               VALUES ($1, $2, $3, 'local', $4, 'invoice.pdf', 'application/pdf', 10, 'agent', $5, 'uploaded')`,
      [file, ws, cid, `workspace/${ws}/attachments/${file}`, a]);
      return file;
    };
    return { installation, cid, send, deliveries, upload };
  };

  it('F8 a reply with a file is one delivery to a messenger, its text the caption; switched off, nothing is written', async () => {
    const { installation, cid, send, deliveries, upload } = await messenger('telegram', '700');
    const file = await upload();
    expect((await send({ body: 'Your invoice', attachment_id: file })).status).toBe(200);
    expect(await deliveries()).toEqual([{ job_type: 'telegram_outbound_media', status: 'pending', text: 'Your invoice', files: 1 }]);
    const { metadata } = await one(`SELECT metadata FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]);
    // Held back only until its file was bound: it counts as the team's answer.
    expect(metadata).toMatchObject({ attachment_id: file });
    expect(metadata).not.toHaveProperty('channel_delivery_skip');

    // A file that is not there: the words do not go without it, and the message says so.
    expect((await send({ body: 'See the file', attachment_id: randomUUID() })).body).toMatchObject({
      delivery: { accepted: false }, message: { body: 'See the file', metadata: { channel_delivery: 'failed', channel_delivery_error: 'attachment_fetch_failed' } },
    });
    expect(await deliveries()).toHaveLength(1);

    const { setInstallationStatus } = await import('../../../server/services/plugins/state.js');
    await setInstallationStatus((await import('../../../server/config.js')).loadConfig(), installation, 'disabled');
    const refused = await send({ body: 'Are you there?' });
    expect([refused.status, refused.body]).toEqual([403, { error: 'plugin_paused' }]);
    expect((await one(`SELECT count(*)::int AS n FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid])).n).toBe(2);
    expect(await deliveries()).toHaveLength(1);
  });

  it('F8 a reply with a file whose request was cut off is finished by the panel\'s next try, once', async () => {
    const { cid, send, deliveries, upload } = await messenger('bale', '701');
    /** What a request that stopped after writing the message left behind. */
    const cutOff = async (key: string, file: string, metadata: Row) => q(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata) VALUES ($1, 'agent', $2, $3, $4)`,
      [cid, a, key, JSON.stringify({ source: 'inbox', client_message_id: key, attachment_id: file, ...metadata })]);
    const again = async (key: string, file: string) => (await send({ body: key, attachment_id: file, client_message_id: key, post_send_action: 'resolve' })).body as Row;
    const stored = async (key: string) => (await one(`SELECT metadata FROM public.conversation_messages WHERE metadata->>'client_message_id' = $1`, [key])).metadata as Row;

    // Before the file was bound: the message still waits for it.
    const first = await upload();
    await cutOff('Your invoice', first, { channel_delivery_skip: 'true' });
    expect(await deliveries()).toEqual([]);
    expect(await again('Your invoice', first)).toMatchObject({ duplicate: true, delivery: { accepted: true, result: 'enqueued' } });
    expect(await stored('Your invoice')).toMatchObject({ attachment_id: first });
    expect(await stored('Your invoice')).not.toHaveProperty('channel_delivery_skip');
    expect(await one(`SELECT status, message_id IS NOT NULL AS bound FROM public.conversation_attachments WHERE id = $1`, [first])).toEqual({ status: 'attached', bound: true });
    // And once more, for a panel that heard neither answer.
    expect(await again('Your invoice', first)).toMatchObject({ duplicate: true, delivery: { accepted: true, result: 'already_enqueued' } });
    expect(await deliveries()).toEqual([{ job_type: 'bale_outbound_media', status: 'pending', text: 'Your invoice', files: 1 }]);

    // After it: the file is bound, and only its delivery is missing.
    const second = await upload();
    await cutOff('The contract', second, { channel_delivery_skip: 'true' });
    await q(`UPDATE public.conversation_messages SET metadata = metadata - 'channel_delivery_skip' WHERE metadata->>'client_message_id' = 'The contract'`);
    await q(`UPDATE public.conversation_attachments SET status = 'attached',
               message_id = (SELECT id FROM public.conversation_messages WHERE metadata->>'client_message_id' = 'The contract') WHERE id = $1`, [second]);
    expect(await again('The contract', second)).toMatchObject({ delivery: { accepted: true, result: 'enqueued' } });
    expect((await deliveries()).map((job) => [job.text, job.files])).toEqual([['Your invoice', 1], ['The contract', 1]]);

    // One that is known not to have gone is neither sent now nor called sent.
    const third = await upload();
    await cutOff('The offer', third, { channel_delivery_skip: 'true', channel_delivery: 'failed' });
    await q(`UPDATE public.conversations SET status = 'open' WHERE id = $1`, [cid]);
    expect(await again('The offer', third)).toMatchObject({ duplicate: true, delivery: { accepted: false }, post_send: { changed: false } });
    expect(await deliveries()).toHaveLength(2);
    expect((await one(`SELECT status FROM public.conversations WHERE id = $1`, [cid])).status).toBe('open');
  });

  it('F8 two requests for one reply with a file make one delivery, and what the messenger said of it stays', async () => {
    const { send, deliveries, upload } = await messenger('whatsapp', '702');
    const file = await upload();
    const body = { body: 'Both at once', attachment_id: file, client_message_id: 'both-at-once' };
    const answers = await Promise.all([send(body), send(body), send(body)]);
    expect(answers.map((answer) => [answer.status, (answer.body as { delivery: Row }).delivery.accepted])).toEqual([[200, true], [200, true], [200, true]]);
    expect(await deliveries()).toEqual([{ job_type: 'whatsapp_outbound_media', status: 'pending', text: 'Both at once', files: 1 }]);
    await q(`UPDATE public.conversation_messages SET metadata = metadata || '{"channel_delivery": "sent"}' WHERE metadata->>'client_message_id' = 'both-at-once'`);
    await send(body);
    const { metadata } = await one(`SELECT metadata FROM public.conversation_messages WHERE metadata->>'client_message_id' = 'both-at-once'`);
    expect(metadata).toMatchObject({ attachment_id: file, channel_delivery: 'sent' });
  });

  it('F8 a reply with a file is not called sent where the database does not answer, and the next try sends it, once', async () => {
    const { cid, send, deliveries, upload } = await messenger('instagram', '703');
    const calls = ['PATCH conversation_attachments', 'PATCH conversation_messages', 'POST channel_jobs'];
    for (const call of calls) {
      await q(`UPDATE public.conversations SET status = 'closed', assigned_to = NULL WHERE id = $1`, [cid]);
      const body = { body: call, attachment_id: await upload(), client_message_id: call };
      state.unanswered.add(call);
      expect((await send(body)).status, call).toBe(500);
      state.unanswered.clear();
      // It sends the reply, so it is the one that shows it to the colleagues.
      expect((await send(body)).body, call).toMatchObject({ duplicate: true, delivery: { accepted: true, result: 'enqueued' }, realtime: { published: true } });
      expect((await send(body)).body, call).toMatchObject({ duplicate: true, delivery: { accepted: true, result: 'already_enqueued' }, realtime: { published: false } });
      // What the first request did not come to is done too.
      expect(await one(`SELECT status, assigned_to FROM public.conversations WHERE id = $1`, [cid]), call).toEqual({ status: 'open', assigned_to: a });
    }
    expect(await deliveries()).toEqual(calls.map((text) => ({ job_type: 'instagram_outbound_media', status: 'pending', text, files: 1 })));
  });

  it('F8 a file alone that is gone or another message\'s is refused, and a message keeps its file', async () => {
    const { send, deliveries, upload } = await messenger('x', '704');
    const used = await upload();
    await send({ body: 'Your invoice', attachment_id: used });
    // What the team chat leaves behind a colleague's file.
    const colleagues = await upload();
    await q(`UPDATE public.conversation_attachments SET status = 'attached' WHERE id = $1`, [colleagues]);
    for (const file of [randomUUID(), used, colleagues]) {
      const body = { attachment_id: file, client_message_id: `alone-${file}` };
      // A file alone is nothing without it: refused before anything is written, and the message box keeps it.
      for (const res of [await send(body), await send(body)]) {
        expect([res.status, res.body.code]).toEqual([409, 'attachment_unavailable']);
      }
      expect(await q(`SELECT id FROM public.conversation_messages WHERE metadata->>'client_message_id' = $1`, [body.client_message_id])).toEqual([]);
    }
    expect(await deliveries()).toHaveLength(1);

    // One that only waited in the message box over the weekend is still there: the janitor's mark is not the end of it.
    const [waited, broken] = [await upload(), await upload()];
    await q(`UPDATE public.conversation_attachments SET created_at = now() - interval '3 days' WHERE id = $1`, [waited]);
    await q(`UPDATE public.conversation_attachments SET status = 'failed', error_message = 'Upload failed' WHERE id = $1`, [broken]);
    const { sweepAttachments } = await import('../../../server/services/attachmentJanitor.js');
    await sweepAttachments((await import('../../../server/config.js')).loadConfig());
    const mark = () => one(`SELECT status, error_message FROM public.conversation_attachments WHERE id = $1`, [waited]);
    expect(await mark()).toEqual({ status: 'failed', error_message: 'orphan: never attached to a message' });
    expect((await send({ body: 'After the weekend', attachment_id: waited })).body).toMatchObject({ delivery: { accepted: true } });
    expect(await mark()).toEqual({ status: 'attached', error_message: null });
    expect((await send({ body: 'Never uploaded', attachment_id: broken })).body).toMatchObject({ delivery: { accepted: false } });
    expect((await deliveries()).map((job) => [job.text, job.files])).toEqual([['Your invoice', 1], ['After the weekend', 1]]);

    const picked = await upload();
    const remove = (file: string) => request(app).delete(`/api/conversation-attachments/${file}`).query({ workspace_id: ws }).set(as(a));
    expect([(await remove(used)).status, (await remove(picked)).status]).toEqual([409, 200]);
    expect(await q(`SELECT id FROM public.conversation_attachments WHERE id = ANY($1)`, [[used, picked]])).toEqual([{ id: used }]);
  });

  it('F8 a file stays with its reply to a website visitor, also when the first request was cut off before it was bound', async () => {
    const cid = await conversation({ assigned: a });
    const file = randomUUID();
    await q(`INSERT INTO public.conversation_attachments (id, workspace_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, uploaded_by_id, status)
             VALUES ($1, $2, 'local', $3, 'invoice.pdf', 'application/pdf', 10, 'agent', $4, 'uploaded')`, [file, ws, `workspace/${ws}/attachments/${file}`, a]);
    await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata) VALUES ($1, 'agent', $2, 'Your invoice', $3)`,
      [cid, a, JSON.stringify({ source: 'inbox', client_message_id: 'cut-off-invoice', attachment_id: file })]);
    const again = await request(app).post('/api/conversations/send-message').set(as(a))
      .send({ workspace_id: ws, conversation_id: cid, body: 'Your invoice', attachment_id: file, client_message_id: 'cut-off-invoice' });
    expect(again.body).toMatchObject({ duplicate: true, delivery: { accepted: true } });
    expect(await one(`SELECT status, message_id FROM public.conversation_attachments WHERE id = $1`, [file])).toEqual({ status: 'attached', message_id: again.body.message.id });
  });

  it('F8 a file keeps its extension whatever language its name is in', async () => {
    const named = async (file_name: string, mime_type = 'application/pdf') => {
      const reserved = await request(app).post('/api/conversation-attachments/init').set(as(a)).send({ workspace_id: ws, file_name, mime_type, size_bytes: 10 });
      expect(reserved.status, JSON.stringify(reserved.body)).toBe(200);
      return reserved.body.file_name as string;
    };
    // The name people see is the one they gave (attachmentFileName.ts); only the storage key is ASCII.
    expect(await named('فاکتور.pdf')).toBe('فاکتور.pdf');
    expect(await named('قرارداد 12.pdf')).toBe('قرارداد 12.pdf');
    expect(await named('Invoice 2026 (final).pdf')).toBe('Invoice 2026 (final).pdf');
    expect(await named('عکس', 'image/jpeg')).toBe('عکس.jpg');
    expect(await named('scan', 'image/png')).toBe('scan.png');
    expect(await named(`${'long '.repeat(40)}.pdf`)).toMatch(/^[\w .-]{1,76}\.pdf$/);
    expect(await named('../../etc/passwd')).toBe('etc_passwd.pdf');
  });
});

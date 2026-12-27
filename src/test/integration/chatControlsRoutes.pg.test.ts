// @vitest-environment node
/**
 * "End chat" and the printout (migration 465; docs/visitor-widget/P6.md §5)
 * through the real widget and Inbox routes, on a database built by the whole
 * chain, with the data layer production runs on:
 *
 *   - the end: once, from two tabs and beside an operator, whoever comes
 *     first; what the visitor, their other tabs, the Inbox and the reports
 *     are told; one question for a rating per end;
 *   - what comes after it: "Resolve" changes nothing, a reply or "Reopen"
 *     brings it back, the inactivity close and its grace never do, the next
 *     message starts a new conversation, an AI answer on its way is dropped;
 *   - who may not: another visitor, workspace or channel, platform support,
 *     a plan or a workspace without it; and what cannot be known is no "no";
 *   - the printout: what the thread shows, field by field, and nothing of
 *     what a row holds besides.
 *
 * The visitor is a signed one, the operator has a real session. Realtime and
 * push are caught, not sent. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import request from 'supertest';
import { conversationEndOf } from '../../../shared/inactivityClose';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const live = vi.hoisted(() => ({
  operators: [] as Array<Record<string, unknown>>,
  thread: [] as Array<{ cid: string; envelope: Record<string, unknown> }>,
}));
vi.mock('../../../server/services/realtime/publish.js', async (original) => ({
  ...(await original<object>()),
  publishOperatorEvent: async (_c: unknown, event: Record<string, unknown>) => { live.operators.push(event); },
  publishConversationEvent: async (_c: unknown, _ws: string, cid: string, envelope: Record<string, unknown>) => { live.thread.push({ cid, envelope }); return { ok: true }; },
}));
vi.mock('../../../server/services/push/index.js', async (original) => ({
  ...(await original<object>()), notifyInboundMessage: async () => undefined, notifyAssignment: async () => undefined, notifyHandoff: async () => undefined,
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const ORIGIN = 'https://shop.example';
const CLOSED = 'The conversation was closed';
const DISABLED = { error: 'end_chat_disabled', code: 'END_CHAT_DISABLED' };
const UNAVAILABLE = { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' };
const NOT_THEIRS = { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' };
type Answer = { status: number; body: Row; headers: Record<string, string> };

suite('the visitor\'s chat controls, by the routes (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let other: string;
  let token: (workspace: string) => string;
  let credential: (visitor: string, workspace: string) => string;
  let forget: () => void;
  let address = '45.33.40.1';
  let tests = 0;
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);
  const one = async (sql: string, params: unknown[] = []) => (await q(sql, params))[0];

  /** What `ok` waits for is written after the answer: up to about four seconds. */
  async function until<T>(read: () => Promise<T> | T, ok: (value: T) => boolean): Promise<T> {
    let value = await read();
    for (let i = 0; i < 80 && !ok(value); i += 1) { await new Promise((r) => setTimeout(r, 50)); value = await read(); }
    return value;
  }

  interface Chat { visitor: string; contact: string; session: string; id: string; ws: string }
  /** A signed visitor of the widget with a conversation of their own. */
  async function newChat(over: { status?: string; metadata?: Row; ws?: string; assigned?: string | null; email?: string } = {}): Promise<Chat> {
    const at = over.ws ?? ws;
    const [visitor, contact, session, id] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    await q(`INSERT INTO public.contacts (id, workspace_id, name, email, metadata) VALUES ($1, $2, 'Visitor', $3, $4)`, [contact, at, over.email ?? null, JSON.stringify({ visitor_id: visitor })]);
    await q(`INSERT INTO public.visitor_sessions (id, workspace_id, visitor_id, contact_id, current_page) VALUES ($1, $2, $3, $4, 'https://shop.example/private-basket')`, [session, at, visitor, contact]);
    await q(`INSERT INTO public.conversations (id, workspace_id, status, contact_id, visitor_session_id, assigned_to, metadata) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, at, over.status ?? 'open', contact, session, over.assigned ?? null, JSON.stringify({ visitor_id: visitor, ...over.metadata })]);
    return { visitor, contact, session, id, ws: at };
  }
  const says = async (chat: Pick<Chat, 'id'>, who: 'contact' | 'agent' | 'ai' | 'bot' | 'system', body: string, metadata: Row = {}, ago = '1 minute') => String((await one(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, metadata, created_at) VALUES ($1, $2::sender_type, $3, $4, $5, now() - $6::interval) RETURNING id`,
    [chat.id, who, who === 'agent' ? world.owner : null, body, JSON.stringify(metadata), ago])).id);
  /** One that a person answered, which is what most of the cases need. */
  async function answered(over: Parameters<typeof newChat>[0] = {}): Promise<Chat> {
    const chat = await newChat({ assigned: world.owner, ...over });
    await says(chat, 'contact', 'Where is my order?', {}, '3 minutes');
    await says(chat, 'agent', 'It left today.', {}, '2 minutes');
    return chat;
  }

  const visit = (method: 'get' | 'post', path: string, opts: { visitor?: string | null; ws?: string; body?: Row }) => {
    const at = opts.ws ?? ws;
    let r = request(world.app)[method](`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', token(at)).set('X-Forwarded-For', address);
    if (opts.visitor) r = r.set('x-widget-visitor', credential(opts.visitor, at));
    return (opts.body ? r.send(opts.body) : r) as unknown as Promise<Answer>;
  };
  const end = (chat: Chat, over: { visitor?: string | null; ws?: string; body?: Row } = {}) =>
    visit('post', `/conversations/${chat.id}/close`, { visitor: chat.visitor, ws: chat.ws, body: { workspace_id: chat.ws }, ...over });
  const print = (chat: Chat, over: { visitor?: string | null; ws?: string; query?: string } = {}) =>
    visit('get', `/conversations/${chat.id}/export?workspace_id=${over.query ?? chat.ws}`, { visitor: chat.visitor, ws: chat.ws, ...over });
  const write = (chat: Pick<Chat, 'visitor' | 'ws'>, message: string, conversation?: string) =>
    visit('post', '/message', { visitor: chat.visitor, ws: chat.ws, body: { workspace_id: chat.ws, message, client_message_id: randomUUID(), ...(conversation ? { conversation_id: conversation } : {}) } });
  const csat = async (chat: Chat) => (await visit('get', `/conversations/${chat.id}/csat?workspace_id=${chat.ws}`, { visitor: chat.visitor, ws: chat.ws })).body;
  const rate = (chat: Chat, closed_id: unknown, rating: number) =>
    visit('post', `/conversations/${chat.id}/csat`, { visitor: chat.visitor, ws: chat.ws, body: { workspace_id: chat.ws, closed_id, rating } });
  const operator = (chat: Chat, patch: Row) => world.send('patch', `/api/conversations/${chat.id}`, { workspace_id: chat.ws, ...patch }) as unknown as Promise<Answer>;
  const reply = (chat: Chat, body: string) => world.post('/api/conversations/send-message', { workspace_id: chat.ws, conversation_id: chat.id, body, client_message_id: randomUUID() });

  const read = async (chat: Chat) => await one(`SELECT status::text, assigned_to, metadata FROM public.conversations WHERE id = $1`, [chat.id]) as { status: string; assigned_to: string | null; metadata: Row };
  const lines = (chat: Chat) => q(`SELECT id, body, metadata FROM public.conversation_messages WHERE conversation_id = $1 AND metadata->>'kind' = 'conversation_closed' ORDER BY created_at, id`, [chat.id]);
  const timeline = (chat: Chat) => q(`SELECT event_type, actor_type, payload->>'to' AS to, payload->>'reason' AS reason FROM public.conversation_events WHERE conversation_id = $1 AND event_type IN ('resolved', 'reopened', 'status_changed') ORDER BY created_at, id`, [chat.id]);
  const audits = (chat: Chat) => q(`SELECT new_value FROM public.audit_logs WHERE entity_id = $1 AND action = 'conversation.status_changed'`, [chat.id]);
  const toldInbox = (chat: Chat) => live.operators.filter((e) => e.conversation_id === chat.id);
  const toldThread = (chat: Chat) => live.thread.filter((e) => e.cid === chat.id).map((e) => e.envelope.payload as Row);

  /** Runs them one after the other in front of the conversation's row, which another transaction holds: each waits in its turn, and the first one there is served first. */
  async function inLine(chat: Chat, runs: Array<() => PromiseLike<Answer>>): Promise<Answer[]> {
    const holder = new pg.Client({ connectionString: world.base.url });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM public.conversations WHERE id = $1 FOR UPDATE', [chat.id]);
      const waiting = () => one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      const answers: Array<Promise<Answer>> = [];
      for (const run of runs) {
        // (supertest sends when it is asked for its answer.)
        answers.push(Promise.resolve(run()).then((r) => r));
        expect(await until(async () => Number((await waiting()).n), (n) => n >= answers.length)).toBe(answers.length);
      }
      await holder.query('COMMIT');
      return await Promise.all(answers);
    } finally { await holder.end(); }
  }

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'p6_chat_controls');
    ws = world.ws;
    other = randomUUID();
    await q(`UPDATE public.profiles SET full_name = 'Sara' WHERE id = $1`, [world.owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [other, `other-${other.slice(0, 8)}`, world.owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner') ON CONFLICT DO NOTHING`, [other, world.owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [other]);
    await q(`INSERT INTO public.widget_prechat_settings (workspace_id, ask_name, ask_email, ask_phone, require_name, require_email, prechat_timing)
      SELECT id, false, false, false, false, false, 'never' FROM unnest($1::uuid[]) id
      ON CONFLICT (workspace_id) DO UPDATE SET require_name = false, require_email = false, prechat_timing = 'never'`, [[ws, other]]);

    const { widgetRouter } = await import('../../../server/routes/widget.js');
    const { operatorActivityRouter } = await import('../../../server/routes/operatorActivity.js');
    world.app.use('/api/widget', widgetRouter);
    world.app.use('/api/operator-activity', operatorActivityRouter);
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    const { __resetInactivityCloseSettingsCache } = await import('../../../server/services/widget/platformSettings.js');
    const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
    const now = Math.floor(Date.now() / 1000);
    token = (workspace) => createSessionToken(workspace, ORIGIN);
    credential = (v, w) => issueVisitorCredential({ v, w, iat: now, exp: now + 3600 });
    forget = () => { __resetWidgetConfigCachesForTests(); __resetInactivityCloseSettingsCache(); clearEntitlementCache(); };
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    // Every test's visitors come from an address of their own (the widget's limits count by it).
    address = `45.33.40.${++tests}`;
    live.operators.length = live.thread.length = 0;
    await q(`UPDATE public.widget_settings SET enabled = true, chat_enabled = true, end_chat_enabled = true, chat_export_enabled = true, assignment_mode = 'manual', first_response_timeout_minutes = 0`);
    forget();
  });

  /** On a plan with only what is named, for one block. */
  async function onPlan(entitlements: Row, run: () => Promise<void>) {
    const config = world.config as { selfHostBillingUnlimited: boolean };
    const set = (unlimited: boolean) => {
      process.env.SELF_HOST_BILLING_MODE = unlimited ? 'unlimited' : 'plans';
      config.selfHostBillingUnlimited = unlimited;
      forget();
    };
    const plan = await one(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', $1, '{}', '{}', true, $2) RETURNING id`, [`p-${randomUUID()}`, JSON.stringify(entitlements)]);
    await q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
      VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
      ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [ws, plan.id]);
    set(false);
    try { await run(); } finally { set(true); }
  }
  /** The plan answers nothing for these keys: its read fails. Inside onPlan, where the plan is asked. */
  async function unreadable(run: () => Promise<void>) {
    const fn = 'public.check_workspace_entitlement';
    await q(`ALTER FUNCTION ${fn}(uuid, text) RENAME TO check_workspace_entitlement_real`);
    try {
      await q(`CREATE FUNCTION ${fn}(_workspace_id uuid, _feature text) RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
        BEGIN
          IF _feature IN ('widget_end_chat', 'widget_chat_export') THEN RAISE EXCEPTION 'no answer'; END IF;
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

  describe('the end', () => {
    it('is the visitor\'s: one nameless line, their reason, and the Inbox and their other tabs hear of it', async () => {
      const chat = await answered();
      const out = await end(chat);
      expect([out.status, out.headers['cache-control']]).toEqual([200, 'no-store']);
      expect(out.body).toEqual({ ok: true, status: 'closed', closed_id: expect.any(String), already: false });

      const row = await read(chat);
      expect([row.status, row.assigned_to, conversationEndOf(row.status, row.metadata)]).toEqual(['closed', world.owner, 'closed_visitor']);
      expect(row.metadata).toMatchObject({ closed_by: 'visitor', closed_from: 'open', closed_outcome: 'human', closed_line_id: out.body.closed_id });
      expect(await lines(chat)).toEqual([{ id: out.body.closed_id, body: CLOSED, metadata: expect.objectContaining({ by: 'visitor', closed_reason: 'visitor', agent_id: null, agent_name: null, operator_id: world.owner }) }]);
      expect(await timeline(chat)).toEqual([{ event_type: 'resolved', actor_type: 'visitor', to: 'closed', reason: 'visitor' }]);
      expect(await audits(chat)).toEqual([]); // (nobody of the team did it)

      const inbox = await until(() => toldInbox(chat), (e) => e.length >= 2);
      expect(inbox).toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'conversation_resolved', actor_id: null, reason: 'visitor', changes: { status: { from: 'open', to: 'closed' } } }),
        expect.objectContaining({ kind: 'timeline_event', event_type: 'resolved', actor_type: 'visitor', actor_id: null }),
      ]));
      const [line] = await until(() => toldThread(chat), (e) => e.length >= 1);
      expect(line).toMatchObject({ id: out.body.closed_id, sender_type: 'system', metadata: { kind: 'conversation_closed', by: 'visitor', agent_name: null } });
      expect([inbox.length, toldThread(chat).length]).toEqual([2, 1]);

      // What the visitor's thread and list say of it, and the one question for a rating.
      const thread = (await visit('get', `/history?workspace_id=${ws}&conversation_id=${chat.id}`, { visitor: chat.visitor })).body.messages as Row[];
      expect(thread.map((m) => (m.metadata as Row | null)?.kind ?? m.text ?? m.body)).toEqual(['Where is my order?', 'It left today.', 'conversation_closed']);
      const [listed] = (await visit('get', `/conversations?workspace_id=${ws}`, { visitor: chat.visitor })).body.conversations as Row[];
      expect(listed).toMatchObject({ id: chat.id, status: 'closed', endedAt: row.metadata.closed_at });
      expect(await csat(chat)).toMatchObject({ closed_id: out.body.closed_id, rateable: true, subject: 'operator', operator: { name: 'Sara' } });
      expect((await rate(chat, out.body.closed_id, 5)).status).toBe(200);
      expect(await rate(chat, out.body.closed_id, 1)).toMatchObject({ status: 409, body: { error: 'already_rated', rating: { score: 5 } } });
    });

    it('two tabs at once: one ends it, the other is told of that end; asked again it is the same one', async () => {
      const chat = await answered();
      const both = await inLine(chat, [() => end(chat), () => end(chat)]);
      expect(both.map((r) => [r.status, r.body.already])).toEqual([[200, false], [200, true]]);
      expect(both[1].body.closed_id).toBe(both[0].body.closed_id);
      expect((await end(chat)).body).toEqual({ ok: true, status: 'closed', closed_id: both[0].body.closed_id, already: true });
      await until(() => toldThread(chat), (e) => e.length >= 1);
      await new Promise((r) => setTimeout(r, 100));
      expect([(await lines(chat)).length, (await timeline(chat)).length, toldInbox(chat).length, toldThread(chat).length]).toEqual([1, 1, 2, 1]);
    });

    it('beside an operator who closes or resolves it at that moment, the visitor first: it stays the visitor\'s, and the operator is told how it is', async () => {
      for (const status of ['closed', 'resolved', 'pending']) {
        const chat = await answered();
        const [mine, theirs] = await inLine(chat, [() => end(chat), () => operator(chat, { status, priority: 'high' })]);
        expect([status, mine.body.already, theirs.status, (theirs.body.conversation as Row).status, (theirs.body.conversation as Row).priority]).toEqual([status, false, 200, 'closed', 'high']);
        const row = await read(chat);
        expect([status, row.status, row.metadata.closed_reason, row.metadata.closed_by]).toEqual([status, 'closed', 'visitor', 'visitor']);
        await new Promise((r) => setTimeout(r, 100));
        expect([status, (await lines(chat)).length, await timeline(chat), await audits(chat)])
          .toEqual([status, 1, [{ event_type: 'resolved', actor_type: 'visitor', to: 'closed', reason: 'visitor' }], []]);
      }
    });

    it('the operator first: a close is theirs, with their line alone; a resolve is ended by the visitor and stays that operator\'s', async () => {
      const chat = await answered();
      const [theirs, mine] = await inLine(chat, [() => operator(chat, { status: 'closed' }), () => end(chat)]);
      expect([theirs.status, mine.status, mine.body.already]).toEqual([200, 200, true]);
      const written = await until(() => lines(chat), (l) => l.length >= 1);
      const row = await until(() => read(chat), (r) => r.metadata.closed_reason === 'operator');
      expect(conversationEndOf(row.status, row.metadata)).toBe('closed_operator');
      expect(written).toEqual([expect.objectContaining({ body: 'Sara closed the conversation' })]);
      // Asked again, the visitor's widget learns which line it is.
      expect((await end(chat)).body).toEqual({ ok: true, status: 'closed', closed_id: written[0].id, already: true });

      const solved = await answered();
      const [resolve, after] = await inLine(solved, [() => operator(solved, { status: 'resolved' }), () => end(solved)]);
      expect([resolve.status, after.body.already]).toEqual([200, false]);
      const ended = await read(solved);
      expect(conversationEndOf(ended.status, ended.metadata)).toBe('closed_visitor_after_resolve');
      expect(await lines(solved)).toHaveLength(1);
    });

    it('ends the call invitation nobody took and routing\'s list of who passed it on', async () => {
      const chat = await answered({ assigned: null });
      const invitation = await one(`INSERT INTO public.call_invitations (workspace_id, conversation_id, created_by_user_id, channel, expires_at) VALUES ($1, $2, $3, 'audio', now() + interval '5 minutes') RETURNING id`, [ws, chat.id, world.owner]);
      await q(`INSERT INTO public.chat_routing_state (conversation_id, workspace_id, skip_user_ids) VALUES ($1, $2, ARRAY[$3::uuid]) ON CONFLICT (conversation_id) DO UPDATE SET skip_user_ids = excluded.skip_user_ids`, [chat.id, ws, world.owner]);
      expect((await end(chat)).body.already).toBe(false);
      expect(await until(() => one(`SELECT status::text, cancel_reason FROM public.call_invitations WHERE id = $1`, [invitation.id]), (r) => r.status !== 'pending')).toEqual({ status: 'cancelled', cancel_reason: 'conversation_ended' });
      expect(await until(() => one(`SELECT cardinality(skip_user_ids) AS n FROM public.chat_routing_state WHERE conversation_id = $1`, [chat.id]), (r) => r.n === 0)).toEqual({ n: 0 });
    });
  });

  describe('after it', () => {
    it('"Resolve", "Pending" and "Close" of a panel that is behind change nothing; a label still goes in', async () => {
      const chat = await answered();
      const { closed_id: line } = (await end(chat)).body;
      const ended = await read(chat);
      for (const status of ['resolved', 'pending', 'closed']) {
        const out = await operator(chat, { status, tags: [status] });
        expect([status, out.status, (out.body.conversation as Row).status, (out.body.conversation as Row).tags]).toEqual([status, 200, 'closed', [status]]);
      }
      expect(await read(chat)).toEqual(ended);
      expect((await lines(chat)).map((l) => l.id)).toEqual([line]);
      expect((await timeline(chat)).length).toBe(1);
      expect(await audits(chat)).toEqual([]);
    });

    it('"Reopen" brings it back; ended again with nothing said, it is the same line and rating; with something said, one of its own', async () => {
      const chat = await answered();
      const first = (await end(chat)).body.closed_id;
      expect((await rate(chat, first, 4)).status).toBe(200);
      const reopen = async () => {
        expect((await operator(chat, { status: 'open' })).body.conversation).toMatchObject({ status: 'open' });
        const row = await until(() => read(chat), (r) => r.metadata.closed_reason === null);
        expect([row.status, row.metadata.closed_reason, row.metadata.closed_line_id, conversationEndOf(row.status, row.metadata)]).toEqual(['open', null, null, null]);
      };
      await reopen();
      expect((await end(chat)).body).toEqual({ ok: true, status: 'closed', closed_id: first, already: false });
      expect(await csat(chat)).toMatchObject({ closed_id: first, rateable: false, rating: { score: 4 } });

      await reopen();
      await says(chat, 'agent', 'One more thing: here is the number.', {}, '0 seconds');
      const second = (await end(chat)).body;
      expect(second).toMatchObject({ already: false });
      expect(second.closed_id).not.toBe(first);
      expect((await lines(chat)).map((l) => l.id)).toEqual([first, second.closed_id]);
      expect(await csat(chat)).toMatchObject({ closed_id: second.closed_id, rateable: true, rating: null });
    });

    it('a reply that crosses the end brings it back too: read as open, written after it', async () => {
      const chat = await answered();
      const [mine, theirs] = await inLine(chat, [() => end(chat), () => reply(chat, 'One moment, I have it.') as unknown as PromiseLike<Answer>]);
      expect([mine.body.already, theirs.status]).toEqual([false, 200]);
      const row = await until(() => read(chat), (r) => r.status === 'open' && r.metadata.closed_reason === null);
      expect([row.status, row.metadata.closed_reason, row.metadata.routing_thread_ended_at]).toEqual(['open', null, null]);
      expect((await until(() => timeline(chat), (t) => t.length > 1)).map((e) => [e.event_type, e.actor_type])).toEqual([['resolved', 'visitor'], ['reopened', 'agent']]);
      expect((await one(`SELECT count(*)::int AS n FROM public.conversation_messages WHERE conversation_id = $1 AND body = 'One moment, I have it.'`, [chat.id])).n).toBe(1);
    });

    it('a colleague\'s own close that crosses a reply stands', async () => {
      const chat = await answered();
      // As the panel's PATCH leaves it, between the reply's read and its write.
      const holder = new pg.Client({ connectionString: world.base.url });
      await holder.connect();
      try {
        await holder.query('BEGIN');
        await holder.query(`UPDATE public.conversations SET status = 'closed', metadata = metadata || '{"closed_reason":"operator","closed_by":"agent"}' WHERE id = $1`, [chat.id]);
        const sent = Promise.resolve(reply(chat, 'Too late.')).then((r) => r);
        await until(() => one(`SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`), (r) => Number(r.n) >= 1);
        await holder.query('COMMIT');
        expect((await sent).status).toBe(200);
      } finally { await holder.end(); }
      expect((await read(chat)).status).toBe('closed');
    });

    it('ended again before the reopening has put the first end away, it is the visitor\'s, whole', async () => {
      const { clearEndOfConversation } = await import('../../../server/services/conversationReopen.js');
      const chat = await answered();
      await end(chat);
      const first = await read(chat);
      // Open again; the visitor's second window ends it before the markers of the first end are cleared.
      await q(`UPDATE public.conversations SET status = 'open' WHERE id = $1`, [chat.id]);
      await says(chat, 'agent', 'Still here?', {}, '0 seconds');
      expect((await end(chat)).body).toMatchObject({ already: false });
      const second = await read(chat);
      expect(second.metadata.closed_at).not.toBe(first.metadata.closed_at);
      const clear = (closedAt: unknown) => clearEndOfConversation(world.config, { workspaceId: ws, conversationId: chat.id, closedAt: String(closedAt), from: 'closed', continues: true });
      await clear(first.metadata.closed_at);
      expect(await read(chat)).toEqual(second);
      expect(conversationEndOf(second.status, second.metadata)).toBe('closed_visitor');
      await clear(second.metadata.closed_at); // (its own end it does clear)
      expect((await read(chat)).metadata).toMatchObject({ closed_reason: null, closed_at: null, routing_thread_ended_at: null });
    });

    it('an operator who writes in it brings it back, and nothing of the end is left on it', async () => {
      const chat = await answered();
      await end(chat);
      expect((await reply(chat, 'I found it after all.')).status).toBe(200);
      const row = await until(() => read(chat), (r) => r.status === 'open' && r.metadata.closed_reason === null);
      expect([row.status, row.metadata.closed_reason, row.metadata.closed_by, row.metadata.closed_line_id]).toEqual(['open', null, null, null]);
    });

    it('the visitor\'s next message, a second later or tomorrow, starts a new conversation: the grace is the inactivity close\'s alone', async () => {
      const chat = await answered();
      await end(chat);
      const ended = await read(chat);
      const next = await write(chat, 'Hello again', chat.id);
      expect(next.status, JSON.stringify(next.body)).toBe(200);
      expect(next.body.conversation_id).toEqual(expect.any(String));
      expect(next.body.conversation_id).not.toBe(chat.id);
      expect(await read(chat)).toEqual(ended);
      expect((await one(`SELECT count(*)::int AS n FROM public.conversation_messages WHERE conversation_id = $1`, [chat.id])).n).toBe(3);
      expect(await one(`SELECT status::text FROM public.conversations WHERE id = $1`, [next.body.conversation_id])).toEqual({ status: 'open' });
    });

    it('the inactivity close leaves it alone, however quiet it is', async () => {
      const { runConversationIdleCloseOnce, __setIdleCloseLineDelayForTests } = await import('../../../server/services/conversationIdleCloseTicker.js');
      __setIdleCloseLineDelayForTests(0);
      const [ended, quiet] = [await answered(), await answered()];
      await end(ended);
      const before = await read(ended);
      await q(`UPDATE public.conversation_messages SET created_at = created_at - interval '40 hours' WHERE conversation_id = ANY ($1::uuid[])`, [[ended.id, quiet.id]]);
      await q(`UPDATE public.conversations SET created_at = created_at - interval '41 hours', updated_at = updated_at - interval '40 hours' WHERE id = ANY ($1::uuid[])`, [[ended.id, quiet.id]]);
      await q(`UPDATE public.widget_platform_settings SET inactivity_close_enabled = true, inactivity_close_default_hours = 24`);
      forget();
      try {
        expect(await runConversationIdleCloseOnce(world.config)).toMatchObject({ closed: 1, skipped: {} });
        expect((await read(quiet)).metadata).toMatchObject({ closed_reason: 'inactivity', closed_by: 'system' });
        expect(await read(ended)).toEqual(before);
        expect(await lines(ended)).toHaveLength(1);
        // And it says "already" to the visitor who ends a chat the quiet period ended.
        expect((await end(quiet)).body).toEqual({ ok: true, status: 'closed', closed_id: (await lines(quiet))[0].id, already: true });
        expect((await read(quiet)).metadata.closed_reason).toBe('inactivity');
      } finally { await q(`UPDATE public.widget_platform_settings SET inactivity_close_enabled = false`); forget(); }
    });

    it('an AI answer that was on its way is not delivered, in a chat the AI held too', async () => {
      const { checkGenerationFreshness } = await import('../../../server/services/ai-agent/freshness.js');
      const chat = await newChat({ metadata: { ai_state: 'ai_managed', managed_by_ai: true } });
      const question = await says(chat, 'contact', 'Do you ship abroad?', {}, '5 seconds');
      const fresh = () => checkGenerationFreshness(world.config, { workspaceId: ws, conversationId: chat.id, visitorMessageId: question, checkpoint: 'pre_delivery' });
      expect(await fresh()).toMatchObject({ fresh: true, checkFailed: false });
      expect((await end(chat)).body.already).toBe(false);
      expect(await fresh()).toMatchObject({ fresh: false, reason: 'conversation_closed', checkFailed: false });
      expect((await read(chat)).metadata).toMatchObject({ ai_state: 'ai_managed', closed_outcome: 'unanswered' });
    });

    it('the reports keep it apart: nobody\'s resolve, unless it was resolved before', async () => {
      const { weekCounts } = await import('../../../server/services/notificationEmail/producers.js');
      const counted = async () => {
        const stats = await world.get(`/api/operator-activity/${ws}/stats?days=1`);
        expect(stats.status, JSON.stringify(stats.body)).toBe(200);
        const mine = (stats.body.operators as Row[]).find((o) => o.user_id === world.owner)!;
        const week = await weekCounts(world.config, ws, new Date(Date.now() - 86_400_000), new Date(Date.now() + 60_000));
        return [mine.conversations_resolved, mine.conversations_auto_closed, mine.conversations_closed_by_visitor, (stats.body.totals as Row).conversations_closed_by_visitor, week!.resolved].map(Number);
      };
      const before = await counted();
      await end(await answered());
      const resolved = await answered();
      await operator(resolved, { status: 'resolved' });
      await end(resolved);
      const closed = await answered();
      await operator(closed, { status: 'closed' });
      await until(() => read(closed), (r) => r.metadata.closed_reason === 'operator');
      expect((await counted()).map((n, i) => n - before[i])).toEqual([2, 0, 1, 1, 2]);
    });

    it('the Inbox has it in the Closed box, the ones the AI held to the end too; a greeting nobody answered is in none', async () => {
      const held = { ai_state: 'ai_managed', managed_by_ai: true };
      const mine = await answered();
      const solved = await newChat({ metadata: { ...held, ai_memory: { issueStatus: 'resolved' } } });
      await says(solved, 'contact', 'What are your hours?', {}, '3 minutes');
      await says(solved, 'ai', 'Nine to six.', {}, '2 minutes');
      const greeted = await newChat({ metadata: { ...held, source: 'ai_agent_intro' } });
      await says(greeted, 'ai', 'Hello! How can I help?', { source: 'ai_agent_intro' }, '2 minutes');
      for (const chat of [mine, solved, greeted]) expect((await end(chat)).body.already).toBe(false);
      expect([(await read(solved)).metadata.closed_outcome, (await read(greeted)).metadata.closed_outcome]).toEqual(['ai_resolved', 'no_visitor_message']);

      const names = new Map([[mine.id, 'mine'], [solved.id, 'solved'], [greeted.id, 'greeted']]);
      const listed = async (query: string) => {
        const out = await world.get(`/api/conversations?workspace_id=${ws}&scope=all&${query}`);
        expect(out.status, JSON.stringify(out.body)).toBe(200);
        return (out.body.conversations as Row[]).map((c) => names.get(String(c.id))).filter(Boolean).sort();
      };
      expect(await listed('status=closed')).toEqual(['mine', 'solved']);
      // (Resolved lists the closed ones a person had, as after every close; the working lists none.)
      expect(await listed('status=resolved')).toEqual(['mine']);
      for (const query of ['status=open', 'status=pending', 'queue=automated']) expect([query, await listed(query)]).toEqual([query, []]);
    });
  });

  describe('who may not, and what is not known', () => {
    const untouched = async (chat: Chat, why: string) => {
      const row = await read(chat);
      expect([why, row.status, row.metadata.closed_reason ?? null, (await lines(chat)).length, (await timeline(chat)).length]).toEqual([why, 'open', null, 0, 0]);
    };

    it('nobody but the visitor whose conversation it is', async () => {
      const chat = await answered();
      const theirs = await answered();
      const away = await answered({ ws: other });
      const refused: Array<[string, Promise<Answer>, number, Row]> = [
        ['no visitor', end(chat, { visitor: null }), 403, NOT_THEIRS],
        ['another visitor', end(chat, { visitor: theirs.visitor }), 403, NOT_THEIRS],
        ['a visitor of another workspace', end(away, { ws, body: { workspace_id: ws } }), 403, NOT_THEIRS],
        ['no such conversation', end({ ...chat, id: randomUUID() }), 403, NOT_THEIRS],
        ['no id', visit('post', '/conversations/not-an-id/close', { visitor: chat.visitor, body: { workspace_id: ws } }), 400, { error: 'invalid_request' }],
        ['no workspace of that kind', end(chat, { body: { workspace_id: { $ne: '' } } }), 400, { error: 'invalid_request' }],
      ];
      for (const [why, asked, status, body] of refused) {
        const out = await asked;
        expect([why, out.status, out.body, out.headers['cache-control']]).toEqual([why, status, body, 'no-store']);
      }
      expect(await end(chat, { body: { workspace_id: other } })).toMatchObject({ status: 403, body: { code: 'WORKSPACE_MISMATCH' } });
      for (const c of [chat, theirs, away]) await untouched(c, 'untouched');
      expect(live.thread).toEqual([]);
    });

    it('no other channel and not platform support, whoever asks', async () => {
      for (const channel of ['telegram', 'bale', 'whatsapp', 'instagram', 'email', 'platform_support']) {
        const chat = await answered({ metadata: { channel } });
        expect([channel, await end(chat).then((r) => [r.status, r.body])]).toEqual([channel, [403, NOT_THEIRS]]);
        expect([channel, await print(chat).then((r) => [r.status, r.body])]).toEqual([channel, [403, NOT_THEIRS]]);
        await untouched(chat, channel);
      }
      // A support thread is one by its own table, whatever its row says.
      const support = await answered();
      await q(`INSERT INTO public.platform_support_threads (conversation_id, support_workspace_id, user_id) VALUES ($1, $2, $3)`, [support.id, ws, world.owner]);
      expect(await end(support).then((r) => [r.status, r.body])).toEqual([403, NOT_THEIRS]);
      await untouched(support, 'support');
    });

    it('not while a call is on', async () => {
      const chat = await answered();
      const call = await one(`INSERT INTO public.call_sessions (workspace_id, provider, call_type, context_type, context_id, state) VALUES ($1, 'livekit', 'audio', 'conversation', $2, 'active') RETURNING id`, [ws, chat.id]);
      expect(await end(chat)).toMatchObject({ status: 409, body: { error: 'call_active', code: 'CALL_ACTIVE' } });
      await untouched(chat, 'call');
      await q(`UPDATE public.call_sessions SET state = 'ended', ended_at = now() WHERE id = $1`, [call.id]);
      expect((await end(chat)).body.already).toBe(false);
    });

    it('a workspace that has it off, or no chat, or no plan for it: a plain no; the next load is the one after', async () => {
      const chat = await answered();
      const no = async (why: string) => {
        expect([why, await end(chat).then((r) => [r.status, r.body])]).toEqual([why, [403, DISABLED]]);
        expect([why, await print(chat).then((r) => [r.status, r.body])]).toEqual([why, [403, { error: 'export_disabled', code: 'EXPORT_DISABLED' }]]);
      };
      for (const off of ['end_chat_enabled = false, chat_export_enabled = false', 'chat_enabled = false']) {
        await q(`UPDATE public.widget_settings SET ${off} WHERE workspace_id = $1`, [ws]);
        await no(off);
        await q(`UPDATE public.widget_settings SET chat_enabled = true, end_chat_enabled = true, chat_export_enabled = true WHERE workspace_id = $1`, [ws]);
      }
      await onPlan({}, async () => {
        await no('no plan');
        await untouched(chat, 'no plan');
        // Not known is not "no": the visitor asks again, and nothing was done.
        await unreadable(async () => {
          expect(await end(chat).then((r) => [r.status, r.body])).toEqual([503, UNAVAILABLE]);
          expect(await print(chat).then((r) => [r.status, r.body])).toEqual([503, { error: 'export_unavailable', code: 'EXPORT_UNAVAILABLE' }]);
        });
      });
      await untouched(chat, 'unreadable');
      await onPlan({ widget_end_chat: true }, async () => {
        expect((await print(chat)).status).toBe(403);
        expect((await end(chat)).body.already).toBe(false);
      });
    });

    it('a database without the function answers "not now", and the end is there afterwards', async () => {
      const chat = await answered();
      const fn = 'public.conversation_close_by_visitor';
      await q(`ALTER FUNCTION ${fn}(uuid, uuid, jsonb, text, jsonb) RENAME TO conversation_close_by_visitor_away`);
      try {
        expect(await end(chat).then((r) => [r.status, r.body])).toEqual([503, UNAVAILABLE]);
      } finally { await q(`ALTER FUNCTION ${fn}_away(uuid, uuid, jsonb, text, jsonb) RENAME TO conversation_close_by_visitor`); }
      await untouched(chat, 'no function');
      // The data layer looks for a name it misses again once its list is a second old, as after the migration is applied by hand.
      await new Promise((r) => setTimeout(r, 1100));
      expect((await end(chat)).body.already).toBe(false);
    });

    it('a visitor who keeps asking is told to wait', async () => {
      const chat = await answered();
      const ends = [];
      for (let i = 0; i < 11; i += 1) ends.push((await end(chat)).status);
      expect(ends).toEqual([...Array(10).fill(200), 429]);
      const prints = [];
      for (let i = 0; i < 7; i += 1) prints.push((await print(chat)).status);
      expect(prints).toEqual([...Array(6).fill(200), 429]);
    });
  });

  describe('the printout', () => {
    const file = async (chat: Chat, message: string, name: string) => String((await one(
      `INSERT INTO public.conversation_attachments (workspace_id, conversation_id, message_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, status)
       VALUES ($1, $2, $3, 'local', $4, $5, 'application/pdf', 10, 'agent', 'attached') RETURNING id`,
      [chat.ws, chat.id, message, `workspace/${chat.ws}/attachments/chat/2026/12/${randomUUID()}-stored.pdf`, name])).id);

    it('is what the thread shows, and nothing else of what its rows hold', async () => {
      const chat = await answered({ email: 'v.secret@example.com' });
      await says(chat, 'system', 'Sara joined', { kind: 'routing_agent_joined', agent_id: world.owner, agent_name: 'Sara', department_id: randomUUID() }, '115 seconds');
      await says(chat, 'ai', 'I can look that up.', { source: 'ai_agent', run_id: randomUUID(), trace: 'prompt-secret' }, '110 seconds');
      const bill = await says(chat, 'agent', 'Your invoice:\nشماره ۱۲', { client_message_id: randomUUID(), page_url: 'https://shop.example/admin' }, '105 seconds');
      const attachment = await file(chat, bill, '../../workspace/hidden/\u202Einvoice.pdf');
      await says(chat, 'agent', 'He always complains, margin 40%', { internal: true }, '100 seconds');
      await says(chat, 'system', 'Priority changed', { kind: 'priority_changed', by: world.owner }, '95 seconds');
      await says(chat, 'system', 'Sara transferred the conversation to Reza', { kind: 'conversation_transferred', from_name: 'Sara', to_name: 'Reza', to_id: randomUUID() }, '90 seconds');
      await says(chat, 'system', 'Call ended', { kind: 'call_ended', duration_seconds: 125.4, ended_by: 'operator', call_session_id: randomUUID(), channel: 'audio' }, '85 seconds');
      await says(chat, 'bot', 'We answer within the hour.', { template: 'auto-secret' }, '80 seconds');
      await says(chat, 'contact', '   ', { page: 'https://shop.example/private-basket' }, '75 seconds');
      await says(chat, 'contact', 'Thank you', { translated_from: 'de', original: 'Danke-secret' }, '70 seconds');
      const { closed_id: line } = (await end(chat)).body;

      const out = await print(chat);
      expect([out.status, out.headers['cache-control']]).toEqual([200, 'no-store']);
      const { rows, ...head } = out.body as { rows: Row[] } & Row;
      const at = expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
      expect(rows).toEqual([
        { at, who: 'visitor', name: null, text: 'Where is my order?', file: null },
        { at, who: 'team', name: 'Sara', text: 'It left today.', file: null },
        { at, who: 'system', kind: 'routing_agent_joined', meta: { agent_name: 'Sara' } },
        { at, who: 'ai', name: null, text: 'I can look that up.', file: null },
        { at, who: 'team', name: 'Sara', text: 'Your invoice:\nشماره ۱۲', file: 'invoice.pdf' },
        { at, who: 'system', kind: 'conversation_transferred', meta: { agent_name: 'Reza' } },
        { at, who: 'system', kind: 'call_ended', meta: { duration_seconds: 125, ended_by: 'operator' } },
        { at, who: 'team', name: null, text: 'We answer within the hour.', file: null },
        { at, who: 'visitor', name: null, text: 'Thank you', file: null },
        { at, who: 'system', kind: 'conversation_closed', meta: {} },
      ]);
      expect([...rows].sort((a, b) => String(a.at).localeCompare(String(b.at)))).toEqual(rows);
      expect(head).toEqual({ started_at: at, ended_at: (await read(chat)).metadata.closed_at, truncated: false });

      const page = JSON.stringify(out.body);
      const secrets = [
        chat.id, chat.visitor, chat.contact, chat.session, ws, world.owner, attachment, String(line), bill, 'v.secret', 'example.com', 'https:', 'shop.example',
        'workspace', 'stored.pdf', 'hidden', '\u202E', 'margin', 'Priority', 'secret', 'metadata', '"id"',
      ];
      expect(secrets.filter((s) => page.includes(s))).toEqual([]);
      // The rows the visitor reads in the widget, by the widget's own route.
      const thread = (await visit('get', `/history?workspace_id=${ws}&conversation_id=${chat.id}`, { visitor: chat.visitor })).body.messages as Row[];
      const words = thread.filter((m) => m.sender_type !== 'system').map((m) => String(m.text ?? m.body)).filter((t) => t.trim());
      expect(rows.filter((r) => r.who !== 'system').map((r) => r.text)).toEqual(words);
    });

    it('is the newest five hundred of a long one, and says that there are older ones', async () => {
      const chat = await newChat();
      const fill = (from: number, to: number) => q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at)
        SELECT $1, 'contact', 'message ' || i, now() - interval '2 hours' + make_interval(secs => i) FROM generate_series($2::int, $3::int) i`, [chat.id, from, to]);
      await fill(1, 500);
      const whole = (await print(chat)).body as { rows: Row[]; truncated: boolean; ended_at: unknown };
      expect([whole.rows.length, whole.truncated, whole.ended_at, whole.rows[0].text]).toEqual([500, false, null, 'message 1']);
      await fill(501, 512);
      const newest = (await print(chat)).body as { rows: Row[]; truncated: boolean };
      expect([newest.rows.length, newest.truncated, newest.rows[0].text, newest.rows[499].text]).toEqual([500, true, 'message 13', 'message 512']);
    });

    it('is asked for only by the visitor whose conversation it is', async () => {
      const [chat, theirs] = [await answered(), await answered()];
      expect(await print(chat, { visitor: null }).then((r) => [r.status, r.body])).toEqual([403, NOT_THEIRS]);
      expect(await print(chat, { visitor: theirs.visitor }).then((r) => [r.status, r.body])).toEqual([403, NOT_THEIRS]);
      expect(await print(chat, { query: other })).toMatchObject({ status: 403, body: { code: 'WORKSPACE_MISMATCH' } });
      const twice = await visit('get', `/conversations/${chat.id}/export?workspace_id=${ws}&workspace_id=${other}`, { visitor: chat.visitor });
      expect([twice.status, twice.body]).toEqual([400, { error: 'invalid_request' }]);
    });
  });
});

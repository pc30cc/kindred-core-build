// @vitest-environment node
/**
 * 453 — what a visitor can do with their chat, against a database built by
 * the whole migration chain: every switch off; the visitor's end in one
 * transaction, once, whoever else ends the conversation at that moment, with
 * its own reason and 287's words for what it was; no other channel, no live
 * call; the inactivity close and its grace as they were; the transcript's
 * limits across connections; the rating reminder noted once and taken once;
 * and the file run again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { CLOSED_KEYS, conversationEndOf } from '../../../shared/inactivityClose';
import { CONTROL_COLUMNS, RATING_STYLES } from '../../../shared/widgetControls';
import { threadEndPatch } from '../../../server/services/conversationLifecycle';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/453_visitor_chat_controls.sql'), 'utf8');
type Row = Record<string, unknown>;
const END = 'SELECT * FROM public.conversation_close_by_visitor($1, $2, $3, $4, $5)';
const LINE = 'The conversation was closed';

suite('453 — what a visitor can do with their chat (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const [ws, other, owner] = [randomUUID(), randomUUID(), randomUUID()];
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Row[];
  const one = async (sql: string, p: unknown[] = []) => (await q(sql, p))[0];
  const connect = async () => { const c = new pg.Client({ connectionString: base.url }); await c.connect(); return c; };

  const conversation = async (over: Row = {}) => String((await one(
    `INSERT INTO public.conversations (workspace_id, status, metadata, updated_at, created_at) VALUES ($1, $2, $3, now() - interval '3 hours', now() - interval '4 hours') RETURNING id`,
    [over.ws ?? ws, over.status ?? 'open', JSON.stringify(over.metadata ?? { channel: 'widget' })])).id);
  const said = async (cid: string, who: string, body: string, metadata: Row = {}, ago = '3 hours') => String((await one(
    `INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata, created_at) VALUES ($1, $2, $3, $4, now() - $5::interval) RETURNING id`,
    [cid, who, body, JSON.stringify(metadata), ago])).id);
  const end = async (cid: string, opts: { ws?: string; patch?: Row | null; line?: boolean; meta?: Row } = {}, db: pg.Client = base.db) => (await db.query(END, [
    opts.ws ?? ws, cid, opts.patch === null ? null : JSON.stringify(opts.patch ?? threadEndPatch('2020-01-01T00:00:00.000Z')),
    opts.line === false ? null : LINE, JSON.stringify(opts.meta ?? { operator_id: owner, internal: true, by: 'agent', agent_name: 'Somebody' }),
  ])).rows[0] as Row;
  const read = async (cid: string) => await one('SELECT status::text, metadata, updated_at, assigned_to FROM public.conversations WHERE id = $1', [cid]) as Row & { metadata: Row };
  const lines = (cid: string) => q(`SELECT id, metadata, body FROM public.conversation_messages WHERE conversation_id = $1 AND metadata->>'kind' = 'conversation_closed' ORDER BY created_at`, [cid]);
  const events = (cid: string) => q('SELECT event_type, actor_type, actor_id, payload FROM public.conversation_events WHERE conversation_id = $1', [cid]);

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `p6_controls_453_${Date.now()}`);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner453@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner453@example.test') ON CONFLICT DO NOTHING`, [owner]);
    for (const [id, slug] of [[ws, 'w-453'], [other, 'w-453b']]) await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [id, slug, owner]);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('every switch is off, the look is the template\'s, and no other look is storable', async () => {
    await q('INSERT INTO public.widget_settings (workspace_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM public.widget_settings WHERE workspace_id = $1)', [ws]);
    const [row] = await q(`SELECT ${CONTROL_COLUMNS.join(', ')} FROM public.widget_settings WHERE workspace_id = $1`, [ws]);
    expect(row).toEqual(Object.fromEntries(CONTROL_COLUMNS.map((column) => [column, column === 'rating_style' ? 'auto' : false])));
    for (const style of RATING_STYLES) await q('UPDATE public.widget_settings SET rating_style = $2 WHERE workspace_id = $1', [ws, style]);
    await expect(q(`UPDATE public.widget_settings SET rating_style = 'hearts' WHERE workspace_id = $1`, [ws])).rejects.toThrow(/widget_settings_rating_style_check/);
    await q(`UPDATE public.widget_settings SET rating_style = 'auto' WHERE workspace_id = $1`, [ws]);
  });

  describe('the visitor ends the chat', () => {
    it('writes status, markers, one line and one event together', async () => {
      const cid = await conversation({ metadata: { channel: 'widget', ai_state: 'needs_human', ai_handoff_requested: true, routing_thread_ended_at: '2026-01-01T00:00:00.000Z', keep: 'this' } });
      await said(cid, 'contact', 'Hello');
      await said(cid, 'agent', 'Hi', {}, '2 hours');
      const before = await read(cid);
      const out = await end(cid);
      expect(out).toMatchObject({ outcome: 'closed', from_status: 'open', event_type: 'resolved', closed_outcome: 'human' });

      const after = await read(cid);
      expect(after.status).toBe('closed');
      expect(new Date(String(after.updated_at)).getTime()).toBeGreaterThan(new Date(String(before.updated_at)).getTime());
      const { closed_at: at } = after.metadata;
      expect(after.metadata).toMatchObject({
        closed_reason: 'visitor', closed_by: 'visitor', closed_from: 'open', closed_source: null, closed_idle_hours: null, closed_last_exchange_at: null,
        closed_outcome: 'human', closed_line_id: out.line_id, closed_prev_stamps: { routing_thread_ended_at: '2026-01-01T00:00:00.000Z', ai_thread_reset_at: null },
        // The end of a thread, as every close writes it, by this database's clock.
        ai_state: null, ai_handoff_requested: false, routing_pending: false, routing_thread_ended_at: at, ai_thread_reset_at: at, keep: 'this', channel: 'widget',
      });
      for (const key of CLOSED_KEYS) expect(after.metadata, key).toHaveProperty(key);
      expect(conversationEndOf('closed', after.metadata)).toBe('closed_visitor');

      expect(await lines(cid)).toEqual([{ id: out.line_id, body: LINE, metadata: {
        kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', status: 'closed', agent_id: null, agent_name: null, operator_id: owner,
      } }]);
      expect(await events(cid)).toEqual([{ event_type: 'resolved', actor_type: 'visitor', actor_id: null, payload: { from: 'open', to: 'closed', reason: 'visitor', source: 'widget' } }]);
    });

    it('once: a second one, and one after an operator or the quiet period, writes nothing and names that end\'s own line', async () => {
      const cid = await conversation();
      await said(cid, 'contact', 'Hello');
      const first = await end(cid);
      const kept = await read(cid);
      expect(await end(cid)).toMatchObject({ outcome: 'already', from_status: 'closed', line_id: first.line_id, event_id: null });
      expect(await read(cid)).toEqual(kept);
      expect([(await lines(cid)).length, (await events(cid)).length]).toEqual([1, 1]);

      // An operator's: its line is written after the close; until then there is none to name, and never an older end's.
      const theirs = await conversation({ status: 'closed', metadata: { channel: 'widget', closed_reason: 'operator', closed_by: 'agent', closed_at: new Date().toISOString(), closed_from: 'open', closed_line_id: null } });
      await said(theirs, 'system', LINE, { kind: 'conversation_closed', closed_reason: 'inactivity' }, '2 hours');
      expect(await end(theirs)).toMatchObject({ outcome: 'already', line_id: null });
      const line = await said(theirs, 'system', LINE, { kind: 'conversation_closed', agent_name: 'Sara' }, '0 seconds');
      expect(await end(theirs)).toMatchObject({ outcome: 'already', line_id: line });
      expect((await read(theirs)).metadata).toMatchObject({ closed_reason: 'operator', closed_by: 'agent' });
      // One closed before 284, without markers: its last line.
      const old = await conversation({ status: 'closed', metadata: {} });
      const last = await said(old, 'system', LINE, { kind: 'conversation_closed' }, '40 days');
      expect(await end(old)).toMatchObject({ outcome: 'already', line_id: last });
    });

    it('two tabs at once: one ends it, the other reads that end', async () => {
      const cid = await conversation();
      await said(cid, 'contact', 'Hello');
      const [a, b] = [await connect(), await connect()];
      try {
        await a.query('BEGIN');
        const first = await end(cid, {}, a);
        const second = end(cid, {}, b); // waits for the row
        await new Promise((r) => setTimeout(r, 150));
        await a.query('COMMIT');
        expect(first.outcome).toBe('closed');
        expect(await second).toMatchObject({ outcome: 'already', line_id: first.line_id });
      } finally { await Promise.all([a.end(), b.end()]); }
      expect([(await lines(cid)).length, (await events(cid)).length]).toEqual([1, 1]);
    });

    it('a message that was sent while the end waited for the row stands before the closed line', async () => {
      const cid = await conversation();
      await said(cid, 'contact', 'Hello');
      const [writing, ending] = [await connect(), await connect()];
      try {
        const { pid } = (await ending.query('SELECT pg_backend_pid() AS pid')).rows[0] as { pid: number };
        await writing.query('BEGIN');
        await writing.query('SELECT 1 FROM public.conversations WHERE id = $1 FOR KEY SHARE', [cid]); // what a message being written holds
        const out = end(cid, {}, ending);
        for (let i = 0; i < 100 && (await one('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])).wait_event_type !== 'Lock'; i += 1) await new Promise((r) => setTimeout(r, 20));
        expect((await one('SELECT wait_event_type FROM pg_stat_activity WHERE pid = $1', [pid])).wait_event_type).toBe('Lock');
        await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', 'and one more thing')`, [cid]);
        await writing.query('COMMIT');
        expect((await out).outcome).toBe('closed');
      } finally { await Promise.all([writing.end(), ending.end()]); }
      const thread = await q('SELECT body FROM public.conversation_messages WHERE conversation_id = $1 ORDER BY created_at, id', [cid]);
      expect(thread.map((m) => m.body)).toEqual(['Hello', 'and one more thing', LINE]);
      // One moment for the end: the line's, the event's, the row's and (to the millisecond) the markers'.
      expect(await q(
        `SELECT m.created_at = e.created_at AS event, m.created_at = c.updated_at AS row, date_trunc('milliseconds', m.created_at) = (c.metadata->>'closed_at')::timestamptz AS markers
           FROM public.conversations c JOIN public.conversation_messages m ON m.id::text = c.metadata->>'closed_line_id' JOIN public.conversation_events e ON e.conversation_id = c.id
          WHERE c.id = $1`, [cid])).toEqual([{ event: true, row: true, markers: true }]);
    });

    it('a message of another tab that was waiting lands in the ended conversation, and nothing brings it back', async () => {
      const cid = await conversation();
      await said(cid, 'contact', 'Hello');
      const [a, b] = [await connect(), await connect()];
      try {
        await a.query('BEGIN');
        await end(cid, {}, a);
        const late = b.query(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body) VALUES ($1, 'contact', 'one more thing') RETURNING conversation_id`, [cid]);
        await new Promise((r) => setTimeout(r, 150));
        await a.query('COMMIT');
        expect((await late).rows).toEqual([{ conversation_id: cid }]);
      } finally { await Promise.all([a.end(), b.end()]); }
      // The grace of the inactivity close is that close's alone, a second after this end too.
      const [undone] = await q('SELECT restored_status, retracted_line_id FROM public.conversation_reopen_after_idle_close($1, $2, NULL, 600)', [ws, cid]);
      expect([undone?.restored_status ?? null, undone?.retracted_line_id ?? null]).toEqual([null, null]);
      expect((await read(cid)).status).toBe('closed');
      expect((await one('SELECT verdict FROM public.conversation_idle_check($1)', [cid])).verdict).toBe('not_live');
    });

    it('from resolved it stays that operator\'s resolve; from pending it is nobody\'s', async () => {
      const cid = await conversation({ status: 'resolved' });
      expect(await end(cid)).toMatchObject({ outcome: 'closed', from_status: 'resolved', event_type: 'status_changed' });
      expect(conversationEndOf('closed', (await read(cid)).metadata)).toBe('closed_visitor_after_resolve');
      const waiting = await conversation({ status: 'pending' });
      expect(await end(waiting)).toMatchObject({ outcome: 'closed', from_status: 'pending', event_type: 'resolved' });
    });

    it('what only the AI held keeps its hold, so it stays out of the team\'s lists; without a line none is written', async () => {
      const cid = await conversation({ metadata: { channel: 'widget', ai_state: 'ai_managed', managed_by_ai: true } });
      await said(cid, 'contact', 'Hello');
      const out = await end(cid, { line: false });
      expect(out).toMatchObject({ outcome: 'closed', line_id: null, line_created_at: null });
      const { metadata } = await read(cid);
      expect(metadata).toMatchObject({ ai_state: 'ai_managed', managed_by_ai: true, closed_line_id: null, routing_thread_ended_at: metadata.closed_at, ai_thread_reset_at: metadata.closed_at });
      expect(metadata).not.toHaveProperty('ai_handoff_reason');
      expect(await lines(cid)).toEqual([]);
    });

    it('is only for a widget conversation of that workspace', async () => {
      const cid = await conversation();
      expect((await end(cid, { ws: other })).outcome).toBe('not_found');
      expect((await end(randomUUID())).outcome).toBe('not_found');
      expect((await read(cid)).status).toBe('open');
      for (const channel of ['telegram', 'Bale', 'email', 'platform_support']) {
        const theirs = await conversation({ metadata: { channel } });
        expect((await end(theirs)).outcome, channel).toBe('not_widget');
        expect((await read(theirs)).status, channel).toBe('open');
      }
      const support = await conversation({ metadata: {} });
      await q(`INSERT INTO public.platform_support_threads (conversation_id, support_workspace_id, user_id) VALUES ($1, $2, $3)`, [support, ws, owner]);
      expect((await end(support)).outcome).toBe('not_widget');
      expect((await end(await conversation({ metadata: {} }))).outcome).toBe('closed');
    });

    it('is refused while a call is ringing or live, never for one that lost its end', async () => {
      const call = async (state: string, ago: string) => {
        const cid = await conversation();
        await q(`INSERT INTO public.call_sessions (workspace_id, provider, call_type, context_type, context_id, state, created_at) VALUES ($1, 'livekit', 'audio', 'conversation', $2, $3, now() - $4::interval)`, [ws, cid, state, ago]);
        return { cid, ...(await end(cid)) } as Row & { cid: string };
      };
      for (const [state, ago] of [['active', '2 hours'], ['ringing', '1 minute'], ['connecting', '1 minute'], ['pending', '1 minute']]) {
        const out = await call(state, ago);
        expect([state, out.outcome]).toEqual([state, 'call_active']);
        expect([(await read(out.cid)).status, (await lines(out.cid)).length, (await events(out.cid)).length]).toEqual(['open', 0, 0]);
      }
      for (const [state, ago] of [['ended', '1 minute'], ['missed', '1 minute'], ['connecting', '11 minutes'], ['active', '13 hours']]) {
        expect([state, (await call(state, ago)).outcome]).toEqual([state, 'closed']);
      }
    });

    it('says what the conversation was in the inactivity close\'s own words', async () => {
      const worlds: Array<[string, Array<[string, string, Row?]>, Row?]> = [
        ['no_visitor_message', [['ai', 'Welcome', { source: 'ai_agent_intro' }]]],
        ['unanswered', [['contact', 'Hello'], ['ai', 'Welcome', { source: 'ai_agent_intro' }]]],
        ['human', [['contact', 'Hello'], ['ai', 'Sure'], ['agent', 'Hi']]],
        ['ai_resolved', [['contact', 'Hello'], ['ai', 'Sure']], { ai_memory: { issueStatus: 'resolved' } }],
        ['ai_unresolved', [['contact', 'Hello'], ['ai', 'Sure']], { ai_memory: { issueStatus: 'open' } }],
      ];
      for (const [expected, messages, metadata] of worlds) {
        const make = async () => {
          const cid = await conversation({ status: 'pending', metadata: { channel: 'widget', ...metadata } });
          for (const [who, body, meta] of messages) await said(cid, who, body, meta ?? {}, '60 hours');
          await q(`UPDATE public.conversations SET created_at = now() - interval '61 hours', updated_at = now() - interval '60 hours' WHERE id = $1`, [cid]);
          return cid;
        };
        const timer = await one('SELECT verdict, closed_outcome FROM public.conversation_idle_check($1)', [await make()]);
        expect([expected, timer]).toEqual([expected, { verdict: 'due', closed_outcome: expected }]);
        expect([expected, (await end(await make())).closed_outcome]).toEqual([expected, expected]);
      }
    });
  });

  describe('one transcript mail', () => {
    const claim = async (cid: string, over: Partial<Record<'per' | 'wait' | 'day' | 'ws', number | string>> = {}, db: pg.Client = base.db) =>
      (await db.query('SELECT * FROM public.visitor_transcript_claim($1, $2, $3, $4, $5)', [over.ws ?? ws, cid, over.per ?? 3, over.wait ?? 600, over.day ?? 100])).rows[0] as Row;
    const age = (cid: string, by: string) => q('UPDATE public.conversation_transcript_emails SET created_at = created_at - $2::interval WHERE conversation_id = $1', [cid, by]);

    it('is taken before it goes out; the conversation\'s and the workspace\'s limits, a failed one not counted against the visitor', async () => {
      const cid = await conversation();
      const first = await claim(cid);
      expect(first).toMatchObject({ outcome: 'claimed', retry_after: null });
      expect(await one('SELECT status FROM public.conversation_transcript_emails WHERE id = $1', [first.claim_id])).toEqual({ status: 'sending' });
      const soon = await claim(cid);
      expect(soon).toMatchObject({ outcome: 'rate_limited', claim_id: null });
      expect(Number(soon.retry_after)).toBeGreaterThan(590);
      await q(`UPDATE public.conversation_transcript_emails SET status = 'failed' WHERE id = $1`, [first.claim_id]);
      expect((await claim(cid)).outcome).toBe('claimed');
      await age(cid, '11 minutes');
      expect((await claim(cid)).outcome).toBe('claimed');
      await age(cid, '11 minutes');
      expect((await claim(cid)).outcome).toBe('claimed');
      await age(cid, '11 minutes');
      expect((await claim(cid)).outcome).toBe('limit_reached');
      expect((await claim(await conversation(), { day: 4 })).outcome).toBe('workspace_limit');
      expect((await claim(cid, { ws: other })).outcome).toBe('not_found');
      expect((await claim(await conversation({ ws: other }), { ws: other, day: 4 })).outcome).toBe('claimed');
    });

    it('two processes at once take one', async () => {
      const cid = await conversation();
      const [a, b] = [await connect(), await connect()];
      try {
        const out = await Promise.all([claim(cid, { day: 1000 }, a), claim(cid, { day: 1000 }, b)]);
        expect(out.map((r) => r.outcome).sort()).toEqual(['claimed', 'rate_limited']);
      } finally { await Promise.all([a.end(), b.end()]); }
    });
  });

  describe('the rating reminder', () => {
    const solved = async (over: Row = {}) => {
      const cid = await conversation({ metadata: { channel: 'widget', ai_memory: { issueStatus: 'resolved' } }, ...over });
      await said(cid, 'contact', 'Hello');
      await said(cid, 'ai', 'Here you are', {}, '2 hours');
      return cid;
    };
    const note = async (cid: string, line: unknown, workspace = ws) =>
      (await one('SELECT public.visitor_rating_reminder_schedule($1, $2, $3, 86400) AS noted', [workspace, cid, line])).noted;

    it('is noted once, only for the closed line of a chat the AI solved', async () => {
      const cid = await solved();
      const { line_id: line } = await end(cid);
      expect([await note(cid, line, other), await note(cid, randomUUID()), await note(cid, line), await note(cid, line)]).toEqual([false, false, true, false]);
      const [row] = await q(`SELECT workspace_id, conversation_id, outcome, claimed_until, due_at - created_at > interval '23 hours' AS later FROM public.visitor_rating_reminders WHERE closed_message_id = $1`, [line]);
      expect(row).toEqual({ workspace_id: ws, conversation_id: cid, outcome: null, claimed_until: null, later: true });
      // A person answered, or it is live again.
      const human = await solved();
      await said(human, 'agent', 'Me too', {}, '1 hour');
      expect(await note(human, (await end(human)).line_id)).toBe(false);
      const again = await solved();
      const { line_id: old } = await end(again);
      await q(`UPDATE public.conversations SET status = 'open' WHERE id = $1`, [again]);
      expect(await note(again, old)).toBe(false);
    });

    it('is taken when due, by one process, again when that one never came back, and never once settled', async () => {
      await q('DELETE FROM public.visitor_rating_reminders');
      const cid = await solved();
      const { line_id: line } = await end(cid);
      await note(cid, line);
      const take = async (db: pg.Client = base.db) => (await db.query('SELECT * FROM public.visitor_rating_reminder_take(50, 300)')).rows as Row[];
      expect(await take()).toEqual([]);
      await q(`UPDATE public.visitor_rating_reminders SET due_at = now() - interval '1 minute'`);
      const [a, b] = [await connect(), await connect()];
      try {
        const both = (await Promise.all([take(a), take(b)])).flat();
        expect(both).toEqual([expect.objectContaining({ closed_message_id: line, workspace_id: ws, conversation_id: cid })]);
      } finally { await Promise.all([a.end(), b.end()]); }
      expect(await take()).toEqual([]);
      await q(`UPDATE public.visitor_rating_reminders SET claimed_until = now() - interval '1 second'`);
      expect(await take()).toHaveLength(1);
      await q(`UPDATE public.visitor_rating_reminders SET outcome = 'rated', settled_at = now(), claimed_until = NULL`);
      expect(await take()).toEqual([]);
      await expect(q(`UPDATE public.visitor_rating_reminders SET outcome = 'someone@example.test'`)).rejects.toThrow(/visitor_rating_reminders_outcome_check/);
      await q('DELETE FROM public.conversations WHERE id = $1', [cid]);
      expect(await q('SELECT 1 FROM public.visitor_rating_reminders')).toEqual([]);
    });
  });

  it('is the server\'s alone, and emptied with the conversations', async () => {
    const access = await q(`SELECT r.rolname AS role,
        has_table_privilege(r.rolname, 'public.visitor_rating_reminders', 'SELECT') AS reminders,
        has_function_privilege(r.rolname, 'public.conversation_close_by_visitor(uuid, uuid, jsonb, text, jsonb)', 'EXECUTE') AS ends,
        has_function_privilege(r.rolname, 'public.visitor_transcript_claim(uuid, uuid, integer, integer, integer)', 'EXECUTE') AS claims,
        has_function_privilege(r.rolname, 'public.visitor_rating_reminder_schedule(uuid, uuid, uuid, integer)', 'EXECUTE') AS notes,
        has_function_privilege(r.rolname, 'public.visitor_rating_reminder_take(integer, integer)', 'EXECUTE') AS takes
      FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated', 'service_role') ORDER BY 1`);
    const no = { reminders: false, ends: false, claims: false, notes: false, takes: false };
    expect(access).toEqual([{ role: 'anon', ...no }, { role: 'authenticated', ...no }, { role: 'service_role', reminders: true, ends: true, claims: true, notes: true, takes: true }]);
    expect(await one(`SELECT relrowsecurity AS rls, (SELECT count(*)::int FROM pg_policies WHERE tablename = 'visitor_rating_reminders') AS policies FROM pg_class WHERE oid = 'public.visitor_rating_reminders'::regclass`))
      .toEqual({ rls: true, policies: 1 });
    expect(await one(`SELECT count(*)::int AS n FROM unnest(public.admin_reset_operational_tables()) t WHERE t = 'visitor_rating_reminders'`)).toEqual({ n: 1 });
  });

  it('may be run again: nothing changes, and a row the Super Admin wrote is kept', async () => {
    const names = ['conversation_close_by_visitor', 'visitor_transcript_claim', 'visitor_rating_reminder_schedule', 'visitor_rating_reminder_take', 'admin_reset_operational_tables', 'conversation_idle_check', 'conversation_close_if_idle', 'conversation_reopen_after_idle_close'];
    const state = () => one(`SELECT
        (SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname = ANY ($1)) AS functions,
        (SELECT string_agg(conname || pg_get_constraintdef(oid), ',' ORDER BY conname) FROM pg_constraint
          WHERE conrelid IN ('public.visitor_rating_reminders'::regclass, 'public.conversation_transcript_emails'::regclass) OR conname = 'widget_settings_rating_style_check') AS checks,
        (SELECT md5(string_agg(t::text, '' ORDER BY t.id)) FROM public.email_templates t) AS templates,
        (SELECT count(*)::int FROM public.conversations) AS conversations,
        (SELECT md5(string_agg(w::text, '')) FROM public.widget_settings w) AS settings`, [names]);
    await q(`UPDATE public.email_templates SET subject = 'EDITED' WHERE slug = 'visitor_rating_reminder' AND edition = 'iran' AND locale = 'fa'`);
    const before = await state();
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
    const rows = await q(`SELECT edition, locale, subject, is_active FROM public.email_templates WHERE slug = 'visitor_rating_reminder' ORDER BY 1, 2`);
    expect(rows.map((r) => `${r.edition}/${r.locale}`)).toEqual(['international/en', 'international/fa', 'international/tr', 'iran/en', 'iran/fa', 'iran/tr']);
    expect(rows.find((r) => r.edition === 'iran' && r.locale === 'fa')).toMatchObject({ subject: 'EDITED', is_active: true });
  });
});

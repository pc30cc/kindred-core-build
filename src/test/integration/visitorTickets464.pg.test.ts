// @vitest-environment node
/**
 * 464 — visitor tickets, against a database built by the whole migration
 * chain: off for everyone, the server's alone, one ticket per request and one
 * live conversation per visitor whatever arrives together, what is never
 * matched (another visitor, workspace or channel), and the file run again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { TICKET_MODES, TICKET_SOURCES, ticketReference } from '../../../shared/visitorTickets';
import { FLOW_OUTCOMES } from '../../../shared/widgetFlows';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/464_visitor_tickets.sql'), 'utf8');
type Row = Record<string, unknown>;
interface Made { result: string; ticket?: Row; conversation_created?: boolean; message_id?: string }

suite('464 — visitor tickets (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  let pool: pg.Pool;
  const [ws, other, owner] = [randomUUID(), randomUUID(), randomUUID()];
  const q = async (sql: string, p: unknown[] = []) => (await pool.query(sql, p)).rows as Row[];
  const visitor = () => `v-${randomUUID()}`;
  const session = async (visitorId: string, over: Row = {}) => {
    const row: Row = { workspace_id: ws, visitor_id: visitorId, ...over };
    const keys = Object.keys(row);
    return (await q(`INSERT INTO public.visitor_sessions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(row)))[0].id as string;
  };
  const conversation = async (over: Row = {}) => {
    const row: Row = { workspace_id: ws, status: 'open', metadata: {}, ...over };
    const keys = Object.keys(row);
    return (await q(`INSERT INTO public.conversations (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(row)))[0].id as string;
  };
  const create = async (visitorId: string, over: Row = {}): Promise<Made> => {
    const args: Row = {
      p_workspace_id: ws, p_visitor_id: visitorId, p_client_ticket_id: randomUUID(), p_request_hash: 'a'.repeat(64), p_reference: ticketReference(randomBytes(12)),
      p_subject: 'Broken parcel', p_department_id: null, p_source: 'chat', p_follow_up_of: null, p_contact_id: null, p_visitor_session_id: null,
      p_body: 'Broken parcel\n\nIt came open.', p_message_metadata: { source: 'widget' }, p_conversation_metadata: {}, p_tags: [], p_may_create: true, ...over,
    };
    const keys = Object.keys(args);
    return (await q(`SELECT public.visitor_ticket_create(${keys.map((k, i) => `${k} => $${i + 1}`).join(', ')}) AS made`, Object.values(args)))[0].made as Made;
  };
  const message = async (visitorId: string, workspace = ws) => (await q(
    `SELECT id, created, matched_by FROM public.ensure_active_conversation(p_workspace_id => $1, p_lock_key => $2, p_metadata => '{}')`, [workspace, `visitor:${visitorId}`]))[0];
  const ticketsOf = async (visitorId: string) => q('SELECT * FROM public.visitor_tickets WHERE visitor_id = $1', [visitorId]);
  const conversationsOf = async (visitorId: string) => q(`SELECT id, status FROM public.conversations WHERE metadata->>'visitor_id' = $1`, [visitorId]);
  const state = async () => (await q(`SELECT
      (SELECT md5(string_agg(pg_get_functiondef(oid), '' ORDER BY proname)) FROM pg_proc WHERE proname IN ('visitor_live_conversation', 'visitor_ticket_create', 'ensure_active_conversation', 'admin_reset_operational_tables')) AS functions,
      (SELECT string_agg(conname || pg_get_constraintdef(oid), ',' ORDER BY conrelid::text, conname) FROM pg_constraint
        WHERE conrelid IN ('public.visitor_tickets'::regclass, 'public.widget_settings'::regclass, 'public.widget_flow_runs'::regclass)) AS checks,
      (SELECT string_agg(indexdef, ',' ORDER BY indexname) FROM pg_indexes WHERE tablename = 'visitor_tickets') AS indexes,
      (SELECT count(*)::int FROM pg_policies WHERE tablename = 'visitor_tickets') AS policies,
      (SELECT count(*)::int FROM public.visitor_tickets) AS rows`))[0];

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `visitor_tickets_464_${Date.now()}`);
    pool = new pg.Pool({ connectionString: base.url, max: 8 });
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner464@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner464@example.test') ON CONFLICT DO NOTHING`, [owner]);
    for (const [id, slug] of [[ws, 'w-464'], [other, 'w-464b']]) await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [id, slug, owner]);
  }, 600_000);
  afterAll(async () => { await pool?.end(); await base?.drop(); });

  it('is off for everyone, with a form that may only be an object', async () => {
    await q('INSERT INTO public.widget_settings (workspace_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM public.widget_settings WHERE workspace_id = $1)', [ws]);
    for (const row of await q('SELECT ticket_mode, ticket_form FROM public.widget_settings')) expect(row).toEqual({ ticket_mode: 'off', ticket_form: {} });
    for (const mode of TICKET_MODES) await q('UPDATE public.widget_settings SET ticket_mode = $2 WHERE workspace_id = $1', [ws, mode]);
    await expect(q(`UPDATE public.widget_settings SET ticket_mode = 'always'`)).rejects.toThrow(/ticket_mode_known/);
    await expect(q(`UPDATE public.widget_settings SET ticket_form = '[]'`)).rejects.toThrow(/ticket_form_object/);
    await q(`UPDATE public.widget_settings SET ticket_mode = 'off'`);
  });

  it('is the server\'s alone, and goes with the operational data', async () => {
    expect(await q(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', oid, 'INSERT') AS server, has_table_privilege('anon', oid, 'SELECT') AS anon,
      has_table_privilege('authenticated', oid, 'SELECT') AS member FROM pg_class WHERE oid = 'public.visitor_tickets'::regclass`))
      .toEqual([{ rls: true, server: true, anon: false, member: false }]);
    expect(await q(`SELECT proname, prosecdef, has_function_privilege('service_role', oid, 'EXECUTE') AS server, has_function_privilege('anon', oid, 'EXECUTE') AS anon,
      has_function_privilege('authenticated', oid, 'EXECUTE') AS member FROM pg_proc WHERE proname IN ('visitor_live_conversation', 'visitor_ticket_create', 'ensure_active_conversation') ORDER BY 1`))
      .toEqual(['ensure_active_conversation', 'visitor_live_conversation', 'visitor_ticket_create'].map((proname) => ({ proname, prosecdef: true, server: true, anon: false, member: false })));
    expect(await q(`SELECT count(*)::int AS n FROM unnest(public.admin_reset_operational_tables()) t WHERE t = 'visitor_tickets'`)).toEqual([{ n: 1 }]);
  });

  it('makes one conversation, one ticket and its first message', async () => {
    const v = visitor();
    const made = await create(v, { p_source: 'offline', p_tags: ['offline'] });
    expect(made).toMatchObject({ result: 'created', conversation_created: true, ticket: { subject: 'Broken parcel', source: 'offline', delivered_at: null } });
    const id = made.ticket!.conversation_id;
    expect(await q('SELECT status, subject, tags, metadata FROM public.conversations WHERE id = $1', [id]))
      .toEqual([{ status: 'open', subject: 'Broken parcel', tags: ['offline'], metadata: { visitor_id: v } }]);
    expect(await q('SELECT id, sender_type, body, metadata FROM public.conversation_messages WHERE conversation_id = $1', [id]))
      .toEqual([{ id: made.message_id, sender_type: 'contact', body: 'Broken parcel\n\nIt came open.', metadata: { source: 'widget', visitor_id: v, client_message_id: `ticket:${made.ticket!.id}` } }]);
  });

  it('answers a request sent again with the same ticket, and refuses the key with other content', async () => {
    const v = visitor();
    const key = { p_client_ticket_id: randomUUID() };
    const first = await create(v, key);
    const again = await create(v, { ...key, p_may_create: false });
    expect(again).toMatchObject({ result: 'replayed', message_id: first.message_id, ticket: { id: first.ticket!.id, reference: first.ticket!.reference } });
    expect(await create(v, { ...key, p_request_hash: 'b'.repeat(64) })).toEqual({ result: 'key_reused' });
    // Another visitor's key is their own.
    expect((await create(visitor(), key)).result).toBe('created');
    // Also once it is closed: the answer that was lost, not a second ticket.
    await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [first.ticket!.conversation_id]);
    expect((await create(v, key)).result).toBe('replayed');
    expect(await ticketsOf(v)).toHaveLength(1);
  });

  it('gives one ticket for two clicks, two tabs and a message at the same moment', async () => {
    for (let round = 0; round < 6; round += 1) {
      const v = visitor();
      const key = { p_client_ticket_id: randomUUID() };
      const [a, b, c, m] = await Promise.all([create(v, key), create(v, key), create(v), message(v)]);
      // The message may have been first: its conversation, without a session or
      // a contact, is nobody's yet; with one it is the ticket's (below).
      expect([a.result, b.result, c.result].filter((r) => r === 'created')).toHaveLength(1);
      expect(await ticketsOf(v)).toHaveLength(1);
      expect(await conversationsOf(v)).toHaveLength(1);
      if (!m.created) expect(m).toMatchObject({ matched_by: 'ticket', id: (await ticketsOf(v))[0].conversation_id });
    }
    for (let round = 0; round < 6; round += 1) {
      const v = visitor();
      const own = await session(v);
      const [t, m] = await Promise.all([create(v, { p_visitor_session_id: own }), q(
        `SELECT id, created FROM public.ensure_active_conversation(p_workspace_id => $1, p_lock_key => $2, p_visitor_session_id => $3)`, [ws, `visitor:${v}`, own])]);
      expect(m[0].id).toBe(t.ticket!.conversation_id);
      expect(await q('SELECT 1 FROM public.conversations WHERE visitor_session_id = $1', [own])).toHaveLength(1);
    }
  });

  it('turns the live conversation into the ticket, with no quota asked and its subject kept', async () => {
    for (const status of ['open', 'pending', 'resolved']) {
      const v = visitor();
      const own = await session(v);
      const live = await conversation({ visitor_session_id: own, status, subject: 'Hello' });
      expect(await create(v, { p_may_create: false })).toMatchObject({ result: 'created', conversation_created: false, ticket: { conversation_id: live } });
      expect(await q('SELECT subject FROM public.conversations WHERE id = $1', [live])).toEqual([{ subject: 'Hello' }]);
      expect(await create(v)).toMatchObject({ result: 'ticket_open', ticket: { conversation_id: live } });
    }
  });

  it('has one ticket open for a visitor, also behind a newer conversation of theirs', async () => {
    const v = visitor();
    const { ticket } = await create(v);
    const newer = await conversation({ metadata: { visitor_id: v } });
    await q(`UPDATE public.conversations SET updated_at = now() + interval '1 minute' WHERE id = $1`, [newer]);
    expect(await create(v)).toMatchObject({ result: 'ticket_open', ticket: { id: ticket!.id } });
    expect(await ticketsOf(v)).toHaveLength(1);
    await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [ticket!.conversation_id]);
    expect(await create(v, { p_may_create: false })).toMatchObject({ result: 'created', ticket: { conversation_id: newer } });
  });

  it('gives a message its sender\'s ticket only while that is theirs, and an outreach past it a new conversation', async () => {
    const v = visitor();
    const { conversation_id: id } = (await create(v)).ticket!;
    expect(await message(v)).toMatchObject({ created: false, matched_by: 'ticket', id });
    const [out] = await q(`SELECT id, created FROM public.ensure_active_conversation(p_workspace_id => $1, p_lock_key => $2, p_match_thread_key => $3, p_metadata => $4)`,
      [ws, `visitor:${v}`, `outreach_after:${id}`, { channel_thread_key: `outreach_after:${id}` }]);
    expect(out.created).toBe(true);
    // Somebody else's by now: who sent it does not matter.
    await q(`UPDATE public.conversations SET metadata = '{}' WHERE id = $1`, [id]);
    const next = await message(v);
    expect(next.created).toBe(true);
    expect(next.id).not.toBe(id);
  });

  it('finds the visitor\'s conversation by their contact too, on a second device', async () => {
    const [contact] = await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'A') RETURNING id`, [ws]);
    const live = await conversation({ contact_id: contact.id });
    const second = visitor();
    await session(second, { contact_id: contact.id });
    expect(await create(second)).toMatchObject({ conversation_created: false, ticket: { conversation_id: live } });
  });

  it('asks for the quota only when a conversation has to be made', async () => {
    const v = visitor();
    expect(await create(v, { p_may_create: false })).toEqual({ result: 'needs_quota' });
    expect(await ticketsOf(v)).toEqual([]);
    expect(await conversationsOf(v)).toEqual([]);
  });

  it('never takes another visitor\'s, workspace\'s or channel\'s conversation, nor a closed one', async () => {
    const v = visitor();
    const own = await session(v);
    const theirs = [
      await conversation({ visitor_session_id: await session(visitor()) }),
      await conversation({ workspace_id: other, metadata: { visitor_id: v } }),
      await conversation({ visitor_session_id: own, metadata: { channel: 'telegram' } }),
      await conversation({ visitor_session_id: own, metadata: { channel: 'platform_support' } }),
      await conversation({ visitor_session_id: own, status: 'closed' }),
    ];
    const made = await create(v, { p_visitor_session_id: own });
    expect(made).toMatchObject({ result: 'created', conversation_created: true });
    expect(theirs).not.toContain(made.ticket!.conversation_id);
    // Nor does a message of the same visitor id elsewhere, or of another one here, find it.
    expect(await message(v, other)).toMatchObject({ created: true });
    expect(await message(visitor())).toMatchObject({ created: true });
    expect(await message(v)).toMatchObject({ created: false, matched_by: 'ticket' });
  });

  it('follows a ticket of its own workspace only, and outlives it', async () => {
    const v = visitor();
    const first = await create(v);
    await q(`UPDATE public.conversations SET status = 'closed' WHERE id = $1`, [first.ticket!.conversation_id]);
    const next = await create(v, { p_follow_up_of: first.ticket!.id });
    expect(next.ticket).toMatchObject({ follow_up_of: first.ticket!.id });
    expect((await create(visitor(), { p_workspace_id: other, p_follow_up_of: first.ticket!.id })).ticket).toMatchObject({ follow_up_of: null });
    await q('DELETE FROM public.conversations WHERE id = $1', [first.ticket!.conversation_id]);
    expect(await q('SELECT follow_up_of FROM public.visitor_tickets WHERE id = $1', [next.ticket!.id])).toEqual([{ follow_up_of: null }]);
    expect(await q('SELECT 1 FROM public.visitor_tickets WHERE id = $1', [first.ticket!.id])).toEqual([]);
  });

  it('holds what the code writes, and nothing else', async () => {
    for (const source of TICKET_SOURCES) expect((await create(visitor(), { p_source: source })).result).toBe('created');
    for (const bad of [{ p_source: 'email' }, { p_reference: 'ABC' }, { p_subject: '' }, { p_subject: 'a'.repeat(201) }, { p_request_hash: 'x' }]) {
      const v = visitor();
      await expect(create(v, bad), JSON.stringify(bad)).rejects.toThrow(/violates check constraint/);
      // Nothing is left of it.
      expect(await conversationsOf(v)).toEqual([]);
    }
    const taken = (await create(visitor())).ticket!.reference;
    await expect(create(visitor(), { p_reference: taken })).rejects.toMatchObject({ code: '23505', constraint: 'visitor_tickets_reference' });
    expect((await create(visitor(), { p_workspace_id: other, p_reference: taken })).result).toBe('created');
    const [check] = await q(`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conrelid = 'public.widget_flow_runs'::regclass AND conname = 'widget_flow_runs_outcome_check'`);
    for (const outcome of FLOW_OUTCOMES) expect(check.def).toContain(`'${outcome}'`);
  });

  it('run again it changes nothing', async () => {
    const before = await state();
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});

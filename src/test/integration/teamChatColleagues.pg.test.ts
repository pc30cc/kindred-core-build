// @vitest-environment node
/**
 * The colleague list (GET /api/team-chat/colleagues), a colleague's thread and
 * marking spam, on a database built by the whole chain and the real data layer:
 *
 *   C1  a colleague's unread messages and last message are shown however many
 *       messages were exchanged with others since;
 *   C2  marking spam that the database refuses is an error, never "marked",
 *       and every conversation of the contact is named, past one read;
 *   C3  a thread is read back to its first message, each one once and only
 *       those of the two members.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;
// The first test loads the server's modules, slow on a busy machine.
vi.setConfig({ testTimeout: 60_000 });

const me = randomUUID();
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...await orig<typeof import('../../../server/lib/workspaceAuth.js')>(),
  authorizeWorkspaceAccess: async () => ({ userId: me, role: 'agent' }),
}));

suite('colleague list and spam (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let config: never;
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const ws = randomUUID();
  const [quiet, busy, silent, hidden] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `team_colleagues_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    for (const id of [me, quiet, busy, silent, hidden]) await q(`INSERT INTO public.profiles (id, email) VALUES ($1::uuid, $1::text || '@test.local')`, [id]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 8)}`, me]);
    for (const id of [me, quiet, busy, silent, hidden]) await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'agent') ON CONFLICT DO NOTHING`, [ws, id]);
    await q(`INSERT INTO public.team_messages (workspace_id, sender_id, recipient_id, body, created_at) VALUES
      ($1, $2, $3, 'first', now() - interval '2 days'), ($1, $2, $3, 'please answer', now() - interval '1 day')`, [ws, quiet, me]);
    await q(`INSERT INTO public.team_messages (workspace_id, sender_id, recipient_id, body, read_at, created_at)
      SELECT $1, $2, $3, 'busy ' || n, now(), now() - make_interval(secs => 1000 - n) FROM generate_series(1, 600) n`, [ws, busy, me]);
    // Hidden from each other: not in the list, and their unread line is not counted.
    await q(`INSERT INTO public.workspace_member_hidden_pairs (workspace_id, user_a, user_b) VALUES ($1, LEAST($2::uuid, $3::uuid), GREATEST($2::uuid, $3::uuid))`, [ws, me, hidden]);
    await q(`INSERT INTO public.team_messages (workspace_id, sender_id, recipient_id, body, created_at) VALUES ($1, $2, $3, 'unseen', now() - interval '3 days')`, [ws, hidden, me]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  it('C1 an older unread message stays in the list', async () => {
    const { teamChatRouter } = await import('../../../server/routes/teamChat.js');
    const app = express();
    app.use((req, _res, next) => { (req as unknown as Row).serverConfig = config; next(); });
    app.use('/api/team-chat', teamChatRouter);
    const res = await request(app).get(`/api/team-chat/colleagues?workspace_id=${ws}`);
    expect(res.status).toBe(200);
    const of = (id: string) => (res.body.colleagues as Row[]).find((c) => c.user_id === id);
    expect(of(quiet)).toMatchObject({ unread: 2, last_message: { body: 'please answer', outgoing: false } });
    expect(of(busy)).toMatchObject({ unread: 0, last_message: { body: 'busy 600' } });
    expect(of(hidden)).toBeUndefined();
    expect(JSON.stringify(res.body)).not.toContain('unseen');
    expect(of(silent)).toMatchObject({ unread: 0, last_message: null });
    expect(res.body.total_unread).toBe(2);
    expect((res.body.colleagues as Row[])[0].user_id).toBe(quiet);
  });

  it('C3 a thread is read back page by page', async () => {
    // Three of one moment, where a page ends.
    await q(`UPDATE public.team_messages SET created_at = (SELECT created_at FROM public.team_messages WHERE workspace_id = $1 AND body = 'busy 351')
      WHERE workspace_id = $1 AND body IN ('busy 350', 'busy 352')`, [ws]);
    const { teamChatRouter } = await import('../../../server/routes/teamChat.js');
    const app = express();
    app.use((req, _res, next) => { (req as unknown as Row).serverConfig = config; next(); });
    app.use('/api/team-chat', teamChatRouter);
    const sizes: number[] = [];
    const bodies = new Set<string>();
    let cursor: Record<string, string> | null = {};
    while (cursor && sizes.length < 9) {
      const res = await request(app).get('/api/team-chat/thread').query({ workspace_id: ws, peer_id: busy, limit: '250', ...cursor });
      expect(res.status).toBe(200);
      sizes.push(res.body.messages.length);
      for (const m of res.body.messages as Row[]) bodies.add(String(m.body));
      cursor = res.body.older;
    }
    expect(sizes).toEqual([250, 250, 100]);
    expect(bodies.size).toBe(600);
    expect([...bodies].every((b) => b.startsWith('busy '))).toBe(true);
  });

  it('C2 spam is marked, or an error', async () => {
    const { markSpam, unmarkSpam, clearContactSpamFlag, flagContactAsSpam } = await import('../../../server/services/spam/state.js');
    const contact = randomUUID();
    await q(`INSERT INTO public.contacts (id, workspace_id, name) VALUES ($1, $2, 'S')`, [contact, ws]);
    const rows = await q(`INSERT INTO public.conversations (workspace_id, contact_id) SELECT $1, $2 FROM generate_series(1, 1005) RETURNING id`, [ws, contact]);
    const anonymous = String((await q(`INSERT INTO public.conversations (workspace_id) VALUES ($1) RETURNING id`, [ws]))[0].id);
    const input = { workspaceId: ws, conversationId: String(rows[0].id), operatorId: me };
    expect((await markSpam(config, input)).conversation_ids).toHaveLength(1005);

    for (const table of ['contacts', 'conversations']) {
      await q(`CREATE OR REPLACE FUNCTION public.test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused'; END $$`);
      await q(`CREATE TRIGGER test_refuse BEFORE UPDATE ON public.${table} FOR EACH ROW EXECUTE FUNCTION public.test_refuse()`);
      try {
        await expect(markSpam(config, input)).rejects.toThrow(/refused/);
        await expect(unmarkSpam(config, input)).rejects.toThrow(/refused/);
        await expect(flagContactAsSpam(config, { workspaceId: ws, contactId: contact, operatorId: me })).rejects.toThrow(/refused/);
        if (table === 'contacts') await expect(clearContactSpamFlag(config, { workspaceId: ws, contactId: contact })).rejects.toThrow(/refused/);
        else await expect(markSpam(config, { ...input, conversationId: anonymous })).rejects.toThrow(/refused/);
      } finally {
        await q(`DROP TRIGGER test_refuse ON public.${table}`);
      }
    }
  });
});

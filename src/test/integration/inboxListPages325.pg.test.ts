// @vitest-environment node
/**
 * The Inbox list past one read (DATABASE_MAX_ROWS, 5 here), on a real database
 * built by the whole chain and through the real route:
 *
 *   · an operator's page is cut from their OWN list: finished conversations
 *     colleagues handled never crowd theirs out, and the list agrees with the
 *     tab's number (migration 325);
 *   · `older` leads through the whole list, every row once, rows of one
 *     instant included; it is null at the end;
 *   · a database without the function still answers, as before it.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const MIGRATION = 'database/migrations/325_conversation_inbox_page.sql';
const SIGNATURE = 'public.conversation_inbox_page(uuid, uuid, text[], boolean, boolean, uuid, timestamptz, uuid, integer)';

type Row = Record<string, unknown>;
type Older = { before: string; before_id: string } | null;

vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
}));

suite('the Inbox list, page by page (migration 325)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ali = randomUUID();
  const bahar = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();
  let app: express.Express;
  const tokens: Record<string, string> = {};

  /** A conversation last active `ago` minutes back, `by` the member who answered in it. */
  const conversation = async (f: {
    ago: number; status?: string; assigned?: string | null; by?: string | null; ai?: string | null; spam?: boolean; workspace?: string;
  }) => {
    const id = randomUUID();
    if (f.by !== undefined || f.ai) {
      await q(`INSERT INTO public.conversations (id, workspace_id) VALUES ($1, $2)`, [id, f.workspace ?? ws]);
      await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, body, created_at) VALUES ($1, 'contact', 'hi', now() - interval '3 days')`, [id]);
      if (f.by) {
        await q(`INSERT INTO public.conversation_messages (conversation_id, sender_type, sender_id, body, created_at)
                 VALUES ($1, 'agent', $2, 'answer', now() - interval '2 days')`, [id, f.by]);
      }
    } else {
      await q(`INSERT INTO public.conversations (id, workspace_id) VALUES ($1, $2)`, [id, f.workspace ?? ws]);
    }
    await q(`UPDATE public.conversations
                SET status = $2::public.conversation_status, assigned_to = $3, is_spam = $4,
                    metadata = metadata || $5::jsonb, updated_at = date_trunc('minute', now()) - make_interval(mins => $6)
              WHERE id = $1`,
    [id, f.status ?? 'resolved', f.assigned ?? null, f.spam ?? false, JSON.stringify(f.ai ? { ai_state: f.ai } : {}), f.ago]);
    return id;
  };

  const list = async (user: string, query = '') => {
    const res = await request(app).get(`/api/conversations?workspace_id=${ws}${query}`).set({ Authorization: `Bearer ${tokens[user]}` });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return { ids: (res.body.conversations as Row[]).map((r) => String(r.id)), older: res.body.older as Older, body: res.body as Row };
  };
  const everyPage = async (user: string, query = '') => {
    const pages: string[][] = [];
    let older: Older = null;
    do {
      const at: Older = older;
      const page = await list(user, query + (at ? `&before=${encodeURIComponent(at.before)}&before_id=${at.before_id}` : ''));
      pages.push(page.ids);
      older = page.older;
    } while (older && pages.length < 20);
    expect(older).toBeNull();
    return pages;
  };
  const tabs = async (user: string) => (await request(app).get(`/api/conversations/inbox-tab-counts?workspace_id=${ws}`)
    .set({ Authorization: `Bearer ${tokens[user]}` })).body as Record<string, number>;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `inbox_pages_${Date.now()}`);
    for (const [id, name] of [[owner, 'Owner'], [ali, 'Ali'], [bahar, 'Bahar']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'agent'), ($1, $4, 'agent')`,
      [ws, owner, ali, bahar]);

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
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    for (const id of [owner, ali, bahar]) {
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
    await q(`DELETE FROM public.conversations WHERE workspace_id IN ($1, $2)`, [ws, other]);
  });

  it('an operator\'s finished chats are listed however many newer ones colleagues finished, and the list agrees with the tab', async () => {
    for (let i = 0; i < 12; i++) await conversation({ ago: i, by: bahar });
    const mine = await conversation({ ago: 100, by: ali });
    const mineAssigned = await conversation({ ago: 101, assigned: ali, by: null, status: 'closed' });
    const shared = await conversation({ ago: 102, by: null });
    await conversation({ ago: 103, assigned: bahar, by: null });

    for (const query of ['&status=resolved', '&status=resolved,closed']) {
      const page = await list(ali, query);
      expect(page.ids).toEqual([mine, mineAssigned, shared]);
      expect(page.older).toBeNull();
    }
    expect((await tabs(ali)).resolved).toBe(3);
    expect((await list(ali, '&status=closed')).ids).toEqual([mineAssigned]);
  });

  it('`older` leads through an operator\'s whole list, every row once, rows of one instant included', async () => {
    const own: string[] = [];
    for (let i = 0; i < 12; i++) {
      own.push(await conversation({ ago: Math.floor(i / 4), by: i % 2 ? ali : null }));
      await conversation({ ago: Math.floor(i / 4), by: bahar });
    }
    const open = await conversation({ ago: 50, status: 'open' });
    const pages = await everyPage(ali);
    expect(pages.map((p) => p.length)).toEqual([5, 5, 3]);
    expect(new Set(pages.flat())).toEqual(new Set([...own, open]));
    expect(pages.flat()).toHaveLength(13);
    expect(pages.flat().at(-1)).toBe(open);

    // Rows a microsecond apart: the page starts exactly after the row before.
    await q(`UPDATE public.conversations c SET updated_at = date_trunc('second', now()) - n.n * interval '1 microsecond'
               FROM unnest($1::uuid[]) WITH ORDINALITY AS n(id, n) WHERE c.id = n.id`, [pages.flat()]);
    expect((await everyPage(ali)).flat()).toEqual(pages.flat());
    expect((await everyPage(owner, '&scope=all&limit=4')).flat().filter((id) => pages.flat().includes(id))).toEqual(pages.flat());

    // A smaller page is the client's to ask for.
    const small = await everyPage(ali, '&limit=3');
    expect(small[0]).toHaveLength(3);
    expect(small.flat()).toEqual(pages.flat());
  });

  it('a supervisor\'s full view, the open list and the spam queue go on past one read too', async () => {
    const done: string[] = [];
    for (let i = 0; i < 7; i++) done.push(await conversation({ ago: i, by: i % 2 ? ali : bahar }));
    const open: string[] = [];
    for (let i = 0; i < 7; i++) open.push(await conversation({ ago: i, status: 'open' }));
    const spam: string[] = [];
    for (let i = 0; i < 6; i++) spam.push(await conversation({ ago: i, status: 'open', spam: true }));
    expect((await everyPage(owner, '&status=resolved&scope=all')).flat()).toEqual(done);
    expect((await everyPage(ali, '&status=open')).flat()).toEqual(open);
    expect((await everyPage(ali, '&queue=spam')).flat()).toEqual(spam);
  });

  it('keeps every other rule of the list: spam, the AI\'s own chats, needs-human, assigned to me, another workspace', async () => {
    const ai = await conversation({ ago: 1, status: 'resolved', ai: 'ai_managed' });
    const aiClosed = await conversation({ ago: 2, status: 'closed', ai: 'ai_managed' });
    const needs = await conversation({ ago: 3, status: 'open', ai: 'needs_human' });
    const mine = await conversation({ ago: 4, status: 'open', assigned: ali });
    await conversation({ ago: 5, spam: true });
    await conversation({ ago: 6, status: 'open', assigned: bahar });
    await conversation({ ago: 7, workspace: other });

    expect((await list(ali)).ids).toEqual([needs, mine]);
    expect((await list(ali, '&status=resolved')).ids).toEqual([]);
    expect((await list(ali, '&status=closed')).ids).toEqual([aiClosed]);
    expect((await list(ali, '&needs_human=true')).ids).toEqual([needs]);
    expect((await list(ali, `&assigned_to_me=${ali}`)).ids).toEqual([mine]);
    expect(ai).toBeTruthy();
  });

  it('a targeted read (`ids`) keeps its answer, and a malformed page is refused', async () => {
    const mine = await conversation({ ago: 1, by: ali });
    const theirs = await conversation({ ago: 2, by: bahar });
    const res = await list(ali, `&ids=${mine},${theirs}`);
    expect(res.ids).toEqual([mine]);
    expect(res.body).not.toHaveProperty('older');
    for (const bad of ['&before=yesterday&before_id=x', '&before=2026-12-01T00:00:00Z', '&limit=0', '&limit=1001', '&limit=ten']) {
      expect((await request(app).get(`/api/conversations?workspace_id=${ws}${bad}`).set({ Authorization: `Bearer ${tokens[ali]}` })).status).toBe(400);
    }
  });

  it('325 runs twice, is the backend\'s alone, and without it the list answers as before', async () => {
    await chain.db.query(readFileSync(MIGRATION, 'utf8'));
    expect(await q(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS service, has_function_privilege('anon', $1, 'EXECUTE') AS anon,
                           has_function_privilege('authenticated', $1, 'EXECUTE') AS authenticated`, [SIGNATURE]))
      .toEqual([{ service: true, anon: false, authenticated: false }]);

    const mine = await conversation({ ago: 1, by: ali });
    await conversation({ ago: 2, by: bahar });
    await q(`DROP FUNCTION ${SIGNATURE}`);
    try {
      expect((await list(ali, '&status=resolved')).ids).toEqual([mine]);
    } finally {
      await chain.db.query(readFileSync(MIGRATION, 'utf8'));
    }
  });
});

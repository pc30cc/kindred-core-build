// @vitest-environment node
/**
 * "Send & wait" and "Send & resolve" on a real database built by the whole
 * chain (migration 403): the function moves the conversation itself, only from
 * a status it may leave, and never past a customer who has written again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

suite('the status after a reply (migration 403)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const owner = randomUUID();
  const ws = randomUUID();

  const conversation = async (status: string) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status) VALUES ($1, $2, $3::public.conversation_status)`, [id, ws, status]);
    return id;
  };
  const message = async (cid: string, sender: string, at: string) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversation_messages (id, conversation_id, sender_type, body, created_at) VALUES ($1, $2, $3, 'text', $4)`, [id, cid, sender, at]);
    return id;
  };
  const apply = async (cid: string, target: string, from: string[], after: string | null, workspace = ws) =>
    (await q(`SELECT changed, new_status, blocked_reason FROM public.conversation_apply_post_send_action($1, $2, $3, $4, $5)`, [workspace, cid, target, from, after]))[0];
  const statusOf = async (cid: string) => (await q(`SELECT status::text AS status FROM public.conversations WHERE id = $1`, [cid]))[0].status;

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `post_send_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it.each([
    ['resolved', ['open', 'pending'], 'open'],
    ['resolved', ['open', 'pending'], 'pending'],
    ['pending', ['open'], 'open'],
  ])('moves to %s from %s (was %s)', async (target, from, was) => {
    const cid = await conversation(was);
    await message(cid, 'contact', '2026-01-01T10:00:00Z');
    const reply = await message(cid, 'agent', '2026-01-01T10:01:00Z');
    expect(await apply(cid, target, from, reply)).toEqual({ changed: true, new_status: target, blocked_reason: null });
    expect(await statusOf(cid)).toBe(target);
  });

  it('stays open when the customer has written again', async () => {
    const cid = await conversation('open');
    const reply = await message(cid, 'agent', '2026-01-01T10:01:00Z');
    await message(cid, 'contact', '2026-01-01T10:02:00Z');
    expect(await apply(cid, 'resolved', ['open', 'pending'], reply)).toEqual({ changed: false, new_status: 'open', blocked_reason: 'customer_replied' });
    expect(await statusOf(cid)).toBe('open');
  });

  it('leaves a status it may not leave, and another workspace\'s conversation', async () => {
    const closed = await conversation('closed');
    expect(await apply(closed, 'pending', ['open'], null)).toEqual({ changed: false, new_status: 'closed', blocked_reason: 'status_conflict' });
    const open = await conversation('open');
    expect(await apply(open, 'resolved', ['open'], null, randomUUID())).toEqual({ changed: false, new_status: null, blocked_reason: 'not_found' });
    expect(await statusOf(open)).toBe('open');
  });

  it('is the backend\'s alone', async () => {
    const [row] = await q(`SELECT has_function_privilege('service_role', f, 'EXECUTE') AS service, has_function_privilege('anon', f, 'EXECUTE') AS anon,
                                  has_function_privilege('authenticated', f, 'EXECUTE') AS authenticated
                             FROM (SELECT 'public.conversation_apply_post_send_action(uuid, uuid, text, text[], uuid)'::regprocedure AS f) x`);
    expect(row).toEqual({ service: true, anon: false, authenticated: false });
  });
});

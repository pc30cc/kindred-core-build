// @vitest-environment node
/**
 * Blocking a visitor (migration 467; docs/VISITOR_BLOCKS.md) through the real
 * widget, Inbox and block routes, on a database built by the whole chain:
 * who is refused and who is not, the address only when asked for, a customer
 * of a channel, the way back, the report into the operator's support chat,
 * and a database without 467.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import request from 'supertest';
import { applyMigrationSql } from './pgMigrationChain';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

vi.mock('../../../server/services/push/index.js', async (original) => ({
  ...(await original<object>()), notifyInboundMessage: async () => {},
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/467_visitor_blocks.sql'), 'utf8');
const ORIGIN = 'https://shop.example';

suite('blocking a visitor (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let ws: string;
  let other: string;
  let tokenOf: (workspace: string) => string;
  let credential: (visitor: string, workspace: string) => string;
  let hashIp: (ip: string) => string | null;
  let address = '45.33.60.1';
  let tests = 0;
  const q = (sql: string, params: unknown[] = []) => world.q(sql, params);

  const writes = (visitor: string, workspace = ws, path = '/message', body: Row = {}) => request(world.app)
    .post(`/api/widget${path}`).set('Origin', ORIGIN).set('X-Widget-Token', tokenOf(workspace)).set('X-Forwarded-For', address)
    .set('x-widget-visitor', credential(visitor, workspace))
    .send({ workspace_id: workspace, message: 'Hello', client_message_id: randomUUID(), ...body });
  async function chats(visitor: string, workspace = ws): Promise<string> {
    const res = await writes(visitor, workspace);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    return res.body.conversation_id as string;
  }
  const api = (path: string, body: Row) => world.post(`/api/visitor-blocks${path}`, { workspace_id: ws, ...body });
  const list = async () => (await world.get(`/api/visitor-blocks?workspace_id=${ws}`)).body.blocks as Row[];
  const row = async (id: string) => (await q('SELECT is_spam, visitor_blocked_at FROM public.conversations WHERE id = $1', [id]))[0];
  const said = async (id: string) => Number((await q(`SELECT count(*) AS n FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'contact'`, [id]))[0].n);

  beforeAll(async () => {
    process.env.PLUGIN_SECRETS_MASTER_KEY = 'a'.repeat(64);
    world = await createTranslationPgWorld(DSN!, 'visitor_blocks');
    ws = world.ws;
    const { refuseBlockedVisitor } = await import('../../../server/services/visitorBlocks.js');
    world.app.use('/api/widget', refuseBlockedVisitor, (await import('../../../server/routes/widget.js')).widgetRouter);
    world.app.use('/api/visitor-blocks', (await import('../../../server/routes/visitorBlocks.js')).visitorBlocksRouter);
    const { createSessionToken } = await import('../../../server/services/widget/security.js');
    const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
    ({ hashIp } = await import('../../../server/utils/clientIp.js'));
    tokenOf = (workspace) => createSessionToken(workspace, ORIGIN);
    credential = (v, w) => issueVisitorCredential({ v, w, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600 });
    other = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Next door', $2, $3)`, [other, `next-${other.slice(0, 8)}`, world.owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id, enabled) VALUES ($1, true) ON CONFLICT DO NOTHING`, [other]);
    await q(`UPDATE public.widget_settings SET chat_enabled = true, locale = 'en'`);
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.widget_prechat_settings (workspace_id, require_email) VALUES ($1, false) ON CONFLICT (workspace_id) DO UPDATE SET require_email = false`, [id]);
    }
  }, 600_000);
  afterAll(async () => { await world?.close(); });
  beforeEach(async () => {
    address = `45.33.60.${++tests}`;
    await q('DELETE FROM public.visitor_blocks');
  });

  it('refuses everything the blocked visitor sends, here and only here', async () => {
    const [visitor, someone] = [randomUUID(), randomUUID()];
    const id = await chats(visitor);
    const elsewhere = await chats(visitor, other);
    const res = await api('/block', { conversation_id: id });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toMatchObject({ ok: true, conversation_ids: [id], ip_blocked: false });
    expect(await row(id)).toEqual({ is_spam: true, visitor_blocked_at: expect.any(Date) });

    for (const [path, body] of [['/message', {}], ['/message', { conversation_id: id }], ['/offline-messages', {}], ['/callback/request', {}], ['/attachments/init', {}], ['/call-queue/enqueue', {}], ['/tickets', {}]] as const) {
      const refused = await writes(visitor, ws, path, body);
      expect([path, refused.status, refused.body.code]).toEqual([path, 403, 'visitor_blocked']);
    }
    expect(await said(id)).toBe(1);
    // Someone else on the same address, and the same browser in another workspace.
    await chats(someone);
    expect(await chats(visitor, other)).toBe(elsewhere);
    // The inbox and the apps read the mark on the row.
    const listed = (await world.get(`/api/conversations?workspace_id=${ws}&scope=all&queue=spam&ids=${id}`)).body.conversations as Row[];
    expect(listed[0].visitor_blocked_at).toBeTruthy();
  });

  it('is one block however often it is asked, and is taken back whole', async () => {
    const visitor = randomUUID();
    const id = await chats(visitor);
    const answers = await Promise.all([1, 2, 3].map(() => api('/block', { conversation_id: id })));
    expect(answers.map((a) => a.status)).toEqual([200, 200, 200]);
    const blocks = await list();
    expect(blocks).toHaveLength(1);
    expect(blocks[0]).toEqual({ id: answers[0].body.block_id, conversation_id: id, label: expect.anything(), ip_blocked: false, blocked_by_name: 'Owner', created_at: expect.any(String) });

    const back = await api('/unblock', { block_id: blocks[0].id });
    expect([back.status, back.body.conversation_ids]).toEqual([200, [id]]);
    expect(await list()).toEqual([]);
    expect(await row(id)).toEqual({ is_spam: false, visitor_blocked_at: null });
    await chats(visitor);

    await api('/block', { conversation_id: id });
    expect((await api('/unblock', { conversation_id: id })).status).toBe(200);
    await chats(visitor);
  });

  it('blocks the address only when asked to, as a hash', async () => {
    const [visitor, neighbour] = [randomUUID(), randomUUID()];
    const id = await chats(visitor);
    await q(`INSERT INTO public.visitor_sessions (workspace_id, visitor_id, ip_hash, last_seen_at) SELECT $1, $2, $3, now()
      WHERE NOT EXISTS (SELECT 1 FROM public.visitor_sessions WHERE workspace_id = $1 AND visitor_id = $2)`, [ws, visitor, hashIp(address)]);
    await q('UPDATE public.visitor_sessions SET ip_hash = $3 WHERE workspace_id = $1 AND visitor_id = $2', [ws, visitor, hashIp(address)]);
    const res = await api('/block', { conversation_id: id, with_ip: true });
    expect(res.body.ip_blocked).toBe(true);
    const refused = await writes(neighbour);
    expect([refused.status, refused.body.code]).toEqual([403, 'visitor_blocked']);
    expect(JSON.stringify(await list())).not.toContain(String(hashIp(address)));
    address = '45.33.61.200';
    await chats(neighbour);
  });

  it('stores nothing from a blocked customer of a channel', async () => {
    const [installation] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id) VALUES ($1, 'telegram') RETURNING id`, [ws]);
    const [integration] = await q(`INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status)
      VALUES ($1, $2, 'telegram', $3, 'connected') RETURNING id`, [ws, installation.id, randomUUID().replace(/-/g, '')]);
    const { processInboundMessage } = await import('../../../server/services/channels/inboundProcessing.js');
    let event = 0;
    const from = (chat: string) => processInboundMessage(world.config, {
      provider: 'telegram', workspaceId: ws, integrationId: integration.id, providerEventId: String(++event), externalChatId: chat, externalUserId: chat,
      senderName: 'Customer', senderUsername: null, senderLanguage: 'en', text: 'Hi', attachments: [],
    } as never);
    const first = await from('501');
    expect(first.status).toBe('processed');
    expect((await api('/block', { conversation_id: first.conversationId })).status).toBe(200);
    expect((await from('501')).status).toBe('ignored');
    expect(await said(first.conversationId!)).toBe(1);
    expect((await from('502')).status).toBe('processed');
    await api('/unblock', { conversation_id: first.conversationId });
    expect((await from('501')).status).toBe('processed');
  });

  it('names nobody who is not theirs', async () => {
    const elsewhere = await chats(randomUUID(), other);
    expect((await api('/block', { conversation_id: elsewhere })).status).toBe(404);
    expect((await api('/unblock', { conversation_id: elsewhere })).status).toBe(404);
    expect((await api('/report', { conversation_id: elsewhere, reason: 'spam' })).status).toBe(404);
    const [bare] = await q(`INSERT INTO public.conversations (workspace_id, status) VALUES ($1, 'open') RETURNING id`, [ws]);
    const nobody = await api('/block', { conversation_id: bare.id });
    expect([nobody.status, nobody.body.error]).toEqual([409, 'visitor_not_blockable']);
    expect((await request(world.app).post('/api/visitor-blocks/block').send({ workspace_id: ws, conversation_id: bare.id })).status).toBe(401);
    expect((await request(world.app).get(`/api/visitor-blocks?workspace_id=${ws}`)).status).toBe(401);
  });

  it('puts the report in the operator\'s own support chat', async () => {
    const id = await chats(randomUUID());
    await q('UPDATE public.platform_support_settings SET enabled = true, workspace_id = $1', [other]);
    const res = await api('/report', { conversation_id: id, reason: 'threat', note: ' They said they would come here. ', locale: 'fa' });
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    const [line] = await q(`SELECT m.body FROM public.conversation_messages m JOIN public.platform_support_threads t ON t.conversation_id = m.conversation_id WHERE t.user_id = $1 ORDER BY m.created_at DESC LIMIT 1`, [world.owner]);
    expect(line.body).toContain('تهدید یا خشونت');
    expect(line.body).toContain(id);
    expect(line.body).toContain('They said they would come here.');
    expect((await api('/report', { conversation_id: id, reason: 'bored' })).status).toBe(400);
    // The operator is nobody's visitor: support cannot block them out of it.
    const [thread] = await q('SELECT conversation_id FROM public.platform_support_threads WHERE user_id = $1', [world.owner]);
    expect((await q('SELECT public.visitor_block($1, $2, $3, false) AS r', [other, thread.conversation_id, world.owner]))[0].r).toEqual({ outcome: 'not_a_visitor' });
  });

  it('is the server\'s alone, and the file runs again', async () => {
    await applyMigrationSql(world.base.db, SQL);
    expect(await q(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', oid, 'INSERT') AS server, has_table_privilege('anon', oid, 'SELECT') AS anon,
      has_table_privilege('authenticated', oid, 'SELECT') AS member FROM pg_class WHERE oid = 'public.visitor_blocks'::regclass`))
      .toEqual([{ rls: true, server: true, anon: false, member: false }]);
    expect(await q(`SELECT DISTINCT has_function_privilege('anon', oid, 'EXECUTE') OR has_function_privilege('authenticated', oid, 'EXECUTE') AS open FROM pg_proc WHERE proname IN ('visitor_block', 'visitor_unblock', 'visitor_is_blocked')`))
      .toEqual([{ open: false }]);
    expect(await q(`SELECT count(*)::int AS n FROM unnest(public.admin_reset_operational_tables()) t WHERE t = 'visitor_blocks'`)).toEqual([{ n: 1 }]);
  });

  // Last: it takes 467 out of the database.
  it('blocks nobody on a database without 467', async () => {
    const visitor = randomUUID();
    const id = await chats(visitor);
    await q('DROP FUNCTION public.visitor_block(uuid, uuid, uuid, boolean), public.visitor_unblock(uuid, uuid, uuid), public.visitor_is_blocked(uuid, text, uuid, text)');
    await q('DROP TABLE public.visitor_blocks');
    await chats(visitor);
    const res = await api('/block', { conversation_id: id });
    expect([res.status, res.body.error]).toEqual([409, 'visitor_blocks_migration_required']);
    expect(await list()).toEqual([]);
  });
});

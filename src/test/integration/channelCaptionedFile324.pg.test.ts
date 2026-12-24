// @vitest-environment node
/**
 * An operator's file with a caption, on a messaging channel, on a real
 * database built by the whole chain and through the real send route: the
 * customer gets one delivery, the file with the text as its caption
 * (migration 324). A text reply is still queued by the database with the
 * message itself; when the file cannot leave, nothing does: the message says
 * that it was not delivered, and the send is not reported as accepted.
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
const state = vi.hoisted(() => ({ apiBase: 'https://api.example.test' }));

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
vi.mock('../../../server/services/calls/rtcResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/rtcResolver.js')>()),
  resolveSelfApiBaseUrl: async () => state.apiBase,
}));

suite('a captioned file on a messaging channel (migration 324)', () => {
  let chain: FullChainDatabase;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const ws = randomUUID();
  const integrations: Record<string, string> = {};
  let app: express.Express;
  let token = '';

  const channelConversation = async (channel: string) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status, metadata)
             VALUES ($1, $2, 'open', jsonb_build_object('channel', $3::text, 'channel_integration_id', $4::text, 'channel_chat_id', '4242'))`,
    [id, ws, channel, integrations[channel]]);
    return id;
  };
  const uploaded = async (cid: string) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversation_attachments
               (id, workspace_id, conversation_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, uploaded_by_id, status)
             VALUES ($1, $2, $3, 'local', $4, 'invoice.pdf', 'application/pdf', 5, 'agent', $5, 'uploaded')`,
    [id, ws, cid, `workspace/${ws}/attachments/${id}.pdf`, owner]);
    return id;
  };
  const send = (body: Row) => request(app).post('/api/conversations/send-message')
    .set({ Authorization: `Bearer ${token}` }).send({ workspace_id: ws, ...body });
  const jobs = () => q(`SELECT job_type, payload->>'text' AS text, payload->'attachments' AS attachments
                          FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `captioned_file_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `p-${owner.slice(0, 8)}@test.local`]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner')`, [ws, owner]);
    for (const channel of ['telegram', 'bale', 'whatsapp', 'instagram', 'x']) {
      const [installation] = await q(`INSERT INTO public.workspace_plugin_installations (workspace_id, plugin_id) VALUES ($1, $2) RETURNING id`, [ws, channel]);
      const [integration] = await q(`INSERT INTO public.channel_integrations (workspace_id, installation_id, provider, public_integration_id, status)
                                     VALUES ($1, $2, $3, $4, 'connected') RETURNING id`, [ws, installation.id, channel, randomUUID()]);
      integrations[channel] = String(integration.id);
    }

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
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    token = (await createSession(config as never, { userId: owner, email: `p-${owner.slice(0, 8)}@test.local` })).token;
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    state.apiBase = 'https://api.example.test';
    await q(`DELETE FROM public.conversations WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
  });

  it.each(['telegram', 'bale', 'whatsapp', 'instagram', 'x'])('%s: one delivery, the file with the text as its caption', async (channel) => {
    const cid = await channelConversation(channel);
    const attachment = await uploaded(cid);
    const res = await send({ conversation_id: cid, body: 'Here is your invoice', attachment_id: attachment });
    expect(res.status).toBe(200);
    expect(res.body.delivery).toEqual({ accepted: true, result: 'enqueued' });
    const queued = await jobs();
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ job_type: `${channel}_outbound_media`, text: 'Here is your invoice' });
    expect(queued[0].attachments).toEqual([expect.objectContaining({ kind: 'document', file_name: 'invoice.pdf' })]);
    expect(String((queued[0].attachments as Row[])[0].url)).toContain(`/api/conversation-attachments/${attachment}/public?`);
  });

  it('a file on its own, and a text on its own, leave as before', async () => {
    const cid = await channelConversation('telegram');
    expect((await send({ conversation_id: cid, body: '', attachment_id: await uploaded(cid) })).body.delivery).toEqual({ accepted: true, result: 'enqueued' });
    expect(await jobs()).toEqual([expect.objectContaining({ job_type: 'telegram_outbound_media', text: '' })]);

    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
    // The database queued the text with the message; the route only finds it.
    expect((await send({ conversation_id: cid, body: 'Hello' })).body.delivery).toEqual({ accepted: true, result: 'already_enqueued' });
    expect(await jobs()).toEqual([expect.objectContaining({ job_type: 'telegram_outbound_message', text: 'Hello' })]);
  });

  it('a replay queues the file the original request did not get to, and never a second time', async () => {
    const cid = await channelConversation('telegram');
    const body = { conversation_id: cid, body: 'Here is your invoice', attachment_id: await uploaded(cid), client_message_id: `cm-${randomUUID()}` };
    expect((await send(body)).status).toBe(200);
    // As if the request had ended between the message and its delivery.
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
    for (const result of ['enqueued', 'already_enqueued']) {
      const again = await send(body);
      expect(again.body).toMatchObject({ duplicate: true, delivery: { accepted: true, result } });
      expect(await jobs()).toEqual([expect.objectContaining({ job_type: 'telegram_outbound_media', text: 'Here is your invoice' })]);
    }
  });

  it('a repeated request does not call a file undelivered that is on its way, or that the channel took', async () => {
    const cid = await channelConversation('telegram');
    const body = { conversation_id: cid, body: 'Here is your invoice', attachment_id: await uploaded(cid), client_message_id: `cm-${randomUUID()}` };
    expect((await send(body)).body.delivery).toEqual({ accepted: true, result: 'enqueued' });
    const outcome = () => q(`SELECT metadata->>'channel_delivery' AS outcome FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]);
    state.apiBase = '';
    expect((await send(body)).body.delivery).toEqual({ accepted: true, result: 'already_enqueued' });
    expect(await outcome()).toEqual([{ outcome: null }]);

    // Its job is long gone, and the channel had taken it.
    await q(`UPDATE public.conversation_messages SET metadata = metadata || '{"channel_delivery":"sent"}' WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]);
    await q(`DELETE FROM public.channel_jobs WHERE workspace_id = $1`, [ws]);
    await send(body);
    expect(await outcome()).toEqual([{ outcome: 'sent' }]);
  });

  it('an id that is no file of this chat: nothing leaves, and the message says so', async () => {
    const cid = await channelConversation('telegram');
    const res = await send({ conversation_id: cid, body: 'Hello', attachment_id: randomUUID() });
    expect(res.status).toBe(200);
    expect(res.body.delivery).toEqual({ accepted: false, result: 'attachment_unavailable' });
    expect(res.body.message.metadata).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'attachment_fetch_failed' });
    expect(res.body.message.metadata).not.toHaveProperty('attachment_id');
    expect(await jobs()).toEqual([]);
  });

  it('a file that cannot leave keeps its text with it, and "send and resolve" keeps the chat open', async () => {
    state.apiBase = '';
    const cid = await channelConversation('telegram');
    const body = { conversation_id: cid, body: 'Hello', attachment_id: await uploaded(cid), client_message_id: `cm-${randomUUID()}`, post_send_action: 'resolve' };
    const res = await send(body);
    expect(res.status).toBe(200);
    expect(res.body.delivery).toEqual({ accepted: false, result: 'base_url_unresolved' });
    expect(await jobs()).toEqual([]);
    expect(res.body.post_send).toMatchObject({ changed: false, blocked: 'delivery_failed' });
    expect(await q(`SELECT status::text FROM public.conversations WHERE id = $1`, [cid])).toEqual([{ status: 'open' }]);
    // The thread says so on the message itself.
    expect(res.body.message.metadata).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'attachment_fetch_failed' });
    expect(await q(`SELECT metadata->>'channel_delivery_error' AS code FROM public.conversation_messages WHERE conversation_id = $1 AND sender_type = 'agent'`, [cid]))
      .toEqual([{ code: 'attachment_fetch_failed' }]);
    // Asked again, the answer is the same.
    expect((await send(body)).body.delivery).toEqual({ accepted: false, result: 'already_enqueued' });
    expect(await q(`SELECT status::text FROM public.conversations WHERE id = $1`, [cid])).toEqual([{ status: 'open' }]);
  });

  it('the thread says when its channel takes no replies, and only then', async () => {
    const cid = await channelConversation('telegram');
    const thread = async (query = '') => (await request(app).get(`/api/conversations/${cid}/messages${query}`)
      .set({ Authorization: `Bearer ${token}` })).body as Row;
    const status = (value: string) => q(`UPDATE public.channel_integrations SET status = $2 WHERE id = $1`, [integrations.telegram, value]);
    await send({ conversation_id: cid, body: 'Hello' });
    expect(await thread()).not.toHaveProperty('channel_disconnected');
    try {
      await status('disconnected');
      expect((await thread()).channel_disconnected).toBe(true);
      expect(await thread(`?before=${encodeURIComponent(new Date().toISOString())}&before_id=${randomUUID()}`)).not.toHaveProperty('channel_disconnected');
      // One that reported an error still tries to send.
      await status('error');
      expect(await thread()).not.toHaveProperty('channel_disconnected');
    } finally {
      await status('connected');
    }
    // An integration that is gone.
    await q(`UPDATE public.conversations SET metadata = metadata || jsonb_build_object('channel_integration_id', $2::text) WHERE id = $1`, [cid, randomUUID()]);
    expect((await thread()).channel_disconnected).toBe(true);
    // The website's own chat has none.
    await q(`UPDATE public.conversations SET metadata = '{}' WHERE id = $1`, [cid]);
    expect(await thread()).not.toHaveProperty('channel_disconnected');
  });

  it('only the backend may run the function, and a second run of 324 changes nothing', async () => {
    const { readFileSync } = await import('node:fs');
    await chain.db.query(readFileSync('database/migrations/324_channel_captioned_file_one_delivery.sql', 'utf8'));
    expect(await q(`SELECT has_function_privilege('service_role', f, 'EXECUTE') AS service, has_function_privilege('anon', f, 'EXECUTE') AS anon,
                           has_function_privilege('authenticated', f, 'EXECUTE') AS authenticated, p.prosecdef AS definer
                      FROM (VALUES ('public.channel_enqueue_outbound_message()')) v(f) JOIN pg_proc p ON p.oid = v.f::regprocedure`))
      .toEqual([{ service: true, anon: false, authenticated: false, definer: true }]);
  });
});

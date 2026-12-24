// @vitest-environment node
/**
 * A chat file goes with its row, on a real database built by the whole chain,
 * the real routes and the local storage provider:
 *
 *   · "Delete all conversations" removes the files of the conversations it
 *     deletes and frees them from the workspace's storage number, past one
 *     read (DATABASE_MAX_ROWS, 5 here), and touches no other file;
 *   · a file storage will not delete is logged, never a conversation kept;
 *   · a file the operator takes out of the composer goes, also when its
 *     upload was still on its way.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import request from 'supertest';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;

const state = vi.hoisted(() => ({ beforeUpload: null as null | (() => Promise<void>) }));
vi.mock('../../../server/services/storage/index.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/storage/index.js')>();
  return {
    ...real,
    uploadFile: async (...args: Parameters<typeof real.uploadFile>) => {
      await state.beforeUpload?.();
      return real.uploadFile(...args);
    },
  };
});

suite('chat files go with their rows', () => {
  let chain: FullChainDatabase;
  const dir = mkdtempSync(join(tmpdir(), 'chat-files-'));
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const owner = randomUUID();
  const agent = randomUUID();
  const ws = randomUUID();
  const other = randomUUID();
  let app: express.Express;
  let config: Row;
  const tokens: Record<string, string> = {};
  const as = (user: string) => ({ Authorization: `Bearer ${tokens[user]}` });

  const useStorage = (provider: string) => q(
    `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ provider, config: { local_path: dir, public_url: 'http://127.0.0.1:9/storage' } })],
  );
  const conversation = async (workspace = ws) => {
    const id = randomUUID();
    await q(`INSERT INTO public.conversations (id, workspace_id, status) VALUES ($1, $2, 'open')`, [id, workspace]);
    return id;
  };
  /** A stored file of `bytes` bytes with its attachment row. */
  const file = async (conversationId: string | null, bytes: number, workspace = ws) => {
    const { uploadFile } = await import('../../../server/services/storage/index.js');
    const key = `workspace/${workspace}/attachments/chat/2026/12/${randomUUID()}-photo.png`;
    const stored = await uploadFile(config as never, { workspaceId: workspace, fileKey: key, data: Buffer.alloc(bytes, 1), contentType: 'image/png' });
    expect(stored.success).toBe(true);
    await q(`INSERT INTO public.conversation_attachments (workspace_id, conversation_id, storage_provider, storage_path, file_name, mime_type, size_bytes, uploaded_by_type, status)
             VALUES ($1, $2, 'local', $3, 'photo.png', 'image/png', $4, 'contact', 'attached')`, [workspace, conversationId, key, bytes]);
    return key;
  };
  const onDisk = (key: string) => existsSync(join(dir, key));
  const used = async (workspace = ws) => Number((await q(`SELECT coalesce(sum(storage_bytes), 0) AS n FROM public.workspace_usage_counters WHERE workspace_id = $1`, [workspace]))[0].n);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `chat_files_${Date.now()}`);
    for (const id of [owner, agent]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Member')`, [id, `p-${id.slice(0, 8)}@test.local`]);
    }
    for (const id of [ws, other]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
    }
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role) VALUES ($1, $2, 'owner'), ($1, $3, 'agent')`, [ws, owner, agent]);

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
    config = { ...(await import('../../../server/config.js')).loadConfig(), selfHostBillingUnlimited: true };
    const { conversationsRouter } = await import('../../../server/routes/conversations.js');
    const { conversationAttachmentsRouter } = await import('../../../server/routes/conversationAttachments.js');
    const { createSession } = await import('../../../server/services/auth/sessions.js');
    app = express();
    app.use(express.json());
    app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
    app.use('/api/conversations', conversationsRouter);
    app.use('/api/conversation-attachments', conversationAttachmentsRouter);
    for (const id of [owner, agent]) {
      tokens[id] = (await createSession(config as never, { userId: id, email: `p-${id.slice(0, 8)}@test.local` })).token;
    }
  }, 600_000);

  afterAll(async () => {
    delete process.env.DATABASE_MAX_ROWS;
    rmSync(dir, { recursive: true, force: true });
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    state.beforeUpload = null;
    await useStorage('local');
    for (const table of ['conversations', 'conversation_attachments', 'storage_usage_logs', 'workspace_usage_counters']) {
      await q(`DELETE FROM public.${table} WHERE workspace_id IN ($1, $2)`, [ws, other]);
    }
  });

  const deleteAll = () => request(app).delete('/api/conversations').set(as(owner)).send({ workspace_id: ws });

  it('deleting every conversation deletes their files and frees the storage they used, and no other file', async () => {
    const many = await conversation();
    const keys: string[] = [];
    for (let i = 0; i < 7; i++) keys.push(await file(many, 100));
    keys.push(await file(await conversation(), 40));
    await conversation();
    const teamChat = await file(null, 9);
    const elsewhere = await file(await conversation(other), 11, other);
    expect(await used()).toBe(749);

    const res = await deleteAll();
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(res.body).toEqual({ deleted: 3 });
    expect(keys.filter(onDisk)).toEqual([]);
    expect(await used()).toBe(9);
    expect([onDisk(teamChat), onDisk(elsewhere), await used(other)]).toEqual([true, true, 11]);
  });

  it('a file storage will not delete never keeps the conversations, and is logged', async () => {
    const key = await file(await conversation(), 10);
    await useStorage('unknown_vendor');
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect((await deleteAll()).body).toEqual({ deleted: 1 });
      expect(warned.mock.calls.some(([m]) => /1 file\(s\)/.test(String(m)))).toBe(true);
    } finally {
      warned.mockRestore();
    }
    expect(onDisk(key)).toBe(true);
  });

  /** The composer's own steps: reserve a file, upload it. */
  const reserve = async (conversationId: string) => {
    const init = await request(app).post('/api/conversation-attachments/init').set(as(agent))
      .send({ workspace_id: ws, conversation_id: conversationId, file_name: 'photo.png', mime_type: 'image/png', size_bytes: 6 });
    expect(init.status, JSON.stringify(init.body)).toBe(200);
    const id = String(init.body.attachment_id);
    return { id, key: String((await q(`SELECT storage_path FROM public.conversation_attachments WHERE id = $1`, [id]))[0].storage_path) };
  };
  const upload = (id: string) => request(app).post(`/api/conversation-attachments/${id}/upload`).set(as(agent))
    .send({ workspace_id: ws, data: Buffer.from('a file').toString('base64') });
  const remove = (id: string, user = agent) => request(app).delete(`/api/conversation-attachments/${id}?workspace_id=${ws}`).set(as(user));

  it('a file taken out of the composer is deleted from storage, by its uploader only', async () => {
    const { id, key } = await reserve(await conversation());
    expect((await upload(id)).status).toBe(200);
    expect([onDisk(key), await used()]).toEqual([true, 6]);

    expect((await remove(id, owner)).status).toBe(403);
    expect(onDisk(key)).toBe(true);

    expect((await remove(id)).body).toEqual({ ok: true });
    expect([onDisk(key), await used()]).toEqual([false, 0]);
  });

  it('so is one taken out while its upload was on its way', async () => {
    const { id, key } = await reserve(await conversation());
    state.beforeUpload = async () => { expect((await remove(id)).status).toBe(200); };
    expect((await upload(id)).status).toBe(200);
    expect([onDisk(key), await used()]).toEqual([false, 0]);
  });

  it('a file a message carries stays, whatever the composer still shows', async () => {
    const cid = await conversation();
    const { id, key } = await reserve(cid);
    expect((await upload(id)).status).toBe(200);
    expect((await request(app).post('/api/conversations/send-message').set(as(agent)).send({ workspace_id: ws, conversation_id: cid, attachment_id: id })).status).toBe(200);

    const res = await remove(id);
    expect([res.status, res.body.error]).toEqual([409, 'attachment_in_use']);
    expect([onDisk(key), await used()]).toEqual([true, 6]);
    expect(await q(`SELECT status FROM public.conversation_attachments WHERE id = $1`, [id])).toEqual([{ status: 'attached' }]);
  });
});

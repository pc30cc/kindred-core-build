// @vitest-environment node
/**
 * A customer's file on a messaging channel is one row, one object and counted
 * once, however often the worker sends it (it sends a file again whose answer
 * it did not get), on a database built by the whole chain and through the real
 * storage service on local storage:
 *
 *   O1  a stored file sent again is answered from its row;
 *   O2  one whose first attempt ended half-way is stored in its row, and what
 *       that attempt left neither stays nor stands in the way of the limit;
 *   O3  one another process takes over meanwhile is stored by that one alone;
 *   O4  a passing failure of the storage loses nothing, and a message that is
 *       gone ends the file.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const MB = 1024 * 1024;

suite('a channel file sent more than once', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let media: typeof import('../../../server/services/channels/telegram/mediaIngest.js');
  const root = mkdtempSync(join(tmpdir(), 'stored-once-'));
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Array<Record<string, unknown>>;

  /** A customer's message with one photo of 1 MB, in a workspace of its own. */
  async function message(storageMb: number) {
    const ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_limit_overrides (workspace_id, limit_key, limit_value) VALUES ($1, 'storage_mb', $2)`, [ws, storageMb]);
    const [conversation] = await q(`INSERT INTO public.conversations (workspace_id, status) VALUES ($1, 'open') RETURNING id`, [ws]);
    const [row] = await q(
      `INSERT INTO public.conversation_messages (conversation_id, sender_type, body, metadata) VALUES ($1, 'contact', '[photo]', '{}') RETURNING id`,
      [conversation.id],
    );
    const file = {
      workspaceId: ws, conversationId: String(conversation.id), messageId: String(row.id),
      fileId: 'photo-1', kind: 'photo', mimeType: 'image/jpeg', bytes: Buffer.alloc(MB, 1),
    };
    return {
      ws,
      send: (patch: Partial<typeof file> = {}) => media.persistInboundAttachment(config, { ...file, ...patch }),
      rows: () => q(`SELECT id, status, storage_path, error_message FROM public.conversation_attachments WHERE workspace_id = $1`, [ws]),
      counted: async () => Number((await q(`SELECT coalesce(sum(storage_bytes), 0) AS n FROM public.workspace_usage_counters WHERE workspace_id = $1`, [ws]))[0].n),
    };
  }
  /** Every object of the workspace in storage, as its rows name them. */
  const objects = (ws: string): string[] => {
    try {
      return readdirSync(join(root, 'workspace', ws), { recursive: true, withFileTypes: true })
        .filter((entry) => entry.isFile())
        .map((entry) => join(entry.parentPath, entry.name).slice(root.length + 1));
    } catch {
      return [];
    }
  };
  const useStorage = (localPath: string) => q(
    `INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1)
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ provider_name: 'local', provider: 'local', config: { localPath, local_path: localPath, public_url: 'https://files.example.com' } })],
  );

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `stored_once_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 6)}@test.local`]);
    await useStorage(root);
    config = (await import('../../../server/config.js')).loadConfig();
    media = await import('../../../server/services/channels/telegram/mediaIngest.js');
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  it('O1: is answered from its row, also when both arrive together', async () => {
    const { ws, send, rows, counted } = await message(1);
    const first = await send();
    expect(first).toMatchObject({ status: 'stored', sizeBytes: MB });
    // The workspace is at its limit by now: the file is in it already.
    expect(await send()).toEqual(first);
    expect(await Promise.all([send(), send()])).toEqual([first, first]);
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ id: first.attachmentId, status: 'uploaded' });
    expect(objects(ws)).toEqual([row.storage_path]);
    expect(await counted()).toBe(MB);
    // Another file is over the limit, for good.
    expect(await send({ fileId: 'photo-2' })).toMatchObject({ status: 'failed', error: 'Limit reached: storage_mb' });
  });

  it('O2: is stored in the row of the attempt that ended half-way', async () => {
    const { ws, send, rows, counted } = await message(1);
    const first = await send();
    const left = (await rows())[0].storage_path;
    // As a process leaves it that stopped between the upload and the row.
    await q(`UPDATE public.conversation_attachments SET status = 'uploading' WHERE id = $1`, [first.attachmentId]);

    expect(await send()).toEqual(first);
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ id: first.attachmentId, status: 'uploaded' });
    expect(row.storage_path).not.toBe(left);
    expect(objects(ws)).toEqual([row.storage_path]);
    expect(await counted()).toBe(MB);
  });

  it('O3: is left to the process that took it over', async () => {
    const { ws, send, rows, counted } = await message(10);
    // The other process takes the row while this one's file is on its way.
    await q(`CREATE FUNCTION public.test_other_process() RETURNS trigger LANGUAGE plpgsql AS $$
             BEGIN
               UPDATE public.conversation_attachments SET storage_path = 'workspace/' || workspace_id || '/attachments/other.jpg' WHERE storage_path = NEW.file_key;
               RETURN NEW;
             END $$`);
    await q(`CREATE TRIGGER test_other_process AFTER INSERT ON public.storage_usage_logs FOR EACH ROW WHEN (NEW.operation = 'upload') EXECUTE FUNCTION public.test_other_process()`);
    try {
      await expect(send()).rejects.toThrow('attachment_row_update_failed');
    } finally {
      await q(`DROP FUNCTION public.test_other_process() CASCADE`);
    }
    expect(await rows()).toMatchObject([{ status: 'uploading', storage_path: `workspace/${ws}/attachments/other.jpg` }]);
    expect(objects(ws)).toEqual([]);
    expect(await counted()).toBe(0);
  });

  it('O4: survives a passing failure of the storage, and ends with its message', async () => {
    const { ws, send, rows, counted } = await message(10);
    const blocked = join(root, 'a-file');
    writeFileSync(blocked, '');
    await useStorage(blocked);
    await expect(send()).rejects.toThrow();
    expect(await rows()).toMatchObject([{ status: 'failed' }]);
    await useStorage(root);
    const outcome = await send();
    expect(outcome.status).toBe('stored');
    const [row, ...others] = await rows();
    expect(others).toEqual([]);
    expect(row).toMatchObject({ status: 'uploaded', error_message: null });
    expect(objects(ws)).toEqual([row.storage_path]);
    expect(await counted()).toBe(MB);

    expect(await send({ messageId: randomUUID() })).toMatchObject({ status: 'failed', error: 'attachment_row_refused' });
    expect(await rows()).toHaveLength(1);
  });
});

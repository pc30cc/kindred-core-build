// @vitest-environment node
/**
 * A stored file frees the bytes it was counted with once, for deletes that
 * arrive together too (migration 394b), on a database built by the whole chain
 * and through the real storage service on local storage, whose delete of a file
 * that is gone answers success. The counter stays the net of the log's sized
 * rows (docs/STORAGE_COUNTER_ARCHITECTURE.md).
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { randomUUID } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ServerConfig } from '../../../server/config';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('the storage use a deleted file frees (394b)', () => {
  let chain: FullChainDatabase;
  let config: ServerConfig;
  let storage: typeof import('../../../server/services/storage/index.js');
  const root = mkdtempSync(join(tmpdir(), 'frees-once-'));
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Array<Record<string, unknown>>;

  async function workspace() {
    const ws = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `acme-${ws.slice(0, 8)}`, owner]);
    return ws;
  }
  const upload = async (ws: string, name: string, bytes: number) => {
    const fileKey = `workspace/${ws}/attachments/${name}`;
    const stored = await storage.uploadFile(config, { workspaceId: ws, fileKey, data: Buffer.alloc(bytes, 1), contentType: 'image/png' });
    expect(stored.error).toBeUndefined();
    return fileKey;
  };
  const used = async (ws: string) => Number((await q(`SELECT coalesce(sum(storage_bytes), 0) AS n FROM public.workspace_usage_counters WHERE workspace_id = $1`, [ws]))[0].n);
  const net = async (ws: string) => Number((await q(
    `SELECT coalesce(sum(CASE operation WHEN 'upload' THEN file_size WHEN 'delete' THEN -file_size END), 0) AS n
       FROM public.storage_usage_logs WHERE workspace_id = $1 AND success`, [ws]))[0].n);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `frees_once_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
    });
    delete process.env.DATABASE_MODE;
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, 'Owner')`, [owner, `o-${owner.slice(0, 6)}@test.local`]);
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('default_storage_provider', $1)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ provider_name: 'local', provider: 'local', config: { localPath: root, local_path: root, public_url: 'https://files.example.com' } })]);
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig();
    storage = await import('../../../server/services/storage/index.js');
    // Open the pool's connections, so the deletes below run side by side.
    const { getServiceClient } = await import('../../../server/supabase.js');
    await Promise.all(Array.from({ length: 8 }, () => getServiceClient(config).from('profiles').select('id').limit(1)));
  }, 300_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
    rmSync(root, { recursive: true, force: true });
  });

  it('is freed once by eight deletes sent together, and again once the file is uploaded again', async () => {
    const ws = await workspace();
    const a = await upload(ws, 'a.png', 1000);
    await upload(ws, 'b.png', 5000);
    await upload(ws, 'c.png', 5000);
    expect(await used(ws)).toBe(11_000);

    const all = await Promise.all(Array.from({ length: 8 }, () => storage.deleteFile(config, ws, a)));
    expect(all.every((r) => r.success)).toBe(true);
    expect(await used(ws)).toBe(10_000);
    expect(await net(ws)).toBe(10_000);
    // Every delete is still in the log; one of them carries the bytes.
    const rows = await q(`SELECT file_size FROM public.storage_usage_logs WHERE workspace_id = $1 AND operation = 'delete'`, [ws]);
    expect(rows.length).toBe(8);
    expect(rows.filter((r) => r.file_size !== null).length).toBe(1);

    await upload(ws, 'a.png', 700);
    expect(await used(ws)).toBe(10_700);
    await Promise.all(Array.from({ length: 8 }, () => storage.deleteFile(config, ws, a)));
    expect(await used(ws)).toBe(10_000);
    expect(await net(ws)).toBe(10_000);
  });

  it('files deleted together each free their own, a file of the same name elsewhere included', async () => {
    const [one, two] = [await workspace(), await workspace()];
    const keys = await Promise.all(['a.png', 'b.png', 'c.png'].map((name) => upload(one, name, 100)));
    const other = await upload(two, 'a.png', 100);
    await Promise.all([...keys.map((k) => storage.deleteFile(config, one, k)), storage.deleteFile(config, two, other)]);
    expect([await used(one), await used(two)]).toEqual([0, 0]);
  });

  it('a sized delete of a file the log never saw uploaded is counted as it was', async () => {
    const ws = await workspace();
    await upload(ws, 'a.png', 500);
    await q(`INSERT INTO public.storage_usage_logs (workspace_id, provider_name, operation, file_key, file_size, success) VALUES ($1, 'local', 'delete', 'old/key.png', 200, true)`, [ws]);
    expect(await used(ws)).toBe(300);
  });

  it('runs twice, and its function is nobody\'s to call', async () => {
    await chain.db.query(readFileSync('database/migrations/394b_storage_delete_frees_once.sql', 'utf8'));
    expect(await q(`SELECT tgname FROM pg_trigger WHERE tgrelid = 'public.storage_usage_logs'::regclass AND NOT tgisinternal ORDER BY 1`))
      .toEqual([{ tgname: 'trg_storage_usage_logs_apply' }, { tgname: 'trg_storage_usage_logs_free_once' }]);
    for (const role of ['anon', 'authenticated']) {
      expect(await q(`SELECT has_function_privilege($1, 'public.storage_usage_log_free_once()', 'EXECUTE') AS can`, [role])).toEqual([{ can: false }]);
    }
  });
});

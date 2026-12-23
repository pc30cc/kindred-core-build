/**
 * A file frees the bytes it was counted with once. S3-type and local storage
 * answer a delete of a key that is no longer there with success, so the log
 * (whose rows the database adds up into the workspace's storage use) decides
 * whether the file was still counted.
 */
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { workspace_id: string; operation: string; file_key: string; file_size: number | null; success: boolean; created_at: number };
const state = vi.hoisted(() => ({ logs: [] as Array<Record<string, unknown>>, setting: {} as Record<string, unknown>, clock: 0 }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      const q = {
        select: () => q,
        eq: (col: string, v: unknown) => { filters.push((r) => r[col] === v); return q; },
        in: (col: string, v: unknown[]) => { filters.push((r) => v.includes(r[col])); return q; },
        not: (col: string, _op: string, v: unknown) => { filters.push((r) => r[col] !== v); return q; },
        order: () => q,
        limit: () => q,
        maybeSingle: async () => {
          if (table === 'app_runtime_config') {
            const row = { key: 'default_storage_provider', value: state.setting };
            return { data: filters.every((f) => f(row)) ? row : null, error: null };
          }
          if (table !== 'storage_usage_logs') return { data: null, error: null };
          return { data: state.logs.filter((r) => filters.every((f) => f(r))).at(-1) ?? null, error: null };
        },
        insert: async (row: Record<string, unknown>) => {
          if (table === 'storage_usage_logs') state.logs.push({ ...row, created_at: ++state.clock });
          return { data: null, error: null };
        },
      };
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));

const { deleteFile } = await import('../../../server/services/storage/index.js');

const WS = '22222222-2222-4222-8222-222222222222';
const root = mkdtempSync(join(tmpdir(), 'repeated-delete-'));
afterAll(() => rmSync(root, { recursive: true, force: true }));
const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as Parameters<typeof deleteFile>[0];
const key = (name: string) => `workspace/${WS}/attachments/${name}`;

function stored(name: string, bytes: number): void {
  mkdirSync(dirname(join(root, key(name))), { recursive: true });
  writeFileSync(join(root, key(name)), 'x');
  state.logs.push({ workspace_id: WS, operation: 'upload', file_key: key(name), file_size: bytes, success: true, created_at: ++state.clock });
}
/** apply_storage_usage_log(), the trigger on the log. */
const used = () => (state.logs as unknown as Row[]).reduce((sum, r) => {
  if (!r.success || !r.file_size) return sum;
  return Math.max(0, sum + (r.operation === 'upload' ? r.file_size : r.operation === 'delete' ? -r.file_size : 0));
}, 0);

beforeEach(() => {
  state.logs = [];
  state.setting = { provider_name: 'local', provider: 'local', config: { localPath: root, local_path: root } };
});

describe('the storage a deleted file frees', () => {
  it('is freed once, however often the file is deleted', async () => {
    for (const name of ['a.png', 'b.png', 'c.png']) stored(name, 1_000_000);
    expect(used()).toBe(3_000_000);
    for (let i = 0; i < 3; i += 1) {
      expect(await deleteFile(config, WS, key('a.png'))).toMatchObject({ success: true });
      expect(used()).toBe(2_000_000);
    }
  });

  it('is freed again when the same key was uploaded again', async () => {
    stored('a.png', 500);
    await deleteFile(config, WS, key('a.png'));
    expect(used()).toBe(0);
    stored('a.png', 700);
    await deleteFile(config, WS, key('a.png'));
    await deleteFile(config, WS, key('a.png'));
    expect(used()).toBe(0);
    expect((state.logs as unknown as Row[]).filter((r) => r.operation === 'delete').map((r) => r.file_size)).toEqual([500, 700, null]);
  });

  it('is still freed when an earlier delete was logged without a size', async () => {
    stored('a.png', 500);
    state.logs.push({ workspace_id: WS, operation: 'delete', file_key: key('a.png'), file_size: null, success: true, created_at: ++state.clock });
    await deleteFile(config, WS, key('a.png'));
    expect(used()).toBe(0);
  });
});

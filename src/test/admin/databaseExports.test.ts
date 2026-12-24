/**
 * The exports of Super Admin → Database (the JSON backup, the SQL dump): a
 * download that ends normally is a whole one. An export that cannot be
 * finished breaks its connection, the browser saves nothing, and the page
 * says so.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { gunzipSync } from 'node:zlib';

const ADMIN = '99999999-9999-4999-8999-999999999999';
const ROWS = 3000;

/** The table whose pages stop being readable after its first one, if any. */
let failing: string | null = null;
let pagesRead = 0;

const COLUMNS = [{ name: 'id', type: 'integer', generated: false }, { name: 'note', type: 'text', generated: false }];

function rpc(name: string, args: { _table: string; _limit: number; _after: string[] | null }) {
  if (name === 'admin_export_column_meta') return { data: { a: COLUMNS, b: COLUMNS }, error: null };
  if (name === 'admin_list_export_tables') return { data: ['a', 'b'], error: null };
  if (name !== 'admin_export_table_page') return { data: null, error: null };
  pagesRead += 1;
  if (args._table === failing && args._after) return { data: null, error: { message: 'canceling statement due to statement timeout' } };
  const from = args._after ? Number(args._after[0]) + 1 : 0;
  const rows = Array.from({ length: Math.min(args._limit, ROWS - from) }, (_, i) => ({ id: from + i, note: `${from + i}`.padEnd(200, Math.random().toString(36)) }));
  return { data: { rows, next: rows.length ? [String(from + rows.length - 1)] : null }, error: null };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({ rpc: async (n: string, a: never) => rpc(n, a) }) }));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({ requirePlatformAdmin: async () => ADMIN }));
vi.mock('../../../server/services/database/archiveExport.js', () => ({
  ARCHIVE_SCHEMA: 'billing_v2_archive',
  archiveKey: (t: string) => `billing_v2_archive.${t}`,
  fetchArchiveTables: async () => ({}),
  listBackupTables: async () => ['a', 'b'],
}));

const { adminDatabaseRouter } = await import('../../../server/routes/adminDatabase.js');
const { downloadDatabaseBackup, downloadSqlDump } = await import('@/lib/api');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/admin/database', adminDatabaseRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

/** What a browser gets: the body, or a download that failed. */
function download(path: string, stopAfterFirstChunk = false): Promise<{ status: number; body: Buffer | null }> {
  return new Promise((resolve, reject) => {
    const req = http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: `/api/admin/database${path}`, agent: false }, (res) => {
      const parts: Buffer[] = [];
      const settle = (body: Buffer | null) => resolve({ status: res.statusCode ?? 0, body });
      res.on('data', (c: Buffer) => { parts.push(c); if (stopAfterFirstChunk) res.destroy(); });
      res.on('end', () => settle(Buffer.concat(parts)));
      res.on('error', () => settle(null));
      res.on('close', () => { if (!res.complete) settle(null); });
    });
    req.on('error', reject);
  });
}

beforeEach(() => {
  failing = null;
  pagesRead = 0;
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});
afterEach(() => vi.restoreAllMocks());

describe('an export of the database', () => {
  it('that is finished arrives whole', async () => {
    const json = await download('/backup');
    const { tables } = JSON.parse(String(json.body)) as { tables: Record<string, unknown[]> };
    expect([json.status, tables.a.length, tables.b.length]).toEqual([200, ROWS, ROWS]);
    const sql = await download('/dump.sql.gz?schema=0');
    expect(sql.status).toBe(200);
    expect(gunzipSync(sql.body!).toString()).toMatch(/-- End of dump\.\n$/);
  });

  it.each(['/backup', '/dump.sql.gz?schema=0'])('%s that stops half way is a failed download, and the server keeps the reason', async (path) => {
    failing = 'b';
    expect((await download(path)).body === null).toBe(true);
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).toContain('b: canceling statement due to statement timeout');
  });

  it.each(['/backup', '/dump.sql.gz?schema=0'])('%s stops reading the database when the browser goes away', async (path) => {
    await download(path, true);
    await vi.waitFor(async () => {
      const before = pagesRead;
      await new Promise((r) => setTimeout(r, 100));
      expect(pagesRead).toBe(before);
    });
    expect(vi.mocked(console.error)).not.toHaveBeenCalled();
  });
});

describe('the page saves only a whole export', () => {
  const click = vi.fn();
  beforeEach(() => {
    click.mockReset();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(click);
    Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL: () => undefined });
  });
  afterEach(() => vi.unstubAllGlobals());

  it.each([['the JSON backup', () => downloadDatabaseBackup()], ['the SQL dump', () => downloadSqlDump()]])('%s', async (_what, run) => {
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => { throw new TypeError('network error'); } })));
    await expect(run()).rejects.toThrow('download_incomplete');
    expect(click).not.toHaveBeenCalled();
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, blob: async () => new Blob(['x']) })));
    await run();
    expect(click).toHaveBeenCalledTimes(1);
  });
});

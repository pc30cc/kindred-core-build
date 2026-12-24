// @vitest-environment node
/**
 * POST /api/admin/database/restore takes a JSON backup of the whole database:
 * millions of small values rather than one long string. Its body is read by
 * the route itself, so the rule that a large signed-in body is a file
 * (middleware/bodyParsers.ts) does not refuse it, and only once the caller is
 * known to be a Super Admin: nobody else's is read.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Request } from 'express';
import cookieParser from 'cookie-parser';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const restored = vi.hoisted(() => [] as Array<{ tables: Record<string, unknown[]> }>);
/** What reached the database, in order: the function called, or the row of the change trail. */
const trail = vi.hoisted(() => [] as Array<string | Record<string, unknown>>);
const failing = vi.hoisted(() => ({ fn: '' }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'has_role') return { data: args._user_id === 'admin', error: null };
      if (fn.startsWith('admin_') || fn === failing.fn) trail.push(fn);
      if (fn === failing.fn) return { data: null, error: { message: 'no' } };
      if (fn === 'admin_purge_database') return { data: { scope: args._scope, rows_deleted: { contacts: 3, audit_logs: 4 } }, error: null };
      if (fn === 'admin_restore_backup') restored.push(args._payload as (typeof restored)[number]);
      return { data: fn === 'admin_restore_backup' ? { restored: { visits: 2 } } : null, error: null };
    },
    from: (table: string) => {
      const q: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: null }), insert: (row: Record<string, unknown>) => { if (table === 'audit_logs') trail.push(row); return Object.assign(Promise.resolve({ error: null }), { select: () => q }); } };
      for (const m of ['select', 'eq', 'is', 'order', 'limit']) q[m] = () => q;
      return q;
    },
  }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string | undefined) =>
    token ? { sessionId: 's', userId: token, email: `${token}@example.com` } : null,
}));

vi.mock('../../../server/services/storage/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/storage/index.js')>()),
  resolveGlobalStorageConfig: async () => ({ provider: 'local' }),
  uploadPlatformFile: async () => ({ success: true }),
}));

const { jsonBodyGate } = await import('../../../server/middleware/bodyGate.js');
const { bytesOutsideJsonStrings, jsonBodyParser, JSON_STRUCTURE_LIMIT } = await import('../../../server/middleware/bodyParsers.js');
const { withChangeInProgress } = await import('../../../server/services/auditLog.js');
const { adminRouter } = await import('../../../server/routes/admin.js');

const app = express();
app.use((req, _res, next) => {
  (req as Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] };
  next();
});
app.use(cookieParser(), jsonBodyGate(), jsonBodyParser());
app.use((req, _res, next) => withChangeInProgress(req, next));
app.use('/api/admin', adminRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

const ROWS = 60_000;
const backup = JSON.stringify({
  confirm: 'RESTORE',
  payload: { version: 1, tables: { visits: Array.from({ length: ROWS }, (_, i) => ({ id: i, a: 1, b: 2, c: null, d: true, e: 0.5, f: [] })) } },
});

const restore = (token?: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/database/restore`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: backup,
});

beforeEach(() => { restored.length = 0; trail.length = 0; failing.fn = ''; });

describe('restoring a JSON backup', () => {
  it('a Super Admin’s is read whole, however many values it lists', async () => {
    expect(bytesOutsideJsonStrings(Buffer.from(backup), JSON_STRUCTURE_LIMIT)).toBeGreaterThan(JSON_STRUCTURE_LIMIT);
    const res = await restore('admin');
    expect(res.status).toBe(200);
    expect(restored).toHaveLength(1);
    expect(restored[0].tables.visits).toHaveLength(ROWS);
  });

  it.each([['a member', 'member', 403], ['nobody signed in', undefined, 401]])('%s: refused without being read', async (_who, token, status) => {
    const parse = vi.spyOn(JSON, 'parse');
    try {
      expect((await restore(token)).status).toBe(status);
      expect(Math.max(0, ...parse.mock.calls.map(([text]) => String(text).length))).toBeLessThan(1024);
    } finally {
      parse.mockRestore();
    }
    expect(restored).toHaveLength(0);
  });
});

describe('the change trail after a purge or a restore', () => {
  const post = (path: string, body: unknown) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/admin/database${path}`, {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer admin' }, body: JSON.stringify(body),
  });

  it.each(['data', 'full'])('a purge (%s) leaves one row, written once the tables are empty', async (scope) => {
    expect((await post('/purge', { scope, confirm: 'DELETE' })).status).toBe(200);
    expect(trail).toEqual(['admin_purge_database', expect.objectContaining({
      action: 'admin.database.purged', entity_type: 'database', user_id: 'admin', workspace_id: null,
      new_value: { scope, rows: 7, rows_by_table: { contacts: 3, audit_logs: 4 } },
    })]);
  });

  it('a restore leaves one row, with the moment of the backup and never what it holds', async () => {
    const body = { confirm: 'RESTORE', payload: { exported_at: '2026-12-01T00:00:00Z', tables: { visits: [{ id: 'private' }] } } };
    expect((await post('/restore', body)).status).toBe(200);
    expect(trail).toEqual(['admin_restore_backup', expect.objectContaining({
      action: 'admin.database.restored', user_id: 'admin',
      new_value: { backup_taken_at: '2026-12-01T00:00:00Z', with_structure: false, rows: 2, rows_by_table: { visits: 2 } },
    })]);
    expect(JSON.stringify(trail)).not.toContain('private');
  });

  /** The body in pieces, as a file arrives: its parser goes on from the connection's own events. */
  const inPieces = (path: string, body: unknown) => new Promise<number>((done, reject) => {
    const bytes = Buffer.from(JSON.stringify(body));
    const req = http.request({
      host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': bytes.length, authorization: 'Bearer admin' },
    }, (res) => { res.resume().on('end', () => done(res.statusCode ?? 0)); });
    req.on('error', reject);
    const size = Math.ceil(bytes.length / 4);
    [0, 1, 2, 3].forEach((i) => setTimeout(() => {
      req.write(bytes.subarray(i * size, (i + 1) * size));
      if (i === 3) req.end();
    }, i * 20));
  });
  const oneRow = async () => {
    await vi.waitFor(() => expect(trail.filter((row) => typeof row === 'object')).not.toHaveLength(0));
    await new Promise((r) => setTimeout(r, 60)); // a second one would come once the answer is sent
    return trail.filter((row) => typeof row === 'object');
  };

  it('a file read by the route’s own parser leaves the handler’s row, and only it', async () => {
    const visits = Array.from({ length: 20_000 }, (_, id) => ({ id, a: 1 }));
    expect(await inPieces('/api/admin/database/restore', { confirm: 'RESTORE', payload: { tables: { visits } } })).toBe(200);
    expect(await oneRow()).toEqual([expect.objectContaining({ action: 'admin.database.restored' })]);
  });

  it('an upload whose handler writes no row of its own leaves the general one, and only it', async () => {
    const png = Buffer.alloc(200_000);
    Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(png);
    png.writeUInt32BE(360, 16);
    png.writeUInt32BE(120, 20);
    const data = png.toString('base64');
    expect(await inPieces('/api/admin/management/platform-branding/assets/logo-light', { contentType: 'image/png', data, png: data })).toBe(200);
    expect(await oneRow()).toEqual([expect.objectContaining({
      action: 'admin.brand_file.changed', new_value: expect.objectContaining({ fields: ['contentType', 'data', 'png'], ids: { variant: 'logo-light' } }),
    })]);
  });

  it('one that failed changed nothing and leaves none', async () => {
    failing.fn = 'admin_purge_database';
    expect((await post('/purge', { scope: 'data', confirm: 'DELETE' })).status).toBe(500);
    expect(trail).toEqual(['admin_purge_database']);
  });
});

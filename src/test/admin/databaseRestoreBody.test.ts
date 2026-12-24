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

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'has_role') return { data: args._user_id === 'admin', error: null };
      if (fn === 'admin_restore_backup') restored.push(args._payload as (typeof restored)[number]);
      return { data: null, error: null };
    },
    from: () => {
      const q: Record<string, unknown> = { maybeSingle: async () => ({ data: null, error: null }), insert: async () => ({ error: null }) };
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

const { jsonBodyGate } = await import('../../../server/middleware/bodyGate.js');
const { bytesOutsideJsonStrings, jsonBodyParser, JSON_STRUCTURE_LIMIT } = await import('../../../server/middleware/bodyParsers.js');
const { adminRouter } = await import('../../../server/routes/admin.js');

const app = express();
app.use((req, _res, next) => {
  (req as Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] };
  next();
});
app.use(cookieParser(), jsonBodyGate(), jsonBodyParser());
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

beforeEach(() => { restored.length = 0; });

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

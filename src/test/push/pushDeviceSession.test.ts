// @vitest-environment node
/**
 * A registration names the session it came with (`mobile_push_devices.
 * session_id`, migration 317): the database turns the phone off when that
 * session ends (src/test/integration/pushDevicesFollowSessions317.pg.test.ts).
 * It is taken from the caller's own session, never from the body, and is
 * written on every registration, so a row never stays on an earlier sign-in's.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

type Row = Record<string, unknown>;
const h = vi.hoisted(() => ({
  upserts: [] as Row[],
  columnMissing: false,
  session: null as Row | null,
  sessionDown: false,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      let row: Row | null = null;
      const q: Record<string, unknown> = {
        upsert: (value: Row) => { row = { ...value }; h.upserts.push(row); return q; },
        maybeSingle: async () => (h.columnMissing && row && 'session_id' in row
          ? { data: null, error: { code: '42703', message: 'column "session_id" of relation "mobile_push_devices" does not exist' } }
          : { data: { id: 'row-1' }, error: null }),
        then: (resolve: (v: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
      };
      for (const m of ['select', 'delete', 'update', 'eq', 'neq']) q[m] = () => q;
      return q;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  requireUser: async () => 'user-1',
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_config: unknown, token: string | null) => {
    if (h.sessionDown) throw new Error('auth_sessions read failed');
    return token === 'this-phone' ? h.session : null;
  },
}));

const { pushRouter } = await import('../../../server/routes/push.js');
const app = express();
app.use(express.json());
app.use('/api/push', pushRouter);
const server = http.createServer(app).listen(0);
afterAll(() => void server.close());

async function register(extra: Row = {}): Promise<number> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/push/devices`, {
    method: 'POST',
    headers: { authorization: 'Bearer this-phone', 'content-type': 'application/json' },
    body: JSON.stringify({ platform: 'android', push_token: 't'.repeat(40), device_id: 'device-1', ...extra }),
  });
  return res.status;
}

beforeEach(() => {
  h.upserts.length = 0;
  h.columnMissing = false;
  h.sessionDown = false;
  h.session = { sessionId: 'session-1', userId: 'user-1' };
});

describe('POST /api/push/devices', () => {
  it('stands the device on the session that registered it, whatever the body says', async () => {
    expect(await register({ session_id: 'somebody-elses' })).toBe(200);
    expect(h.upserts).toHaveLength(1);
    expect(h.upserts[0]).toMatchObject({ user_id: 'user-1', device_id: 'device-1', enabled: true, session_id: 'session-1' });
  });

  it('writes null when the session cannot be read, never keeping the earlier one', async () => {
    h.sessionDown = true;
    expect(await register()).toBe(200);
    expect(h.upserts[0]).toHaveProperty('session_id', null);
  });

  it('registers without the column on a database 317 has not reached', async () => {
    h.columnMissing = true;
    expect(await register()).toBe(200);
    expect(h.upserts).toHaveLength(2);
    expect(h.upserts[1]).not.toHaveProperty('session_id');
  });
});

/**
 * Whose presence a realtime connection is. Operator presence reads the
 * members of `ws:<workspace>:operators` named `op_<user>`, so:
 *   - somebody signed in as themselves connects and subscribes as `op_<user>`;
 *   - a session a Super Admin opened as them ("Login as user") gets the same
 *     channels, under a name presence does not read, and the same one for the
 *     connection and every subscription (Centrifugo wants them equal);
 *   - a read that fails never takes somebody's own name from them.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key-login-as-user';

const WS = '11111111-1111-4111-8111-111111111111';
const USER = '22222222-2222-4222-8222-222222222222';
const state = vi.hoisted(() => ({ readFails: false }));

const REALTIME = {
  provider_name: 'centrifugo',
  config: {
    enabled: true, fallback_policy: 'lenient',
    centrifugo: { ws_url: 'wss://rt.test/ws', api_url: 'http://rt.test/api', api_key: 'k', token_hmac_secret: 's' },
  },
};
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const eq: Record<string, unknown> = {};
      const q: Record<string, unknown> = {};
      for (const m of ['select', 'is', 'in', 'order', 'limit', 'insert']) q[m] = () => q;
      q.eq = (c: string, v: unknown) => { eq[c] = v; return q; };
      q.maybeSingle = async () => {
        if (table === 'app_runtime_config') return { data: eq.key === 'default_realtime_provider' ? { value: REALTIME } : null, error: null };
        if (table === 'workspace_members') return { data: { role: 'agent', suspended_at: null }, error: null };
        if (table === 'auth_sessions') {
          return state.readFails
            ? { data: null, error: { message: 'timeout' } }
            : { data: { impersonator_session_id: eq.id === 'opened' ? 'the-admins' : null }, error: null };
        }
        return { data: null, error: null };
      };
      q.then = (ok: (r: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok);
      return q;
    },
    rpc: async () => ({ data: null, error: null }),
  }),
}));
vi.mock('../../../server/services/auth/sessions.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string) => ({ sessionId: token, userId: USER, email: 'u@test.local', clientType: 'web', expiresAt: new Date(Date.now() + 60_000), absoluteExpiresAt: null, lastRenewedAt: null }),
}));

const { realtimeRouter } = await import('../../../server/routes/realtime.js');
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { corsOrigins: [], supabaseServiceRoleKey: 'k' } });
  next();
});
app.use(express.json());
app.use('/api/realtime', realtimeRouter);
const server: Server = app.listen(0);
afterAll(() => { server.close(); });
const realFetch = globalThis.fetch;
beforeEach(() => {
  state.readFails = false;
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, status: 200, json: async () => ({ result: {} }) })));
});
afterEach(() => vi.unstubAllGlobals());

/** The name in the token each route hands out to that session. */
async function names(session: string): Promise<string[]> {
  const out: string[] = [];
  for (const path of ['/operator-connect', '/operator-presence-subscribe', '/operator-user-subscribe']) {
    const res = await realFetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/realtime${path}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session}` }, body: JSON.stringify({ workspace_id: WS }),
    });
    const { token } = await res.json() as { token: string };
    out.push((JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()) as { sub: string }).sub);
  }
  return out;
}

describe('the name an operator session has in realtime', () => {
  it('their own session is them', async () => {
    expect(await names('own')).toEqual([`op_${USER}`, `op_${USER}`, `op_${USER}`]);
  });
  it('a session opened by a Super Admin is not, and is one name everywhere', async () => {
    const got = await names('opened');
    expect(new Set(got).size).toBe(1);
    expect(got[0].startsWith('op_')).toBe(false);
    expect(got[0]).toContain(USER);
  });
  it('a failed read leaves them their own name', async () => {
    state.readFails = true;
    expect(await names('own-unread')).toEqual([`op_${USER}`, `op_${USER}`, `op_${USER}`]);
  });
});

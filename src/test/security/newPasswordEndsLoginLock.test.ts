// @vitest-environment node
/**
 * A new password ends the login locks its account's wrong passwords started
 * (middleware/security.ts), on every address and for the account: a person
 * who resets the password in the mail on the phone can sign in with it at
 * once on the computer where the wrong ones were typed. The same when the
 * Super Admin sets it. A link that is not valid ends nothing.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express, { type Request } from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const USER = '33333333-3333-4333-8333-333333333333';
const EMAIL = 'person@example.com';

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: async (fn: string, args: Record<string, unknown>) => {
      if (fn === 'redeem_password_reset_token') {
        const valid = args._token_hash === VALID_HASH.value;
        return { data: valid ? [{ redeemed_user_id: USER, redeemed_email: EMAIL, redeemed_sessions_revoked: 0 }] : [], error: null };
      }
      if (fn === 'has_role') return { data: args._user_id === 'admin', error: null };
      return { data: null, error: null };
    },
    from: (table: string) => {
      const q: Record<string, unknown> = {
        maybeSingle: async () => ({ data: table === 'profiles' ? { id: USER, email: 'Person@Example.com' } : null, error: null }),
        insert: async () => ({ error: null }),
      };
      for (const m of ['select', 'eq', 'is', 'order', 'limit']) q[m] = () => q;
      return q;
    },
  }),
}));
const VALID_HASH = vi.hoisted(() => ({ value: '' }));

vi.mock('../../../server/services/auth/password.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/password.js')>()),
  hashPassword: async () => 'hash',
}));
vi.mock('../../../server/services/auth/sessions.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/auth/sessions.js')>()),
  validateSessionToken: async (_c: unknown, token: string | undefined) =>
    token ? { sessionId: 's', userId: token, email: `${token}@example.com` } : null,
}));

const sec = await import('../../../server/middleware/security.js');
const { authEmailRouter } = await import('../../../server/routes/auth-email.js');
const { adminRouter } = await import('../../../server/routes/admin.js');
const { createHash } = await import('node:crypto');
VALID_HASH.value = createHash('sha256').update('good').digest('hex');

const app = express();
app.use((req, _res, next) => {
  (req as Request & { serverConfig?: unknown }).serverConfig = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k', corsOrigins: [] };
  next();
});
app.use(express.json());
app.use('/api/auth-email', authEmailRouter);
app.use('/api/admin', adminRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

const post = async (path: string, body: unknown, token?: string) => (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
  body: JSON.stringify(body),
})).status;

const computer = { ip: '185.40.1.1', headers: {} } as unknown as Request;
const office = { ip: '2a01:4f8:7:1::9', headers: {} } as unknown as Request;
const other = 'other@example.com';

beforeEach(() => {
  sec.__resetAccountLoginFailuresForTests();
  for (const req of [computer, office]) {
    for (const email of [EMAIL, other]) {
      sec.recordLoginAttempt(req, email, true);
      for (let i = 0; i < 15; i++) sec.recordLoginAttempt(req, email, false);
    }
  }
});
const locks = async (email: string) => {
  const [a, b] = [await sec.checkBruteForce(computer, email), await sec.checkBruteForce(office, email)];
  return { computer: a.blocked, office: b.blocked, account: !!a.accountLocked };
};
const ALL = { computer: true, office: true, account: true };
const NONE = { computer: false, office: false, account: false };

describe('a new password ends the locks the wrong ones started', () => {
  it('after a reset with the mailed link', async () => {
    sec.__resetAccountLoginFailuresForTests();
    for (let i = 0; i < sec.ACCOUNT_LOCK_AFTER; i++) for (const e of [EMAIL, other]) sec.recordLoginAttempt(computer, e, false);
    expect(await locks(EMAIL)).toEqual(ALL);
    expect(await post('/api/auth-email/reset-password', { token: 'good', newPassword: 'a new password' })).toBe(200);
    expect(await locks(EMAIL)).toEqual(NONE);
    expect(await locks(other)).toEqual(ALL);
  });

  it('after the Super Admin sets it', async () => {
    expect(await post('/api/admin/change-password', { userId: USER, newPassword: 'a new password' }, 'admin')).toBe(200);
    expect(await locks(EMAIL)).toEqual(NONE);
  });

  it('not after a link that is not valid', async () => {
    expect(await post('/api/auth-email/reset-password', { token: 'spent', newPassword: 'a new password' })).toBe(400);
    expect((await locks(EMAIL)).computer).toBe(true);
  });
});

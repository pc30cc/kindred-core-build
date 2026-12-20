/**
 * The two lookups the guide's "Login as user" check needs to fail loudly:
 * a read error is not "no session" or "not an admin" there, while every
 * other caller keeps the forgiving answer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({
  failSessions: false,
  failRpc: false,
  admin: false,
  rpcCalls: 0,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => {
    const q: Record<string, unknown> = {
      select: () => q,
      eq: () => q,
      is: () => q,
      maybeSingle: async () =>
        db.failSessions
          ? { data: null, error: { code: 'XX000', message: 'auth_sessions unavailable' } }
          : { data: null, error: null },
    };
    return {
      from: () => q,
      rpc: async () => {
        db.rpcCalls += 1;
        return db.failRpc
          ? { data: null, error: { code: 'XX000', message: 'has_role unavailable' } }
          : { data: db.admin, error: null };
      },
    };
  },
}));

const { validateSessionToken } = await import('../../../server/services/auth/sessions.js');
const { isGlobalAdmin, isGlobalAdminOrThrow } = await import('../../../server/middleware/adminBypass.js');
const config = {} as never;

let n = 0;
beforeEach(() => {
  db.failSessions = false;
  db.failRpc = false;
  db.admin = false;
  db.rpcCalls = 0;
  n += 1;
});

describe('validateSessionToken', () => {
  it('a read error is null by default, and thrown when asked', async () => {
    db.failSessions = true;
    expect(await validateSessionToken(config, `t${n}`)).toBeNull();
    await expect(validateSessionToken(config, `t${n}`, { throwOnReadError: true })).rejects.toThrow(/auth_sessions read failed/);
  });

  it('a token with no row is null either way', async () => {
    expect(await validateSessionToken(config, `t${n}`, { throwOnReadError: true })).toBeNull();
  });
});

describe('isGlobalAdminOrThrow', () => {
  it('throws on a failed has_role, where isGlobalAdmin answers false', async () => {
    db.failRpc = true;
    await expect(isGlobalAdminOrThrow(config, `u-fail-${n}`)).rejects.toThrow(/has_role failed/);
    expect(await isGlobalAdmin(config, `u-fail-${n}`)).toBe(false);
  });

  it('a failure is not remembered as "not an admin"', async () => {
    db.failRpc = true;
    await expect(isGlobalAdminOrThrow(config, `u-later-${n}`)).rejects.toThrow();
    db.failRpc = false;
    db.admin = true;
    expect(await isGlobalAdminOrThrow(config, `u-later-${n}`)).toBe(true);
  });

  it('answers as isGlobalAdmin when the read works', async () => {
    db.admin = true;
    expect(await isGlobalAdminOrThrow(config, `u-admin-${n}`)).toBe(true);
    db.admin = false;
    expect(await isGlobalAdminOrThrow(config, `u-member-${n}`)).toBe(false);
    expect(await isGlobalAdmin(config, `u-member-${n}`)).toBe(false);
  });
});

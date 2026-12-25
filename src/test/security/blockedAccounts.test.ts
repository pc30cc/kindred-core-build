// @vitest-environment node
/**
 * The list of accounts the platform has blocked (auth/blockedAccounts.ts):
 * read once for everyone who asks, again after a block or an unblock, whole
 * past one page; and a list that cannot be read blocks nobody new, nor lets
 * go of those it knows.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const db = vi.hoisted(() => ({ ids: [] as string[], reads: 0, error: null as null | { message: string } }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const b: Record<string, unknown> = {
        select: () => b, eq: () => b, order: () => b,
        range: async (from: number, to: number) => {
          db.reads += 1;
          return db.error ? { data: null, error: db.error } : { data: db.ids.slice(from, to + 1).map((user_id) => ({ user_id })), error: null };
        },
      };
      return b;
    },
  }),
}));
const { blockedAccounts, blockedAccountsChanged, isAccountBlocked } = await import('../../../server/services/auth/blockedAccounts.js');
const config = {} as never;

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  Object.assign(db, { ids: [], error: null });
  blockedAccountsChanged();
  await blockedAccounts(config);
  blockedAccountsChanged();
  db.reads = 0;
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the blocked accounts', () => {
  it('are read once for everyone who asks within the minute', async () => {
    db.ids = ['a'];
    expect(await Promise.all([isAccountBlocked(config, 'a'), isAccountBlocked(config, 'b')])).toEqual([true, false]);
    await blockedAccounts(config);
    expect(db.reads).toBe(1);
    vi.advanceTimersByTime(60_001);
    db.ids = ['b'];
    expect([...await blockedAccounts(config)]).toEqual(['b']);
  });

  it('are read again as soon as one changes, and a read begun before that does not stand', async () => {
    db.ids = ['a'];
    const before = blockedAccounts(config);
    db.ids = ['a', 'b'];
    blockedAccountsChanged();
    await before;
    expect(await isAccountBlocked(config, 'b')).toBe(true);
  });

  it('are read whole, past one page', async () => {
    db.ids = Array.from({ length: 1001 }, (_, i) => `u${i}`);
    expect(await isAccountBlocked(config, 'u1000')).toBe(true);
  });

  it('stay as last read while the list cannot be read, and it is asked again soon', async () => {
    db.ids = ['a'];
    await blockedAccounts(config);
    db.error = { message: 'down' };
    blockedAccountsChanged();
    expect([await isAccountBlocked(config, 'a'), await isAccountBlocked(config, 'b')]).toEqual([true, false]);
    expect(db.reads).toBe(2);
    db.error = null;
    db.ids = ['b'];
    vi.advanceTimersByTime(10_001);
    expect(await isAccountBlocked(config, 'b')).toBe(true);
  });
});

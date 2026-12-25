// @vitest-environment node
/**
 * The lock on one address and email after five wrong passwords
 * (middleware/security.ts): it starts with the fifth failure, ends when the
 * person was told it would, and only another five failures start the next,
 * longer one. Asking about it (the sign-in page does, before every try)
 * changes nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request } from 'express';

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ from: () => ({ insert: async () => ({}) }) }),
}));

const sec = await import('../../../server/middleware/security.js');

const MIN = 60_000;
let n = 0;
let req: Request;
let email: string;

const check = () => sec.checkBruteForce(req, email);
const fail = (times: number) => { for (let i = 0; i < times; i++) sec.recordLoginAttempt(req, email, false); };
const later = (ms: number) => { vi.setSystemTime(Date.now() + ms); };

beforeEach(() => {
  vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
  n += 1;
  req = { ip: `185.31.7.${n}`, headers: {} } as unknown as Request;
  email = `person-${n}@example.com`;
  sec.__resetAccountLoginFailuresForTests();
});
afterEach(() => { vi.useRealTimers(); });

describe('the lock after five wrong passwords', () => {
  it('ends when it said it would: the next try reaches the password check', async () => {
    fail(4);
    expect((await check()).blocked).toBe(false);
    fail(1);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 300 });
    later(4 * MIN);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 60 });
    later(MIN + 1000);
    expect((await check()).blocked).toBe(false);
    // Asking again, or later in the window, does not start another one.
    later(5 * MIN);
    expect((await check()).blocked).toBe(false);
    sec.recordLoginAttempt(req, email, true);
    fail(4);
    expect((await check()).blocked).toBe(false);
  });

  it('gets longer each time five more fail, up to an hour', async () => {
    for (const minutes of [5, 10, 20, 40, 60, 60]) {
      fail(4);
      expect((await check()).blocked).toBe(false);
      fail(1);
      expect(await check()).toMatchObject({ blocked: true, retryAfter: minutes * 60 });
      later(minutes * MIN - 1000);
      sec.__sweepLoginTrackersForTests();
      expect(await check()).toMatchObject({ blocked: true, retryAfter: 1 });
      later(2000);
    }
  });

  it('starts from five minutes again after a quiet quarter of an hour, or a successful login', async () => {
    fail(5);
    later(5 * MIN + 1000);
    fail(5);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 600 });
    later(10 * MIN + 15 * MIN + 1000);
    fail(5);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 300 });
    later(5 * MIN + 1000);
    sec.recordLoginAttempt(req, email, true);
    fail(5);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 300 });
  });

  it('tries already on their way when it starts neither lengthen it nor add another', async () => {
    fail(20);
    expect(await check()).toMatchObject({ blocked: true, retryAfter: 300, failCount: 20 });
  });

  it('failures spread thinner than five in a quarter of an hour never add up', async () => {
    for (let i = 0; i < 8; i++) {
      fail(1);
      expect((await check()).blocked).toBe(false);
      later(8 * MIN);
    }
  });
});

/**
 * The widget's timers and a visitor whose device clock is wrong: the SHIPPED
 * runtime.js, the server's times (a session token's `iat` / `exp`, the
 * team's `next_open_at`) minutes away from the page's own `Date.now()`.
 *
 *   - a session token is renewed a minute before its lifetime ends, counted
 *     from when it came, whatever the device's clock says;
 *   - a team that the server says is still closed, although it is due back by
 *     the device's clock, is asked about again after a minute at the
 *     earliest.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, win } from './coreFeaturesHarness';

const MIN = 60_000;
const LIFETIME_S = 15 * 60;
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** What the server mints at `at` (ms, its own clock). */
function token(at: number) {
  const iat = Math.floor(at / 1000);
  const payload = { w: 'ws-test', o: '', n: String(iat), iat, exp: iat + LIFETIME_S, rl: 'public' };
  return 'wss_' + btoa(JSON.stringify(payload)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') + '.sig';
}

/** `ahead`: how far the device's clock runs before the server's; `age`: how old the page's first token is. */
function visit({ ahead = 0, age = 0 }: { ahead?: number; age?: number }) {
  const serverNow = () => Date.now() - ahead;
  const began = Date.now();
  const refreshes: number[] = []; // minutes after the start
  boot({
    open: false,
    config: { _sessionToken: token(serverNow() - age) },
    api: (url) => {
      if (!url.includes('/api/widget/session/refresh')) return undefined;
      refreshes.push(Math.round((Date.now() - began) / MIN));
      return { body: { session_token: token(serverNow()) } };
    },
  });
  return refreshes;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-06-01T09:00:00Z'));
  resetWindow();
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide')); // the token manager's timer goes
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('the session token', () => {
  it('the right clock: renewed a minute before each one ends', async () => {
    const refreshes = visit({ age: 10 * MIN });
    await wait(35 * MIN);
    expect(refreshes).toEqual([4, 18, 32]);
  });

  it('a clock 20 minutes ahead: once at the start (its age is unknown), then on each one\'s lifetime', async () => {
    const refreshes = visit({ ahead: 20 * MIN });
    await wait(30 * MIN);
    expect(refreshes).toEqual([0, 14, 28]);
  });

  it('a clock 20 minutes behind: renewed before it ends all the same', async () => {
    const refreshes = visit({ ahead: -20 * MIN });
    await wait(30 * MIN);
    expect(refreshes).toEqual([14, 28]);
  });

  it('a token the loader renewed counts from when it came', async () => {
    const listeners: Array<(t: string) => void> = [];
    win.__gs_token = { get: () => '', set() {}, onChange: (fn: (t: string) => void) => { listeners.push(fn); } };
    const ahead = 20 * MIN;
    const refreshes = visit({ ahead });
    await wait(1_000);
    listeners.forEach((fn) => fn(token(Date.now() - ahead)));
    await wait(10 * MIN);
    expect(refreshes).toEqual([]);
    await wait(5 * MIN);
    expect(refreshes).toEqual([14]);
  });
});

describe('the team\'s return', () => {
  function closedTeam({ ahead, opensIn }: { ahead: number; opensIn: number }) {
    const opensAt = Date.now() - ahead + opensIn; // the server's clock
    const availability = () => (Date.now() - ahead < opensAt
      ? { state: 'offline', next_open_at: new Date(opensAt).toISOString() }
      : { state: 'online', next_open_at: null });
    const asked: number[] = [];
    const began = Date.now();
    boot({
      open: false,
      config: { availability: availability() },
      api: (url) => {
        if (!url.includes('/api/widget/availability')) return undefined;
        asked.push(Date.now() - began);
        return { body: { availability: availability() } };
      },
    });
    return asked;
  }

  it('the right clock: asked once, seconds after it is due', async () => {
    const asked = closedTeam({ ahead: 0, opensIn: 10 * MIN });
    await wait(20 * MIN);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toBeGreaterThanOrEqual(10 * MIN);
    expect(asked[0]).toBeLessThanOrEqual(10 * MIN + 30_000);
  });

  it('a clock 20 minutes ahead: at most once a minute until the server says it is back', async () => {
    const asked = closedTeam({ ahead: 20 * MIN, opensIn: 10 * MIN });
    await wait(20 * MIN);
    for (let i = 1; i < asked.length; i++) expect(asked[i] - asked[i - 1]).toBeGreaterThanOrEqual(MIN);
    expect(asked[asked.length - 1]).toBeGreaterThanOrEqual(10 * MIN);
    expect(asked[asked.length - 1]).toBeLessThanOrEqual(12 * MIN);
  });
});

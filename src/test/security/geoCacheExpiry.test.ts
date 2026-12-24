// @vitest-environment node
/**
 * The rounds that remove what the geo lookups keep: a raw IP after its
 * retention period and, in the same rounds, the places past their expiry.
 * The SQL side is in integration/contactsAndVisitors326.pg.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const lease = vi.hoisted(() => ({ taken: [] as string[], released: [] as string[], refuse: false }));
const purge = vi.hoisted(() => vi.fn(async () => 3));
const settings = vi.hoisted(() => vi.fn(async (): Promise<unknown> => { throw new Error('unreadable'); }));

vi.mock('../../../server/services/observability/tickerLease.js', () => ({
  acquireTickerLease: async (_c: unknown, name: string) => { if (lease.refuse) return false; lease.taken.push(name); return true; },
  releaseTickerLease: async (_c: unknown, name: string) => { lease.released.push(name); },
}));
vi.mock('../../../server/services/geo/ipCache.js', () => ({ purgeExpiredIpCache: purge }));
vi.mock('../../../server/services/geo/settings.js', () => ({ getMapGeoSettings: settings }));

const HOUR = 60 * 60 * 1000;
const config = {} as never;

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
  vi.spyOn(console, 'info').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  Object.assign(lease, { taken: [], released: [], refuse: false });
  purge.mockClear();
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('the geo caches’ expired rows', () => {
  it('go 15 minutes after boot and every six hours, whatever the raw IP pass found', async () => {
    const { startRawIpRetention } = await import('../../../server/services/geo/rawIpRetention.js');
    startRawIpRetention(config);
    startRawIpRetention(config);
    await vi.advanceTimersByTimeAsync(HOUR);
    expect(purge).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    expect(purge).toHaveBeenCalledTimes(3);
    expect(settings).toHaveBeenCalledTimes(3);
  });

  it('are one replica’s work at a time, and a failure waits for the next round', async () => {
    const { clearExpiredGeoCaches } = await import('../../../server/services/geo/rawIpRetention.js');
    expect(await clearExpiredGeoCaches(config)).toBe(3);
    purge.mockRejectedValueOnce(new Error('statement timeout'));
    expect(await clearExpiredGeoCaches(config)).toBeNull();
    expect(lease.taken).toEqual(['geo_cache_expiry', 'geo_cache_expiry']);
    expect(lease.released).toEqual(lease.taken);
    lease.refuse = true;
    expect(await clearExpiredGeoCaches(config)).toBeNull();
    expect(purge).toHaveBeenCalledTimes(2);
  });
});

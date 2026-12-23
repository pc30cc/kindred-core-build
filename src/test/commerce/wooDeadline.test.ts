/**
 * A visitor waits for the answer of a turn, so a call to the shop ends with
 * the time that turn has left (ctx.deadlineAt), however slow the shop is, and
 * a second try fits in it or is not made. Over the real httpClient.ts.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { WooCommerceConnector } from '../../../server/services/commerce/connectors/woocommerce.js';

const INSTALL = '11111111-1111-4111-8111-111111111111';
const woo = new WooCommerceConnector({ origin: 'https://93.184.216.34', installationId: INSTALL, secret: 's' });
const ctx = (ms: number) => ({ workspaceId: 'w', connectionId: 'c', installationId: INSTALL, capabilities: [] as never[], correlationId: 'corr', deadlineAt: Date.now() + ms });

const realFetch = globalThis.fetch;
let calls = 0;
const store = (answer: (signal: AbortSignal) => Promise<Response>) => {
  calls = 0;
  globalThis.fetch = vi.fn((_url: string, init: { signal: AbortSignal }) => { calls += 1; return answer(init.signal); }) as unknown as typeof fetch;
};
const silent = (signal: AbortSignal) => new Promise<Response>((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
});
const refusedAfter = (ms: number) => () => new Promise<Response>((_resolve, reject) => { setTimeout(() => reject(new TypeError('fetch failed')), ms); });

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); globalThis.fetch = realFetch; });

/** How long the call took, in the turn's own time, and how it ended. */
const outcome = async (call: () => Promise<unknown>) => {
  const startedAt = Date.now();
  const settled = call().then(() => ({ code: 'answered' }), (err: { code: string }) => ({ code: err.code })).then((r) => ({ ...r, ms: Date.now() - startedAt }));
  await vi.runAllTimersAsync();
  return settled;
};

describe('a shop slower than the turn', () => {
  it.each([
    ['a question about stock', () => woo.getAvailability(ctx(1_200), { productExternalId: '1' })],
    ['a question about the store', () => woo.getStoreInfo(ctx(1_200))],
  ])('%s is given up when the turn’s time is over', async (_what, call) => {
    store(silent);
    expect(await outcome(call)).toEqual({ code: 'commerce_timeout', ms: 1_200 });
    expect(calls).toBe(1);
  });

  it('a longer turn does not lengthen the wait for one answer', async () => {
    store(silent);
    expect(await outcome(() => woo.getStoreInfo(ctx(60_000)))).toEqual({ code: 'commerce_timeout', ms: 8_000 });
  });

  it('a second try gets what the first one left', async () => {
    let first = true;
    store((signal) => { if (!first) return silent(signal); first = false; return refusedAfter(500)(); });
    expect(await outcome(() => woo.getStoreInfo(ctx(1_200)))).toEqual({ code: 'commerce_timeout', ms: 1_200 });
    expect(calls).toBe(2);
  });

  it('and is not made when nothing is left', async () => {
    store(refusedAfter(1_100));
    expect(await outcome(() => woo.getStoreInfo(ctx(1_200)))).toEqual({ code: 'commerce_live_unavailable', ms: 1_100 });
    expect(calls).toBe(1);
  });
});

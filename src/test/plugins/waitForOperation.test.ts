/** Waiting for what the channels service is still doing, on a connection that drops an answer now and then. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { waitForOperation } from '@/lib/plugins-api';

type Answer = { status: number; body: unknown } | 'lost';
const RUNNING: Answer = { status: 200, body: { id: 'op1', status: 'running', errorCode: null } };
const DONE: Answer = { status: 200, body: { id: 'op1', status: 'succeeded', errorCode: null } };

/** Each question gets the next answer; the last one stands. */
function answers(...list: Answer[]) {
  const ask = vi.fn(async () => {
    const next = list.length > 1 ? list.shift() : list[0];
    if (next === 'lost') throw new TypeError('Failed to fetch');
    return new Response(JSON.stringify(next.body), { status: next.status });
  });
  vi.stubGlobal('fetch', ask);
  return ask;
}

/** How a wait of ten seconds ends. */
async function wait(signal?: AbortSignal) {
  const ended = waitForOperation('ws-1', 'op1', { timeoutMs: 10_000, signal }).then(({ status }) => status, (error) => error.code);
  await vi.advanceTimersByTimeAsync(20_000);
  return ended;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it.each<[string, Answer]>([
  ['no answer', 'lost'],
  ['a server that is being replaced', { status: 503, body: {} }],
  ['a proxy that gave up', { status: 502, body: {} }],
  ['too many questions', { status: 429, body: { error: 'rate_limited' } }],
])('asks again after %s', async (_what, answer) => {
  answers(RUNNING, answer, RUNNING, DONE);
  expect(await wait()).toBe('succeeded');
});

it('says so when nobody answers until the end', async () => {
  answers('lost');
  expect(await wait()).toBe('network');
});

it('gives up at once when the answer is no', async () => {
  const ask = answers({ status: 403, body: { error: 'forbidden' } });
  expect(await wait()).toBe('forbidden');
  expect(ask).toHaveBeenCalledTimes(1);
});

it('stops asking once the page is left', async () => {
  const ask = answers(RUNNING);
  expect(await wait(AbortSignal.abort())).toBe('running');
  expect(ask).toHaveBeenCalledTimes(1);
});

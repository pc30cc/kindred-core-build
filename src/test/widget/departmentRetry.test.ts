/**
 * A department list that could not be read is no answer: the chat goes on
 * without the picker for now, and the list is asked again. With the SHIPPED
 * runtime.js and the real renderers (coreFeaturesHarness.ts).
 *
 *  - the same page asks again a little later and shows the picker, while the
 *    visitor has written nothing;
 *  - the failure is never kept for the browser tab: the next page asks;
 *  - a picker on screen keeps its list when a refresh of it fails;
 *  - a visitor who is writing by then is not interrupted;
 *  - a service that stays down is asked every 15 seconds, never in a loop,
 *    and what is on screen is not drawn again until it answers.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, typeInto, type ApiAnswer, type BootOptions } from './coreFeaturesHarness';

beforeEach(() => { vi.useRealTimers(); resetWindow(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const caps = { chat: true, audio: false, video: false };
const LIST: ApiAnswer = {
  body: {
    mode: 'multi', channel: 'chat', default_department_id: null,
    visible_departments: [{ id: 'd-sales', name: 'فروش', capabilities: caps, online: true }, { id: 'd-support', name: 'پشتیبانی', capabilities: caps, online: true }],
  },
};
const DOWN: ApiAnswer = { status: 500, body: { error: 'internal' } };
const KEY = 'gs:dept:ws-test';
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** A page; `answer(n)` is what its nth department request gets. */
async function page(answer: (n: number) => ApiAnswer, opts: BootOptions = {}) {
  let asked = 0;
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  const h = boot({ ...opts, api: (u) => (u.includes('/api/widget/departments/visible') ? answer(++asked) : undefined) });
  await wait(300);
  h.runtime.setTab('chat');
  await wait(100);
  return { h, asked: () => asked, picker: () => !!h.q('.dept-picker') };
}

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  it('the same page asks again and shows the picker', async () => {
    const { h, asked, picker } = await page((n) => (n === 1 ? DOWN : LIST), { renderer });
    expect(picker()).toBe(false);
    expect(h.q('[data-msg-input]')).not.toBeNull();
    await wait(20_000);
    expect(asked()).toBe(2);
    expect(picker()).toBe(true);
  });
});

it('the next page of the tab asks for itself', async () => {
  const first = await page(() => DOWN);
  expect(first.picker()).toBe(false);
  const saved = sessionStorage.getItem(KEY);
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetWindow();
  if (saved) sessionStorage.setItem(KEY, saved);
  const next = await page(() => LIST);
  expect(next.asked()).toBe(1);
  expect(next.picker()).toBe(true);
});

it('an answer is still kept for the tab: the next page asks nothing', async () => {
  await page(() => LIST);
  const saved = sessionStorage.getItem(KEY)!;
  vi.useRealTimers();
  vi.restoreAllMocks();
  resetWindow();
  sessionStorage.setItem(KEY, saved);
  const next = await page(() => LIST);
  expect(next.asked()).toBe(0);
  expect(next.picker()).toBe(true);
});

it('a picker on screen keeps its list when its refresh fails, and waits a minute for the next', async () => {
  const { h, asked, picker } = await page((n) => (n === 1 ? LIST : DOWN));
  expect(picker()).toBe(true);
  await wait(61_000);
  h.runtime.setTab('home');
  h.runtime.setTab('chat');
  await wait(100);
  expect(asked()).toBe(2);
  expect(picker()).toBe(true);
  expect(h.q('[data-dept-id="d-support"]')).not.toBeNull();
  await wait(30_000);
  h.runtime.setTab('home');
  h.runtime.setTab('chat');
  await wait(100);
  expect(asked()).toBe(2);
});

it('a visitor who has written in the leave-a-message form keeps it', async () => {
  const { h, picker } = await page((n) => (n === 1 ? DOWN : LIST), { config: { availability: { state: 'offline', offline_mode: 'capture_message', next_open_at: null } } });
  const field = h.q<HTMLTextAreaElement>('[data-fb="message"]')!;
  typeInto(field, 'سفارشم نرسیده');
  await wait(60_000);
  expect(picker()).toBe(false);
  expect(h.q<HTMLTextAreaElement>('[data-fb="message"]')!.value).toBe('سفارشم نرسیده');
});

it('one who began to write while the list was on its way keeps the composer', async () => {
  let answer: (a: ApiAnswer) => void = () => {};
  const { h, picker } = await page((n) => (n === 1 ? DOWN : new Promise<ApiAnswer>((r) => { answer = r; }) as unknown as ApiAnswer));
  await wait(20_000);
  const composer = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
  typeInto(composer, 'سلام');
  answer(LIST);
  await wait(100);
  expect(picker()).toBe(false);
  expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.value).toBe('سلام');
});

it('a list that stays down is asked every 15 seconds, and never once a conversation is on', async () => {
  const { h, asked } = await page(() => DOWN);
  await wait(61_000);
  expect(asked()).toBe(5);
  await wait(60_000);
  expect(asked()).toBe(9);
  h.runtime.__test.setConnectionState('online');
  h.runtime.__test.send('سلام');
  await wait(20_000);
  const before = asked();
  await wait(120_000);
  expect(asked()).toBe(before);
});

it('a list that stays down draws nothing again, and its answer still brings the picker', async () => {
  const { h, asked, picker } = await page((n) => (n <= 3 ? DOWN : LIST), { config: { availability: { state: 'offline', offline_mode: 'capture_message', next_open_at: null } } });
  const field = h.q('[data-fb="message"]')!;
  await wait(40_000);
  expect(asked()).toBe(3);
  expect(h.q('[data-fb="message"]')).toBe(field);
  await wait(15_000);
  expect(asked()).toBe(4);
  expect(picker()).toBe(true);
});

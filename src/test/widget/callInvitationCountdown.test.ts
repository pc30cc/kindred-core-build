/**
 * The visitor's call invitation while its card is on screen, in every
 * template (the SHIPPED runtime.js): the time left goes down each second in
 * place, nothing is announced each second, and at zero the card says what an
 * expired invitation says. The time is the server's, whatever the device's
 * clock says.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, resetWindow, win } from './coreFeaturesHarness';

const NOW = new Date('2026-06-01T09:00:00Z').getTime();
const invite = (leftMs: number) => ({
  id: 'i-1', conversation_id: 'c1', role: 'system', sender_type: 'system', text: '', time: new Date(NOW).toISOString(),
  metadata: { kind: 'call_invitation', invitation_id: 'inv-1', channel: 'audio', status: 'pending', expires_at: new Date(NOW + leftMs).toISOString() },
});

async function thread(renderer: 'default' | 't1' | 't2', leftMs: number) {
  const h = boot({ renderer, hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }], history: { c1: [invite(leftMs)] } });
  await vi.advanceTimersByTimeAsync(300);
  h.runtime.__test.setConnectionState('online');
  await vi.advanceTimersByTimeAsync(50);
  return h;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  vi.setSystemTime(NOW);
  resetWindow();
});
afterEach(() => {
  window.dispatchEvent(new Event('pagehide'));
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  it('counts down in place and ends as an expired invitation', async () => {
    const h = await thread(renderer, 90_000);
    const card = h.q('[data-ci-card="inv-1"]')!;
    const line = card.querySelector('.ci-meta')!;
    expect(line.hasAttribute('aria-live')).toBe(false);
    const first = line.textContent;
    await vi.advanceTimersByTimeAsync(2000);
    expect(line.textContent).not.toBe(first);
    vi.setSystemTime(NOW + 60_000);
    await vi.advanceTimersByTimeAsync(1000);
    // The same node: nothing was drawn again.
    expect(h.q('[data-ci-card="inv-1"] .ci-meta')).toBe(line);
    expect(line.textContent).toContain('۳۰ ثانیه');
    expect(line.querySelector('.ci-pulse')).toBeTruthy();
    await vi.advanceTimersByTimeAsync(30_000);
    const over = h.q('[data-ci-card="inv-1"]')!;
    expect(over.classList.contains('ci-status-expired')).toBe(true);
    expect(over.textContent).toContain('دعوت منقضی شد');
    expect(over.querySelector('[data-ci-action]')).toBeNull();
  });
});

it('a device whose clock runs ahead shows the time really left', async () => {
  win.__gs_token = { __canonicalSession: true, get: () => 'tok', set() {}, onChange() { return () => {}; }, vc: '', now: () => Date.now() - 600_000 };
  vi.setSystemTime(NOW + 600_000);
  const h = await thread('default', 90_000);
  expect(h.q('[data-ci-card="inv-1"]')!.classList.contains('ci-status-pending')).toBe(true);
  expect(h.q('[data-ci-card="inv-1"] .ci-meta')!.textContent).toContain('۱ دقیقه و');
  await vi.advanceTimersByTimeAsync(2000);
  expect(h.q('[data-ci-card="inv-1"] .ci-meta')!.textContent).toContain('۱ دقیقه و');
});

it('on polling, a row the server still calls pending does not bring a run-out invitation back', async () => {
  let row = invite(20_000);
  let tones = 0;
  const param = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  const node = () => ({ type: '', frequency: param, gain: param, connect: (to: unknown) => to, disconnect() {}, start() { tones += 1; }, stop() {} });
  vi.stubGlobal('AudioContext', class { state = 'running'; currentTime = 0; destination = {}; resume() { return Promise.resolve(); } createOscillator = node; createGain = node; });
  const h = boot({
    chat: 'real', hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }],
    api: (url) => {
      if (url.includes('/api/realtime/connect')) return { body: { vendor: 'polling_builtin' } };
      if (url.includes('/api/widget/history')) return { body: { messages: [row] } };
      if (url.includes('/api/widget/poll')) return { body: { conversation_id: 'c1', status: 'open', messages: [row] } };
      return undefined;
    },
  });
  for (const type of ['pointerdown', 'click', 'keydown']) window.dispatchEvent(new Event(type));
  await vi.advanceTimersByTimeAsync(5_000);
  const card = () => h.q('[data-ci-card="inv-1"]')!;
  expect(card().classList.contains('ci-status-pending')).toBe(true);
  await vi.advanceTimersByTimeAsync(17_000);
  expect(tones).toBeGreaterThan(0);
  tones = 0;
  // Every quarter of a second over several polls: never open again.
  for (let i = 0; i < 48; i++) {
    expect(card().classList.contains('ci-status-expired')).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
  }
  expect(h.fetches.filter((url) => url.includes('/api/widget/poll')).length).toBeGreaterThan(3);
  expect(tones).toBe(0);
  // Invited again with more time, it is open again.
  row = invite(120_000);
  await vi.advanceTimersByTimeAsync(5_000);
  expect(card().classList.contains('ci-status-pending')).toBe(true);
});

/** A thread on polling whose history and polls answer this invitation. */
function polled(leftMs: number) {
  const row = invite(leftMs);
  return boot({
    chat: 'real', hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }],
    api: (url) => {
      if (url.includes('/api/realtime/connect')) return { body: { vendor: 'polling_builtin' } };
      if (/api\/widget\/(history|poll)/.test(url)) return { body: { conversation_id: 'c1', status: 'open', messages: [row] } };
      return undefined;
    },
  });
}

it('a page opened after the end shows it as run out at once', async () => {
  const h = polled(-5_000);
  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    await vi.advanceTimersByTimeAsync(100);
    const card = h.q('[data-ci-card="inv-1"]');
    if (card) seen.add(/ci-status-(\w+)/.exec(card.className)![1]);
  }
  expect([...seen]).toEqual(['expired']);
});

it('one being joined when its time ends stays the answer\'s to change', async () => {
  // The call module never comes in: the join gives up after 8 seconds.
  (win as Record<string, unknown>).__gs_call = undefined;
  (win as Record<string, unknown>).__gs_call_ready = new Promise(() => {});
  const h = polled(8_000);
  await vi.advanceTimersByTimeAsync(5_000);
  h.q<HTMLButtonElement>('[data-ci-action="join"]')!.click();
  await vi.advanceTimersByTimeAsync(6_500);
  expect(h.q('[data-ci-action="join"]')?.getAttribute('aria-busy')).toBe('true');
  await vi.advanceTimersByTimeAsync(5_000);
  expect(h.q('[data-ci-card="inv-1"]')!.classList.contains('ci-status-expired')).toBe(true);
});

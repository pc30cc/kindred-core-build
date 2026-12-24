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

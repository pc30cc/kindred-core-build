/**
 * What the visitor learns of the operator, and when.
 *
 *  - The answer shows within 2 seconds: a page that waits asks that often,
 *    a page in the call or out of sight every 5, and LiveKit's client is
 *    there before the answer (never on a page load without a call).
 *  - The call's time is the server's: from when the visitor was in it.
 *  - The operator's muted microphone has a mark; with their camera off the
 *    voice layout with their face shows, never an empty stage, and the same
 *    video element comes back with the picture.
 *  - The whole consent row of the form switches it, its sentence too.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type CallServerState, type Engine, type Locale,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');
const iso = (t: number) => new Date(t).toISOString();

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

const next = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); await settle(); };

function started(s: CallServerState, o: { locale?: Locale; mountExtra?: Record<string, unknown> } = {}) {
  const api = fakeApi(callRoutes(s, (req) => (req.path.endsWith('/calls/request') ? { body: { call_id: 'c1', session: 'S1', queue_position: 1 } } : undefined)));
  const m = mountCallWidget({ locale: o.locale ?? 'en', now: NOW, liveKit: true, fetch: api.fetch, mountExtra: o.mountExtra });
  m.loadLinks();
  const polls = () => api.requests.filter((r) => /\/status$/.test(r.path)).length;
  return { m, c: m.ctrl as unknown as Engine, polls };
}

describe('the answer reaches the visitor', () => {
  it('a page that waits asks every 2 s, one in the call every 5', async () => {
    const s: CallServerState = { state: 'queued', position: 1 };
    const { m, c, polls } = started(s);
    m.ctrl.startCall('voice');
    await settle();
    expect([c.state, polls()]).toEqual(['queue_waiting', 1]);
    await next(10_000);
    expect(polls()).toBe(6);
    s.state = 'active';
    await next(2_000);
    expect([c.state, polls()]).toEqual(['in_call', 7]);
    // The one already on its way, then every 5 s.
    await next(2_000);
    expect(polls()).toBe(8);
    await next(10_000);
    expect(polls()).toBe(10);
  });

  it('a page out of sight asks every 5 s while it waits, and one that left the line not at all', async () => {
    const { m, polls } = started({ state: 'queued', position: 1 });
    m.ctrl.startCall('voice');
    await settle();
    Object.defineProperty(m.win.document, 'visibilityState', { configurable: true, get: () => 'hidden' });
    await next(2_000);
    expect(polls()).toBe(2);
    await next(10_000);
    expect(polls()).toBe(4);
    m.ctrl.reset();
    await next(20_000);
    expect(polls()).toBe(4);
  });

  it('LiveKit\'s client comes while the call waits, not with the page', async () => {
    const load = vi.fn();
    const { m } = started({ state: 'queued', position: 1 }, { mountExtra: { loadLiveKitSdk: load } });
    await settle();
    expect(load).not.toHaveBeenCalled();
    m.ctrl.startCall('voice');
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });
});

describe('the call\'s time', () => {
  it('runs from when the visitor was in it, not from the operator\'s answer', async () => {
    const s: CallServerState = { state: 'queued', position: 1 };
    const { m, c } = started(s);
    m.ctrl.startCall('voice');
    await settle();
    // The answer first: the visitor is not in the room yet.
    Object.assign(s, { state: 'active', startedAt: iso(NOW - 8_000), connectedAt: null });
    await next(2_000);
    expect(c.callStartedAt).toBe(NOW - 8_000);
    s.connectedAt = iso(NOW - 3_000);
    await next(5_000);
    expect(c.callStartedAt).toBe(NOW - 3_000);
    // Set once: a later answer moves nothing.
    s.connectedAt = iso(NOW - 1_000);
    await next(5_000);
    expect(c.callStartedAt).toBe(NOW - 3_000);
  });
});

/** In a call with `op-a`, who sends sound (and a picture). */
async function talking(type: 'audio' | 'video', locale: Locale = 'en') {
  const p = started({ state: 'active', type, name: 'Sara Ahmadi' }, { locale });
  p.m.open();
  p.m.ctrl.startCall(type === 'video' ? 'video' : 'voice');
  await settle();
  p.m.lk!.room().join('op-a', { video: type === 'video' });
  await settle();
  return { ...p, room: p.m.lk!.room() };
}

describe('the operator\'s microphone and camera', () => {
  it.each<[Locale, string, string]>([
    ['en', 'Operator is muted', 'Operator'], ['fa', 'میکروفون اپراتور خاموش است', 'اپراتور'], ['tr', 'Operatör sessizde', 'Operatör'],
  ])('%s: a muted operator is marked beside their name, until they speak again', async (locale, muted, label) => {
    const { m, room } = await talking('audio', locale);
    const role = () => m.q('[data-screen="voice"] .rl')!;
    const icon = () => role().querySelector('svg')!.hasAttribute('hidden');
    expect([role().textContent, icon()]).toEqual([label, true]);
    room.mute('op-a', 'audio');
    expect([role().textContent, icon()]).toEqual([muted, false]);
    room.mute('op-a', 'audio', true);
    expect([role().textContent, icon()]).toEqual([label, true]);
  });

  it('an operator without a microphone is marked once it had its 6 s to open, until one comes', async () => {
    const { m } = await talking('audio');
    const room = m.lk!.room();
    room.leave('op-a');
    room.join('op-b', { mic: false });
    const at = async (ms: number) => { m.setNow(NOW + ms); await next(1_000); return m.q('[data-screen="voice"] .rl')!.textContent; };
    expect(await at(5_000)).toBe('Operator');
    expect(await at(7_000)).toBe('Operator is muted');
    room.join('op-c');
    expect(await at(8_000)).toBe('Operator');
  });

  it.each(['audio', 'video'] as const)('the minimised %s call shows it too, by name for a screen reader', async (type) => {
    const { m, room } = await talking(type);
    m.ctrl.toggleOpen();
    await settle();
    const mark = () => m.q(`${type === 'audio' ? '.mc small' : '.mvid .t'} [role="img"][aria-label="Operator is muted"]`)!;
    expect(mark().hasAttribute('hidden')).toBe(true);
    room.mute('op-a', 'audio');
    expect(mark().hasAttribute('hidden')).toBe(false);
    room.mute('op-a', 'audio', true);
    expect(mark().hasAttribute('hidden')).toBe(true);
  });

  it('a camera switched off shows the operator\'s face, and the same video element comes back', async () => {
    const { m, room } = await talking('video');
    const screen = () => m.q('[data-screen="video"]')!;
    const video = screen().querySelector('.feed video')!;
    expect(video).toBeTruthy();
    room.mute('op-a', 'audio');
    expect(screen().querySelector('.vtop [aria-label="Operator is muted"]')!.hasAttribute('hidden')).toBe(false);

    room.mute('op-a', 'video');
    expect(screen().querySelector('.orb .core.sil')).toBeTruthy();
    expect(screen().querySelector('.feed')).toBeNull();
    // Out of sight, but on the page: a <video> taken off it stops.
    expect(video.isConnected).toBe(true);
    expect(video.closest('[hidden]')).toBeTruthy();

    // Minimised meanwhile: the bar with their face, not an empty window.
    m.ctrl.toggleOpen();
    await settle();
    expect(m.q('.mvid')).toBeNull();
    expect(video.isConnected).toBe(true);
    room.mute('op-a', 'video', true);
    expect(m.q('.mvid .feed')!.contains(video)).toBe(true);
    m.ctrl.toggleOpen();
    await settle();
    expect(screen().querySelector('.feed')!.contains(video)).toBe(true);
  });
});

describe('the consent row of the form', () => {
  it('its sentence switches it as the switch does', async () => {
    const m = mountCallWidget({
      locale: 'en', now: NOW, liveKit: true,
      bootstrap: { recording: { effective_enabled: true, consent_required: true } },
    });
    m.open();
    m.ctrl.startCall('voice');
    await settle();
    const sw = m.q('[data-screen="precall"] [role="switch"]')!;
    const states: Array<[string | null, unknown]> = [];
    for (const sel of ['.cons .tx', '[role="switch"]', '.cons']) {
      m.click(`[data-screen="precall"] ${sel}`);
      states.push([sw.getAttribute('aria-checked'), m.ctrl.formData.consent]);
    }
    expect(states).toEqual([['true', true], ['false', false], ['true', true]]);
  });
});

/**
 * What the visitor switched off in a call (the microphone, the camera) stays
 * off where that call goes on: after a refresh or a click to the site's next
 * page, and when it is taken to another tab. The device is not even opened
 * there, its button shows it as off, and one press opens it. A new call
 * starts with its devices on.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle,
  type CallServerState, type Engine, type FakeLiveKitControls, type Mounted,
} from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

type Win = Mounted['win'];

/** A page of the site in the visitor's call `id`; `from`: the page before it, whose stored values the browser keeps. */
async function page(type: 'audio' | 'video', opts: { from?: Win; id?: string; lk?: Partial<FakeLiveKitControls>; setup?: (win: Win) => void } = {}) {
  const s: CallServerState = { state: 'active', agent: 'A', name: 'Sara', startedAt: new Date(NOW - 60_000).toISOString(), type };
  const m = mountCallWidget({
    locale: 'en', now: NOW, liveKit: { early: true, present: ['op-a'], ...opts.lk }, fetch: fakeApi(callRoutes(s)).fetch,
    bootstrap: { active_call: { call_id: opts.id ?? 'c1', state: 'active', session: 'S1', call_type: type, created_at: new Date(NOW - 60_000).toISOString(), queue_position: null } },
    setup: (win) => {
      const before = opts.from?.localStorage;
      for (let i = 0; before && i < before.length; i += 1) win.localStorage.setItem(before.key(i)!, before.getItem(before.key(i)!)!);
      opts.setup?.(win);
    },
  });
  await settle();
  m.loadLinks();
  const c = m.ctrl as unknown as Engine;
  const button = (action: 'mute' | 'cam') => m.q(`.scr.on [data-action="${action}"]`)!.getAttribute('aria-pressed');
  return { m, c, button, win: m.win, lp: () => m.lk!.room().localParticipant };
}
const press = async (p: Awaited<ReturnType<typeof page>>, action: 'mute' | 'cam') => { p.m.click(`.scr.on [data-action="${action}"]`); await settle(); };

describe('switched off in a call that goes on at the next page', () => {
  it('the microphone: not opened, shown as off, and one press opens it', async () => {
    const first = await page('audio');
    expect(first.c.micOn).toBe(true);
    await press(first, 'mute');
    expect(first.c.micOn).toBe(false);

    const next = await page('audio', { from: first.win });
    expect(next.c.connectStatus).toBe('in_call');
    expect(next.lp().created).toEqual([]);
    expect(next.lp().published).toEqual([]);
    expect(next.lp().micCalls).toEqual([]);
    expect(next.c.micOn).toBe(false);
    expect(next.button('mute')).toBe('true');

    await press(next, 'mute');
    expect(next.lp().micCalls).toEqual([true]);
    expect(next.c.micOn).toBe(true);
    // On again: the page after that opens it as a call does.
    const last = await page('audio', { from: next.win });
    expect(last.lp().published).toEqual([{ kind: 'audio', source: 'microphone' }]);
    expect(last.c.micOn).toBe(true);
  });

  it('the camera of a video call: only the microphone is opened', async () => {
    const first = await page('video');
    expect(first.c.camOn).toBe(true);
    await press(first, 'cam');

    const next = await page('video', { from: first.win });
    expect(next.lp().created).toEqual([{ audio: true, video: false }]);
    expect(next.lp().published).toEqual([{ kind: 'audio', source: 'microphone' }]);
    expect(next.lp().camCalls).toEqual([]);
    expect([next.c.micOn, next.c.camOn, next.c.cameraDenied]).toEqual([true, false, false]);
    expect(next.button('cam')).toBe('true');

    await press(next, 'cam');
    expect(next.lp().camCalls).toEqual([true]);
    expect(next.c.camOn).toBe(true);
  });

  it('only the microphone of a video call: the camera goes on', async () => {
    const first = await page('video');
    await press(first, 'mute');
    const next = await page('video', { from: first.win });
    expect(next.lp().created).toEqual([{ audio: false, video: true }]);
    expect(next.lp().published).toEqual([{ kind: 'video', source: 'camera' }]);
    expect(next.lp().micCalls).toEqual([]);
    expect([next.c.micOn, next.c.camOn]).toEqual([false, true]);
  });

  it('a camera the browser refused was not switched off: asked for again', async () => {
    const first = await page('video', { lk: { early: false, camDenials: 1 } });
    expect(first.c.cameraDenied).toBe(true);
    await press(first, 'mute');
    const next = await page('video', { from: first.win });
    expect(next.lp().created).toEqual([{ audio: false, video: true }]);
    expect(next.c.camOn).toBe(true);
  });

  it('a press that did not go through is not remembered', async () => {
    const first = await page('audio');
    first.lp().setMicrophoneEnabled = () => Promise.reject(new Error('no'));
    await press(first, 'mute');
    expect(first.c.micOn).toBe(true);
    const next = await page('audio', { from: first.win });
    expect(next.c.micOn).toBe(true);
  });

  it('taken back from another tab: as the visitor left it there', async () => {
    const here = await page('audio');
    here.m.lk!.room().emit('disconnected', 'DUPLICATE_IDENTITY');
    const there = await page('audio');
    await press(there, 'mute');
    here.win.localStorage.setItem('ccw_call_off_audio', there.win.localStorage.getItem('ccw_call_off_audio')!);
    (here.m.ctrl as unknown as { takeCall(): void }).takeCall();
    await settle();
    expect(here.m.lk!.rooms).toHaveLength(2);
    expect(here.lp().created).toEqual([]);
    expect([here.c.connectStatus, here.c.micOn]).toEqual(['in_call', false]);
  });

  it('another call starts with its devices on', async () => {
    const first = await page('video');
    await press(first, 'mute');
    await press(first, 'cam');
    const other = await page('video', { from: first.win, id: 'c2' });
    expect(other.lp().created).toEqual([{ audio: true, video: true }]);
    expect([other.c.micOn, other.c.camOn]).toEqual([true, true]);
  });

  it('opened again while the page was still connecting: on, and shown as on', async () => {
    const first = await page('audio');
    await press(first, 'mute');
    let connected!: () => void;
    const next = await page('audio', {
      from: first.win,
      setup: (win) => {
        const kit = (win as unknown as { LivekitClient: { Room: { prototype: { connect(url: string): Promise<void> } } } }).LivekitClient.Room.prototype;
        const connect = kit.connect;
        kit.connect = function hold(url: string) { return new Promise<void>((r) => { connected = r; }).then(() => connect.call(this, url)); };
      },
    });
    expect(next.c.connectStatus).toBe('connecting_media');
    next.c.toggleMic();
    await settle();
    connected();
    await settle();
    expect(next.c.connectStatus).toBe('in_call');
    expect(next.lp().micCalls).toEqual([true]);
    expect(next.c.micOn).toBe(true);
  });
});

describe('the operator\'s sound without an open microphone', () => {
  /** A browser that plays sound without a gesture only while it records: the room says so. */
  async function heldBack(muted: boolean) {
    const first = await page('audio');
    if (muted) await press(first, 'mute');
    const next = await page('audio', { from: first.win });
    const room = Object.assign(next.m.lk!.room(), { canPlaybackAudio: false, started: 0, startAudio() { room.started += 1; room.canPlaybackAudio = true; return Promise.resolve(); } });
    const gesture = (type: string) => next.win.document.body.dispatchEvent(new next.win.Event(type, { bubbles: true }));
    return { ...next, room, gesture };
  }

  it.each(['pointerup', 'keydown'])('starts with the visitor\'s next %s on the page, once', async (type) => {
    const p = await heldBack(true);
    p.gesture(type);
    p.gesture(type);
    expect(p.room.started).toBe(1);
  });

  it('nothing of it once the visitor has left the call', async () => {
    const p = await heldBack(true);
    p.c.disconnectRoom();
    p.gesture('pointerup');
    expect(p.room.started).toBe(0);
  });
});

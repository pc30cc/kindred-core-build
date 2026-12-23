/**
 * The sound of a wait (public/call-widget/runtime.js, Ringback): the music or
 * the generated tone, and the announcement, that a visitor in the line hears.
 *
 *  - A gesture starts the sound while the browser waits for one, and only
 *    then: once it plays, a key, a press or a touch on the page changes
 *    nothing.
 *  - An announcement whose file does not play waits for no gesture.
 *  - Muted is muted: an uploaded music's element is muted itself, since iOS
 *    takes no volume from a page.
 *  - The sound button does what it shows: "Unmute sound" never ends muted,
 *    though the press that comes before its click started the sound already.
 *
 * The page's AudioContext and Audio are fakes that count what is started.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callRoutes, closeCallWidgets, fakeApi, mountCallWidget, settle, type Mounted } from './mountCallWidget';

const NOW = Date.parse('2026-10-22T07:30:00Z');

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] }); });
afterEach(() => { closeCallWidgets(); vi.useRealTimers(); });

interface FakeSound { src: string; loop: boolean; muted: boolean; readonly volume: number; plays: number; paused: boolean }

/** A page back in the line (`cfg`: its queue_experience); the browser plays from the first gesture on, or at once (`allowed`). */
async function waiting(cfg: Record<string, unknown>, opts: { allowed?: boolean; refuse?: (src: string) => string | null } = {}) {
  const page = { allowed: opts.allowed ?? false, notes: 0, sounds: [] as FakeSound[] };
  const setup = (win: Mounted['win']) => {
    const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
    const node = () => ({ type: '', frequency: param, gain: param, connect: (to: unknown) => to, start() {}, stop() {}, addEventListener() {} });
    class AudioContext {
      state = 'suspended';
      currentTime = 0;
      destination = node();
      held: Array<() => void> = [];
      /** As browsers do: `running` a moment later, or once a gesture allows it. */
      resume() {
        return new Promise<void>((r) => { this.held.push(r); void Promise.resolve().then(() => this.go()); });
      }
      go() {
        if (!page.allowed) return;
        this.state = 'running';
        for (const r of this.held.splice(0)) r();
      }
      createOscillator() { page.notes += 1; return node(); }
      createGain() { return node(); }
    }
    class Audio {
      loop = false; muted = false; plays = 0; paused = true; currentTime = 0;
      constructor(public src: string) { page.sounds.push(this); }
      get volume() { return 1; }
      set volume(_v: number) { /* iOS: the device's buttons only */ }
      play() {
        const refused = opts.refuse?.(this.src) ?? (page.allowed ? null : 'NotAllowedError');
        if (refused) return Promise.reject(Object.assign(new Error(refused), { name: refused }));
        this.plays += 1; this.paused = false;
        return Promise.resolve();
      }
      pause() { this.paused = true; }
    }
    Object.assign(win, { AudioContext, Audio });
  };
  const m = mountCallWidget({
    locale: 'en', now: NOW, setup, fetch: fakeApi(callRoutes({ state: 'queued', position: 2 })).fetch,
    bootstrap: {
      queue_experience: { ringback_enabled: true, ...cfg },
      active_call: { call_id: 'c1', state: 'queued', session: 'S1', call_type: 'audio', created_at: new Date(NOW - 60_000).toISOString(), queue_position: 2 },
    },
  });
  m.loadLinks();
  await settle();
  const press = async (type: string, on: EventTarget = m.win.document.body) => {
    on.dispatchEvent(new m.win.Event(type, { bubbles: true, composed: true }));
    await settle();
  };
  /** A pointer's click (`detail` 1), after its press. */
  const tap = (on: EventTarget) => { on.dispatchEvent(new m.win.MouseEvent('click', { bubbles: true, composed: true, detail: 1 })); };
  return { m, page, press, tap, audio: m.context().audio };
}

describe('a gesture while the visitor waits', () => {
  it('starts nothing again once the sound plays', async () => {
    const { page, press, audio } = await waiting({}, { allowed: true });
    expect(audio.isActive()).toBe(true);
    expect(audio.needsGesture()).toBe(false);
    expect(page.notes).toBeGreaterThan(0);
    const before = page.notes;
    for (const type of ['keydown', 'pointerdown', 'touchstart', 'keydown']) await press(type);
    expect(page.notes).toBe(before);
  });

  it('starts the sound the browser held back, once', async () => {
    const { page, press, audio } = await waiting({});
    expect(audio.needsGesture()).toBe(true);
    page.allowed = true;
    await press('pointerdown');
    expect(audio.needsGesture()).toBe(false);
    const playing = page.notes;
    expect(playing).toBeGreaterThan(12);
    await press('touchstart');
    await press('keydown');
    expect(page.notes).toBe(playing);
  });

  it('is not asked for by an announcement whose file does not play', async () => {
    const { page, audio } = await waiting(
      { ringback_announcement_audio_url: 'https://cdn.example/gone.mp3' },
      { allowed: true, refuse: () => 'NotSupportedError' },
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(page.sounds.map((s) => s.src)).toEqual(['https://cdn.example/gone.mp3']);
    expect(audio.needsGesture()).toBe(false);
  });

  it('is asked for by one the browser held back', async () => {
    const { audio } = await waiting(
      { ringback_announcement_audio_url: 'https://cdn.example/wait.mp3' },
      { allowed: true, refuse: () => 'NotAllowedError' },
    );
    await vi.advanceTimersByTimeAsync(2_000);
    await settle();
    expect(audio.needsGesture()).toBe(true);
  });
});

describe('uploaded music', () => {
  const MUSIC = { ringback_mode: 'music', ringback_music_url: 'https://cdn.example/hold.mp3' };

  it('is muted at the element, where the volume does nothing, and heard again after', async () => {
    const { page, audio } = await waiting(MUSIC, { allowed: true });
    const [music] = page.sounds;
    expect(music).toMatchObject({ src: MUSIC.ringback_music_url, loop: true, paused: false, muted: false });
    audio.setMuted(true);
    expect(music.muted).toBe(true);
    audio.setMuted(false);
    expect(music).toMatchObject({ muted: false, paused: false });
  });

  it('starts muted when the visitor had muted the wait before (another page of the site)', async () => {
    const { m, page, audio } = await waiting(MUSIC, { allowed: true });
    audio.setMuted(true);
    audio.startFromGesture(MUSIC);
    expect(page.sounds).toHaveLength(1);
    expect(page.sounds[0].muted).toBe(true);
    expect(m.win.sessionStorage.getItem('ccw_ringback_muted')).toBe('1');
  });
});

describe('the sound button', () => {
  it('"Unmute sound" plays: the press before its click has started the sound already', async () => {
    const { m, page, press, tap, audio } = await waiting({});
    const b = m.q<HTMLButtonElement>('[data-screen="queue"] [data-action="sound"]')!;
    expect(b.getAttribute('aria-label')).toBe('Unmute sound');
    page.allowed = true;
    await press('pointerdown', b);
    expect(audio.needsGesture()).toBe(false);
    // The wait's clock renders each second, also between a press and its click.
    m.ctrl.render();
    tap(b);
    expect(audio.isMuted()).toBe(false);
    expect(b.getAttribute('aria-label')).toBe('Mute sound');
    await press('pointerdown', b);
    tap(b);
    expect(audio.isMuted()).toBe(true);
    expect(b.getAttribute('aria-label')).toBe('Unmute sound');
    // A press let go elsewhere, then a key: what the button shows now.
    await press('pointerdown', b);
    audio.setMuted(false);
    m.ctrl.render();
    b.click();
    expect(audio.isMuted()).toBe(true);
  });
});

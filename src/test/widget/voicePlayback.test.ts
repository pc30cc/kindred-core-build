/**
 * A voice message the visitor listens to, in the SHIPPED runtime.js with each
 * template's real renderer (coreFeaturesHarness.ts):
 *
 *  - the thread repaints under it (a new message, a read tick, the operator
 *    typing in t1/t2) and it goes on: its player is the same element, put
 *    back in the same task, with its place, its speed and its file;
 *  - a press on its timeline seeks and a drag follows that finger until it
 *    is lifted; a press the browser turns into a scroll (pointercancel) is
 *    no seek, and nothing on the page seeks after it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, flush, resetWindow, type Dict } from './coreFeaturesHarness';

const VOICE = { id: 'att-voice', kind: 'audio', mime_type: 'audio/webm', file_name: 'voice.webm', size_bytes: 300 };
const message = (id: string, extra: Dict = {}) => ({
  id, role: 'agent', sender_type: 'agent', sender_name: 'سارا', text: 'سلام', time: new Date().toISOString(), ...extra,
});

beforeEach(() => {
  vi.useRealTimers();
  resetWindow();
  const url = URL as unknown as Dict;
  url.createObjectURL = () => 'blob:voice';
  url.revokeObjectURL = () => {};
});
afterEach(() => { vi.restoreAllMocks(); });

/** The media state jsdom does not have. */
function media(el: HTMLAudioElement, state: { paused: boolean; currentTime: number; duration: number }) {
  for (const key of ['paused', 'currentTime', 'duration'] as const) {
    Object.defineProperty(el, key, { configurable: true, get: () => state[key], set: (v) => { (state as Dict)[key] = v; } });
  }
  return state;
}

async function thread(renderer: 'default' | 't1' | 't2') {
  const h = boot({
    renderer,
    realtime: true,
    hint: { tab: 'chat', conversationId: 'c1' },
    conversations: [{ id: 'c1' }],
    history: { c1: [message('m-1', { text: '', attachment: VOICE })] },
  });
  await flush(40);
  const audio = () => h.q<HTMLAudioElement>('[data-audio-el]')!;
  const player = () => h.q('[data-audio-player]')!;
  expect(audio().getAttribute('src')).toBe('blob:voice');
  return { h, audio, player };
}

describe.each(['default', 't1', 't2'] as const)('%s: a repaint of the thread', (tpl) => {
  it('leaves the voice message that plays where it is', async () => {
    const { h, audio, player } = await thread(tpl);
    const el = audio();
    const root = player();
    const state = media(el, { paused: false, currentTime: 7, duration: 20 });
    el.playbackRate = 1.5;
    const files: string[] = [];
    Object.defineProperty(el, 'src', { configurable: true, get: () => el.getAttribute('src'), set: (v) => { files.push(v); } });

    h.emitMessages([message('m-2')]);
    await flush(5);
    expect(h.body.textContent).toContain('سلام');
    expect(h.shadow.querySelectorAll('[data-audio-player]')).toHaveLength(1);
    expect(audio()).toBe(el);
    expect(player()).toBe(root);
    // Its row, in its place: before the new one.
    expect([...h.shadow.querySelectorAll('.msg-row')].findIndex((r) => r.contains(el))).toBe(0);

    h.emitTyping();
    await flush(5);
    expect(audio()).toBe(el);
    expect(state).toEqual({ paused: false, currentTime: 7, duration: 20 });
    expect(el.playbackRate).toBe(1.5);
    // The file is not set again: that would start it over.
    expect(files).toEqual([]);
  });

  it('a voice message paused halfway keeps its place; one never played is drawn again', async () => {
    const { h, audio } = await thread(tpl);
    const fresh = audio();
    h.emitMessages([message('m-2')]);
    await flush(5);
    const el = audio();
    expect(el).not.toBe(fresh);
    expect(el.getAttribute('src')).toBe('blob:voice');
    media(el, { paused: true, currentTime: 3, duration: 20 });
    h.emitMessages([message('m-3')]);
    await flush(5);
    expect(audio()).toBe(el);
  });
});

describe('the timeline', () => {
  const at = (type: string, x: number, pointerId = 1) =>
    Object.assign(new MouseEvent(type, { bubbles: true, composed: true, clientX: x }), { pointerId });

  async function timeline() {
    const { h, audio } = await thread('default');
    const state = media(audio(), { paused: false, currentTime: 2, duration: 100 });
    const track = h.q('[data-audio-seek]')!;
    track.getBoundingClientRect = () => ({ left: 0, width: 200 }) as DOMRect;
    return { state, track };
  }

  it('a drag follows the finger that pressed it, until it is lifted', async () => {
    const { state, track } = await timeline();
    track.dispatchEvent(at('pointerdown', 100));
    expect(state.currentTime).toBe(50);
    window.dispatchEvent(at('pointermove', 20, 2));
    expect(state.currentTime).toBe(50);
    window.dispatchEvent(at('pointermove', 120));
    expect(state.currentTime).toBe(60);
    window.dispatchEvent(at('pointerup', 120));
    window.dispatchEvent(at('pointermove', 20));
    expect(state.currentTime).toBe(60);
  });

  it('a scroll that starts on it is no seek, and the next touches of the page are none', async () => {
    const { state, track } = await timeline();
    // A finger may still scroll the thread from here; across, it seeks.
    expect(track.style.touchAction).toBe('pan-y');
    track.dispatchEvent(at('pointerdown', 100));
    window.dispatchEvent(at('pointercancel', 0));
    expect(state.currentTime).toBe(2);
    window.dispatchEvent(at('pointermove', 180));
    expect(state.currentTime).toBe(2);
  });
});

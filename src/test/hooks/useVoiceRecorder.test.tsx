/**
 * The operator's voice note (team chat, mobile inbox): a note that reaches
 * the five-minute limit stops by itself, lets go of the microphone, and is
 * still sent when the operator presses send.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useVoiceRecorder } from '@/hooks/useVoiceRecorder';

/** Spec-like MediaRecorder: stop() on an inactive recorder does nothing and fires nothing. */
class FakeRecorder {
  static instances: FakeRecorder[] = [];
  static isTypeSupported = (m: string) => m === 'audio/webm';
  state: 'inactive' | 'recording' = 'inactive';
  mimeType = 'audio/webm';
  ondataavailable: ((e: { data: Blob }) => void) | null = null;
  onstop: (() => void) | null = null;
  stopCalls = 0;
  constructor(public stream: unknown) { FakeRecorder.instances.push(this); }
  start() { this.state = 'recording'; }
  stop() {
    this.stopCalls += 1;
    if (this.state === 'inactive') return;
    this.state = 'inactive';
    // The browser hands the data, then the stop event, a task later.
    setTimeout(() => {
      this.ondataavailable?.({ data: new Blob([new Uint8Array(4096)], { type: 'audio/webm' }) });
      this.onstop?.();
    }, 0);
  }
}

let track: { stop: ReturnType<typeof vi.fn> };

beforeEach(() => {
  vi.useFakeTimers();
  FakeRecorder.instances = [];
  track = { stop: vi.fn() };
  (window as unknown as { MediaRecorder?: unknown }).MediaRecorder = FakeRecorder;
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: vi.fn(async () => ({ getTracks: () => [track] })) },
  });
});

afterEach(() => {
  vi.useRealTimers();
  delete (window as unknown as { MediaRecorder?: unknown }).MediaRecorder;
});

async function startRecording(maxSeconds = 5) {
  const hook = renderHook(() => useVoiceRecorder(maxSeconds));
  await act(async () => { await hook.result.current.start(); });
  expect(hook.result.current.recording).toBe(true);
  return hook;
}

describe('useVoiceRecorder', () => {
  it('a note stopped by hand is sent and the microphone released', async () => {
    const { result } = await startRecording();
    await act(async () => { vi.advanceTimersByTime(2000); });
    let file: File | null = null;
    await act(async () => {
      const p = result.current.stop();
      await vi.runAllTimersAsync();
      file = await p;
    });
    expect(file).toBeInstanceOf(File);
    expect(file!.type).toBe('audio/webm');
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.recording).toBe(false);
  });

  it('at the limit it stops by itself, frees the mic, freezes the clock, and the note is still sent', async () => {
    const { result } = await startRecording(5);
    await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
    const rec = FakeRecorder.instances[0];
    expect(rec.state).toBe('inactive');
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.seconds).toBe(5);
    // The clock does not run past the limit.
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(result.current.seconds).toBe(5);
    // Waiting to be sent or dropped.
    expect(result.current.recording).toBe(true);

    let file: File | null = null;
    await act(async () => {
      const p = result.current.stop();
      await vi.runAllTimersAsync();
      file = await p;
    });
    expect(file).toBeInstanceOf(File);
    expect(file!.size).toBeGreaterThan(512);
    // No second stop() on the stopped recorder.
    expect(rec.stopCalls).toBe(1);
    expect(result.current.recording).toBe(false);
  });

  it('cancel drops the note and frees the mic', async () => {
    const { result } = await startRecording();
    act(() => { result.current.cancel(); });
    await act(async () => { await vi.runAllTimersAsync(); });
    expect(track.stop).toHaveBeenCalled();
    expect(result.current.recording).toBe(false);
    expect(result.current.seconds).toBe(0);
    let file: File | null = null;
    await act(async () => { file = await result.current.stop(); });
    expect(file).toBeNull();
  });

  describe('while the browser asks for the microphone', () => {
    type Stream = { getTracks: () => Array<{ stop: ReturnType<typeof vi.fn> }> };
    /** Every question the browser put, answered by the test. */
    let asked: Array<{ allow: () => { stop: ReturnType<typeof vi.fn> }; deny: () => void }>;
    beforeEach(() => {
      asked = [];
      Object.defineProperty(navigator, 'mediaDevices', {
        configurable: true,
        value: {
          getUserMedia: () => new Promise<Stream>((resolve, reject) => {
            asked.push({
              allow: () => { const tr = { stop: vi.fn() }; resolve({ getTracks: () => [tr] }); return tr; },
              deny: () => reject(new Error('Permission denied')),
            });
          }),
        },
      });
    });

    it.each(['cancel', 'unmount'] as const)('a note given up (%s) does not start when the answer comes', async (how) => {
      const hook = renderHook(() => useVoiceRecorder(5));
      act(() => { void hook.result.current.start(); });
      if (how === 'cancel') act(() => { hook.result.current.cancel(); });
      else hook.unmount();
      let mic!: { stop: ReturnType<typeof vi.fn> };
      await act(async () => { mic = asked[0].allow(); });
      expect(mic.stop).toHaveBeenCalled();
      expect(FakeRecorder.instances).toHaveLength(0);
      expect(hook.result.current.recording).toBe(false);
    });

    it('a second press asks once and records once', async () => {
      const { result } = renderHook(() => useVoiceRecorder(5));
      act(() => { void result.current.start(); void result.current.start(); });
      expect(asked).toHaveLength(1);
      await act(async () => { asked[0].allow(); });
      expect(FakeRecorder.instances).toHaveLength(1);
      expect(result.current.recording).toBe(true);
    });

    it('a new note begun after one given up is not disturbed by the first answer', async () => {
      const { result } = renderHook(() => useVoiceRecorder(5));
      act(() => { void result.current.start(); });
      act(() => { result.current.cancel(); });
      act(() => { void result.current.start(); });
      await act(async () => { asked[0].deny(); });
      expect(result.current.error).toBeNull();
      let mic!: { stop: ReturnType<typeof vi.fn> };
      await act(async () => { mic = asked[1].allow(); });
      expect(result.current.recording).toBe(true);
      expect(mic.stop).not.toHaveBeenCalled();
    });

    it('a refusal is said, and the next press asks again', async () => {
      const { result } = renderHook(() => useVoiceRecorder(5));
      act(() => { void result.current.start(); });
      await act(async () => { asked[0].deny(); });
      expect(result.current.error).toBe('Permission denied');
      act(() => { void result.current.start(); });
      expect(asked).toHaveLength(2);
    });
  });

  it('unmounting while recording frees the mic', async () => {
    const { unmount } = await startRecording();
    unmount();
    expect(track.stop).toHaveBeenCalled();
    expect(FakeRecorder.instances[0].state).toBe('inactive');
  });
});

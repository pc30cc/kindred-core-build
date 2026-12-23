/**
 * The operator's camera in a video call (useLiveKitCall): "Switch camera"
 * opens the other camera, and a new video quality keeps the camera in use.
 *
 * Both restart the live track. LiveKit's setCameraEnabled(true, options)
 * reads its options only for a camera that is not published yet, and a track
 * put in with replaceTrack is no longer LiveKit's to close when the camera
 * is turned off. The visitor's side is src/test/widget/chatCallSwitchCamera.test.ts.
 *
 * LiveKit's own tracks run; only the network and the devices are fakes.
 *
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { installFakeCameras, overconstrained, publishLocally, type FakeCameras } from './fakeCameras';

vi.mock('livekit-client', async (original) => {
  const lk = await original<typeof import('livekit-client')>();
  class Room extends lk.Room {
    constructor(o?: object) {
      super(o);
      this.connect = async () => undefined;
      this.localParticipant.publishTrack = async function (this: typeof lk.LocalParticipant.prototype, track: never, opts: never) {
        return publishLocally.call(this, lk.LocalTrackPublication, track, opts);
      } as never;
    }
  }
  return { ...lk, Room };
});

let cams: FakeCameras;
beforeEach(() => {
  vi.spyOn(console, 'debug').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  cams = installFakeCameras(window);
});
const { useLiveKitCall } = await import('@/hooks/useLiveKitCall');

async function videoCall() {
  const { result } = renderHook(() => useLiveKitCall({ publishMic: true, publishCamera: true }));
  await act(async () => { await result.current.connect({ wsUrl: 'wss://lk.example.test', token: 't' }); });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  expect(result.current.canSwitchCamera).toBe(true);
  expect(cams.open()).toEqual(['user']);
  cams.asked.length = 0;
  return result;
}
const shown = (r: { current: ReturnType<typeof useLiveKitCall> }) => r.current.localVideoTrack?.mediaStreamTrack.getSettings().facingMode;

describe('operator: switch camera', () => {
  it('opens the back camera, then the front one again', async () => {
    const call = await videoCall();
    await act(async () => { expect(await call.current.switchCamera()).toBe('environment'); });
    expect(cams.open()).toEqual(['environment']);
    expect(shown(call)).toBe('environment');
    expect(call.current.cameraEnabled).toBe(true);
    await act(async () => { expect(await call.current.switchCamera()).toBe('user'); });
    expect(cams.open()).toEqual(['user']);
  });

  it('asks by device when the side alone gets the same camera', async () => {
    const call = await videoCall();
    cams.answer = (ask) => {
      if (ask.facingMode && typeof ask.facingMode === 'object') throw overconstrained();
      return ask.facingMode ? 'user' : null;
    };
    await act(async () => { expect(await call.current.switchCamera()).toBe('environment'); });
    expect(cams.open()).toEqual(['environment']);
  });

  it('a switch that cannot be made brings the camera back', async () => {
    const call = await videoCall();
    let asks = 0;
    cams.answer = () => { asks += 1; if (asks <= 3) throw overconstrained(); return null; };
    await act(async () => { expect(await call.current.switchCamera()).not.toBe('environment'); });
    expect(cams.open()).toEqual(['user']);
    expect(call.current.cameraEnabled).toBe(true);
    expect(call.current.switchingCamera).toBe(false);
  });
});

describe('operator: video quality', () => {
  it('keeps the camera in use and closes the capture it replaces', async () => {
    const call = await videoCall();
    await act(async () => { await call.current.switchCamera(); });
    cams.asked.length = 0;
    await act(async () => { await call.current.setVideoQuality('low'); });
    expect(cams.asked).toHaveLength(1);
    expect(cams.open()).toEqual(['environment']);
    expect(shown(call)).toBe('environment');
    // Turning the camera off closes it (the camera's light goes out).
    await act(async () => { await call.current.toggleCamera(); });
    expect(cams.open()).toEqual([]);
  });

  it('a quality the camera refuses leaves the picture as it was', async () => {
    const call = await videoCall();
    let asks = 0;
    cams.answer = () => { asks += 1; if (asks === 1) throw overconstrained(); return null; };
    await act(async () => { await call.current.setVideoQuality('hd'); });
    expect(cams.open()).toEqual(['user']);
    expect(call.current.cameraEnabled).toBe(true);
  });
});

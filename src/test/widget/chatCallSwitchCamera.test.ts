/**
 * "Switch camera" in a video call of the chat widget (public/widget/
 * runtime-call.js) really opens the other camera.
 *
 * LiveKit's setCameraEnabled(true, constraints) reads the constraints only
 * for a camera that is not published yet; for one that is, it unmutes the
 * same track, which reopens the same camera. So the engine restarts the live
 * track with the new ones, and reports the side the camera it got is on.
 *
 * The SHIPPED engine runs on the SHIPPED LiveKit build
 * (public/widget/vendor); only the network and the devices are fakes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { installFakeCameras, overconstrained, publishLocally, type Facing } from '../calls/fakeCameras';

const read = (f: string) => readFileSync(resolve(process.cwd(), 'public/widget', f), 'utf8');
const ENGINE = read('runtime-call.js');
const LIVEKIT = read('vendor/livekit-client.umd.min.js');
const doms: JSDOM[] = [];
afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

interface Engine {
  connect(o: object): Promise<unknown>;
  disconnect(): Promise<unknown>;
  switchCamera(): Promise<Facing | '' | null>;
  toggleCamera(): Promise<boolean>;
  getState(): { currentCameraFacing: string; cameraEnabled: boolean; canSwitchCamera: boolean; localVideo: MediaStreamTrack | null };
  on(e: string, fn: (p: { code?: string }) => void): void;
}
type Lk = typeof import('livekit-client');

async function videoCall() {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only', pretendToBeVisual: true });
  doms.push(dom);
  const win = dom.window as unknown as Window & Record<string, unknown> & { eval(src: string): void; LivekitClient: Lk; __gs_call: { engine: Engine } };
  const cams = installFakeCameras(win);
  Object.assign(win, { TextEncoder, TextDecoder, structuredClone, RTCPeerConnection: function RTCPeerConnection() {} });
  win.eval(LIVEKIT);
  const lk = win.LivekitClient;
  lk.LocalParticipant.prototype.publishTrack = async function (track, opts) {
    return publishLocally.call(this, lk.LocalTrackPublication, track as never, opts as never);
  };
  // Connected without a server: leaving it still runs LiveKit's own clean-up.
  class Room extends lk.Room { connect = async () => { this.state = lk.ConnectionState.Connected; }; }
  win.LivekitClient = new Proxy(lk, { get: (t, k) => (k === 'Room' ? Room : t[k as keyof Lk]) });
  win.eval(ENGINE);
  const { engine } = win.__gs_call;
  const errors: string[] = [];
  engine.on('error', (e) => errors.push(String(e.code)));
  await engine.connect({ wsUrl: 'wss://lk.example', token: 't', publishCamera: true });
  await flush();
  expect(engine.getState()).toMatchObject({ canSwitchCamera: true, cameraEnabled: true, currentCameraFacing: 'user' });
  expect(cams.open()).toEqual(['user']);
  cams.asked.length = 0;
  return { engine, cams, errors };
}
const flush = () => new Promise((r) => setTimeout(r, 20));
const shown = (e: Engine) => e.getState().localVideo?.getSettings().facingMode;

describe('chat widget: switch camera', () => {
  it('opens the back camera, then the front one again, one camera at a time', async () => {
    const { engine, cams, errors } = await videoCall();
    expect(await engine.switchCamera()).toBe('environment');
    expect(cams.open()).toEqual(['environment']);
    expect(shown(engine)).toBe('environment');
    expect(engine.getState()).toMatchObject({ currentCameraFacing: 'environment', cameraEnabled: true });
    expect(await engine.switchCamera()).toBe('user');
    expect(cams.open()).toEqual(['user']);
    expect(shown(engine)).toBe('user');
    expect(errors).toEqual([]);
  });

  it('the camera turned off and on again is the one switched to', async () => {
    const { engine, cams } = await videoCall();
    await engine.switchCamera();
    expect(await engine.toggleCamera()).toBe(false);
    expect(cams.open()).toEqual([]);
    expect(await engine.toggleCamera()).toBe(true);
    expect(cams.open()).toEqual(['environment']);
  });

  it('a browser that refuses the exact side, and answers the hint with the same camera, is asked by device', async () => {
    const { engine, cams, errors } = await videoCall();
    cams.answer = (ask) => {
      if (ask.facingMode && typeof ask.facingMode === 'object') throw overconstrained();
      return ask.facingMode ? 'user' : null;
    };
    expect(await engine.switchCamera()).toBe('environment');
    expect(cams.asked.at(-1)).toMatchObject({ deviceId: { exact: 'cam-back' } });
    expect(cams.open()).toEqual(['environment']);
    expect(errors).toEqual([]);
  });

  it('a switch that cannot be made brings the camera back and says so', async () => {
    const { engine, cams, errors } = await videoCall();
    let asks = 0;
    cams.answer = () => { asks += 1; if (asks <= 3) throw overconstrained(); return null; };
    expect(await engine.switchCamera()).toBe('user');
    await flush();
    expect(cams.open()).toEqual(['user']);
    expect(shown(engine)).toBe('user');
    expect(engine.getState()).toMatchObject({ currentCameraFacing: 'user', cameraEnabled: true });
    expect(errors).toEqual(['camera_switch_failed']);
  });

  it('with no camera left to bring back, the camera shows as off', async () => {
    const { engine, cams, errors } = await videoCall();
    cams.answer = () => { throw overconstrained(); };
    await engine.switchCamera();
    await flush();
    expect(cams.open()).toEqual([]);
    expect(engine.getState().cameraEnabled).toBe(false);
    expect(errors).toEqual(['camera_switch_failed']);
  });

  it('a camera turned off during the switch stays closed, and opens as the one switched to', async () => {
    const { engine, cams } = await videoCall();
    let answer: (f: Facing) => void = () => {};
    cams.answer = () => new Promise<Facing>((r) => { answer = r; });
    const switching = engine.switchCamera();
    await flush();
    await engine.toggleCamera();
    cams.answer = null;
    answer('environment');
    await switching;
    expect(cams.open()).toEqual([]);
    expect(engine.getState().cameraEnabled).toBe(false);
    await engine.toggleCamera();
    expect(cams.open()).toEqual(['environment']);
  });

  it('a hang-up during the switch leaves no camera open', async () => {
    const { engine, cams, errors } = await videoCall();
    let answer: (f: Facing) => void = () => {};
    let refuse: (e: unknown) => void = () => {};
    cams.answer = () => new Promise<Facing>((r, j) => { answer = r; refuse = j; });
    const first = engine.switchCamera();
    await flush();
    await engine.disconnect();
    answer('environment');
    await first;
    await flush();
    expect(cams.open()).toEqual([]);

    // The same when the request is refused after the hang-up: no other one follows it.
    cams.answer = null;
    await engine.connect({ wsUrl: 'wss://lk.example', token: 't', publishCamera: true });
    await flush();
    cams.answer = () => new Promise<Facing>((r, j) => { answer = r; refuse = j; });
    const second = engine.switchCamera();
    await flush();
    await engine.disconnect();
    cams.asked.length = 0;
    cams.answer = null;
    refuse(overconstrained());
    await second;
    await flush();
    expect(cams.asked).toEqual([]);
    expect(cams.open()).toEqual([]);
    expect(errors).toEqual([]);
  });
});

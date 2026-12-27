/**
 * The chat's call engine (public/widget/runtime-call.js) tells the camera and
 * the microphone by the source they were published as
 * (docs/visitor-widget/P7.md §7.1): with a shown screen in the call, whichever
 * of the two came first, the operator's face, the visitor's own picture, the
 * mute and camera marks, "switch camera" and the camera button stay the
 * camera's and the microphone's. What the screen itself needs is `media()`.
 *
 * The SHIPPED engine runs on the SHIPPED LiveKit build
 * (public/widget/vendor); only the network and the devices are fakes.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { installFakeCameras, publishLocally, type Facing } from '../../calls/fakeCameras';

const read = (f: string) => readFileSync(resolve(process.cwd(), 'public/widget', f), 'utf8');
const ENGINE = read('runtime-call.js');
const LIVEKIT = read('vendor/livekit-client.umd.min.js');
const doms: JSDOM[] = [];
afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

type Lk = typeof import('livekit-client');
type Source = 'camera' | 'microphone' | 'screen_share' | 'screen_share_audio';
interface Remote { audio: unknown; video: unknown; videoTrack: unknown; peer: string; muted: boolean; cameraOff: boolean }
interface Engine {
  connect(o: object): Promise<unknown>;
  disconnect(): Promise<unknown>;
  switchCamera(): Promise<Facing | '' | null>;
  toggleCamera(): Promise<boolean>;
  media(): { sdk: Lk; room: InstanceType<Lk['Room']> } | null;
  getState(): { cameraEnabled: boolean; micEnabled: boolean; localVideo: MediaStreamTrack | null; remote: Remote };
  on(e: string, fn: (p: unknown) => void): void;
}
const flush = () => new Promise((r) => setTimeout(r, 20));

async function call({ camera = false } = {}) {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only', pretendToBeVisual: true });
  doms.push(dom);
  const win = dom.window as unknown as Window & Record<string, unknown> & {
    eval(src: string): void; LivekitClient: Lk; __gs_call: { engine: Engine }; MediaStreamTrack: new (kind: string, facing: string, asked: object) => MediaStreamTrack;
  };
  const cams = installFakeCameras(win);
  Object.assign(win, { TextEncoder, TextDecoder, structuredClone, RTCPeerConnection: function RTCPeerConnection() {} });
  win.eval(LIVEKIT);
  const lk = win.LivekitClient;
  lk.LocalParticipant.prototype.publishTrack = async function (track, opts) {
    return publishLocally.call(this, lk.LocalTrackPublication, track as never, opts as never);
  };
  class Room extends lk.Room { connect = async () => { this.state = lk.ConnectionState.Connected; }; }
  win.LivekitClient = new Proxy(lk, { get: (t, k) => (k === 'Room' ? Room : t[k as keyof Lk]) });
  win.eval(ENGINE);
  const { engine } = win.__gs_call;
  expect(engine.media(), 'nothing to share a screen with before the call is joined').toBeNull();
  await engine.connect({ wsUrl: 'wss://lk.example', token: 't', publishCamera: camera });
  await flush();
  const { room } = engine.media()!;
  const cameraEvents: unknown[] = [];
  engine.on('cameraEnabled', (on) => cameraEvents.push(on));

  /** The visitor's own screen, published and taken back as runtime-share.js does it. */
  const lp = room.localParticipant;
  const screen = {
    mst: null as unknown as MediaStreamTrack,
    pub: null as unknown as InstanceType<Lk['LocalTrackPublication']>,
    show() {
      this.mst = new win.MediaStreamTrack('video', 'screen', {});
      const track = new lk.LocalVideoTrack(this.mst, undefined, true);
      track.source = lk.Track.Source.ScreenShare;
      this.pub = new (lk.LocalTrackPublication as unknown as new (...a: unknown[]) => InstanceType<Lk['LocalTrackPublication']>)(
        'video', { sid: 'TR_screen', name: '', type: 1, muted: false, source: 3, simulcast: false }, track, {});
      expect(this.pub.source, 'the source LiveKit itself gives it').toBe('screen_share');
      (lp as unknown as { addTrackPublication(p: unknown): void }).addTrackPublication(this.pub);
      room.emit(lk.RoomEvent.LocalTrackPublished, this.pub, lp);
    },
    end() {
      lp.trackPublications.delete('TR_screen');
      lp.videoTrackPublications.delete('TR_screen');
      room.emit(lk.RoomEvent.LocalTrackUnpublished, this.pub, lp);
    },
  };

  /** The operator, sending `sources` in the order they were published. */
  const pubs = new Map<string, { kind: string; source: Source; isMuted: boolean; track: { mediaStreamTrack: object } }>();
  const operator = {
    send(...sources: Source[]) {
      sources.forEach((source) => pubs.set(source, {
        kind: /microphone|audio/.test(source) ? 'audio' : 'video', source, isMuted: false, track: { mediaStreamTrack: { from: source, readyState: 'live' } },
      }));
      room.remoteParticipants.set('op', { identity: 'operator:x', trackPublications: pubs } as never);
      room.emit(lk.RoomEvent.TrackSubscribed, {} as never, {} as never, {} as never);
      return engine.getState().remote;
    },
    mute(source: Source, muted = true) {
      pubs.get(source)!.isMuted = muted;
      room.emit(lk.RoomEvent.TrackMuted, pubs.get(source) as never, {} as never);
      return engine.getState().remote;
    },
    end(...sources: Source[]) {
      sources.forEach((s) => pubs.delete(s));
      room.emit(lk.RoomEvent.TrackUnsubscribed, {} as never, {} as never, {} as never);
      return engine.getState().remote;
    },
  };
  return { win, lk, engine, room, cams, screen, operator, cameraEvents };
}
const from = (track: unknown) => (track as { from?: string } | null)?.from ?? null;

describe('the operator shows a screen in the chat\'s call', () => {
  it.each([
    ['the screen first', ['microphone', 'screen_share', 'camera']],
    ['the camera first', ['microphone', 'camera', 'screen_share']],
  ] as Array<[string, Source[]]>)('%s: the face stays the camera, and the screen is never it', async (_name, sources) => {
    const { operator } = await call();
    let remote = operator.send(...sources);
    expect(from(remote.video)).toBe('camera');
    expect(from((remote.videoTrack as { mediaStreamTrack: object }).mediaStreamTrack)).toBe('camera');
    expect(remote).toMatchObject({ peer: 'in', cameraOff: false, muted: false });

    // Their camera off: its mark, not the screen in the face's place.
    remote = operator.mute('camera');
    expect(remote).toMatchObject({ video: null, cameraOff: true });
    remote = operator.mute('camera', false);
    expect(from(remote.video)).toBe('camera');

    // The screen ends: the face is untouched.
    remote = operator.end('screen_share');
    expect(from(remote.video)).toBe('camera');
    expect(remote.cameraOff).toBe(false);
  });

  it('a screen without a camera is no face, and its sound no microphone', async () => {
    const { operator } = await call();
    let remote = operator.send('screen_share', 'screen_share_audio');
    expect(remote).toMatchObject({ video: null, videoTrack: null, audio: null, cameraOff: true });
    remote = operator.send('microphone');
    expect(from(remote.audio)).toBe('microphone');
    // Muted is what the microphone is, whatever plays on the screen.
    expect(operator.mute('microphone').muted).toBe(true);
    expect(operator.mute('microphone', false).muted).toBe(false);
  });
});

describe('the visitor shows a screen in the chat\'s call', () => {
  it('before the camera was ever on: the camera button is off, and turning it on shows the camera', async () => {
    const { engine, screen, cams, cameraEvents } = await call();
    screen.show();
    expect(engine.getState()).toMatchObject({ cameraEnabled: false, localVideo: null });
    expect(cameraEvents, 'a screen is no camera').toEqual([]);

    expect(await engine.toggleCamera()).toBe(true);
    expect(engine.getState().localVideo).not.toBe(screen.mst);
    expect(engine.getState().localVideo!.getSettings().facingMode).toBe('user');

    // The camera that is switched is the camera, though the screen is listed before it.
    expect(await engine.switchCamera()).toBe('environment');
    expect(cams.open().filter((f) => String(f) !== 'screen')).toEqual(['environment']);
    expect(screen.mst.readyState).toBe('live');
    expect(engine.getState().localVideo!.getSettings().facingMode).toBe('environment');

    screen.end();
    expect(engine.getState()).toMatchObject({ cameraEnabled: true });
    expect(engine.getState().localVideo!.getSettings().facingMode).toBe('environment');
  });

  it('after the camera: the picture, the switch and the button stay the camera\'s', async () => {
    const { engine, screen, cameraEvents } = await call({ camera: true });
    const face = engine.getState().localVideo;
    expect(face!.getSettings().facingMode).toBe('user');
    screen.show();
    expect(engine.getState()).toMatchObject({ cameraEnabled: true, localVideo: face });
    expect(await engine.switchCamera()).toBe('environment');
    expect(screen.mst.readyState).toBe('live');

    // Ending the share turns no camera off.
    cameraEvents.length = 0;
    screen.end();
    expect(cameraEvents).toEqual([]);
    expect(engine.getState().cameraEnabled).toBe(true);

    // And turning the camera off while a screen is shown leaves the screen.
    screen.show();
    expect(await engine.toggleCamera()).toBe(false);
    expect(screen.mst.readyState).toBe('live');
    expect(engine.getState().localVideo).not.toBe(screen.mst);
  });
});

describe('what a shown screen is shown with', () => {
  it('is this call\'s own room and the SDK already loaded, while the call is on', async () => {
    const { engine, win, room } = await call();
    expect(engine.media()).toMatchObject({ sdk: win.LivekitClient });
    expect(engine.media()!.room).toBe(room);
    await engine.disconnect();
    expect(engine.media()).toBeNull();
  });
});

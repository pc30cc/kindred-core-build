/**
 * One Join of the chat widget's call engine (public/widget/runtime-call.js) is
 * one attempt, from the SDK's download to the published microphone:
 *
 *  - an SDK file that failed to load is asked for again by the next Join;
 *  - a hang-up ends the attempt wherever it is: nothing it was still waiting
 *    for (the SDK, the browser's prompt, the handshake) opens a microphone or
 *    a room afterwards, and what is already open is closed;
 *  - an attempt that is over changes nothing of the next one;
 *  - what it says of the other side: there, gone, muted, camera off;
 *  - it goes on while the browser asks about leaving the page.
 *
 * The SHIPPED file runs, with a fake LiveKit behind the SDK's script tag.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';

const SRC = readFileSync(resolve(process.cwd(), 'public/widget/runtime-call.js'), 'utf8');
const SDK_URL = 'https://widget.test/widget/vendor/livekit.js';
const doms: JSDOM[] = [];
afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

type Obj = Record<string, unknown>;
type Fn = (...args: unknown[]) => void;
interface FakeTrack { kind: string; stopped: boolean; stop(): void; mediaStreamTrack: Obj }
interface FakeRoom {
  closed: boolean;
  tracks: FakeTrack[];
  mic: boolean[];
  published: string[];
  remoteParticipants: Map<string, { trackPublications: Map<string, Obj> }>;
  emit(event: string, ...args: unknown[]): void;
}
interface Engine {
  connect(o: Obj): Promise<unknown>;
  disconnect(): Promise<unknown>;
  toggleCamera(): Promise<boolean>;
  getState(): { state: string; micEnabled: boolean } & Obj;
  on(e: string, fn: Fn): void;
}
interface Win { LivekitClient?: unknown; setTimeout: unknown; clearTimeout: unknown; eval(src: string): void; document: Document; __gs_call_sdk_url: string; __gs_call: { engine: Engine; isActive(): boolean } }

/** A step a test finishes by hand: the browser's prompt, the handshake. */
function gate() {
  let open: () => void = () => {};
  let refuse: (e: unknown) => void = () => {};
  const promise = new Promise<void>((r, j) => { open = r; refuse = j; });
  return { promise, open, refuse };
}

interface Ctl { prompt?: Promise<void>[]; handshake?: Promise<void>[] }

function boot(ctl: Ctl = {}) {
  const dom = new JSDOM('<!doctype html><head></head><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only' });
  doms.push(dom);
  const win = dom.window as unknown as Win;
  const rooms: FakeRoom[] = [];

  class Room implements FakeRoom {
    closed = false;
    tracks: FakeTrack[] = [];
    mic: boolean[] = [];
    published: string[] = [];
    handlers: Record<string, Fn[]> = {};
    remoteParticipants: FakeRoom['remoteParticipants'] = new Map();
    localParticipant: Obj;
    constructor(options: Obj = {}) {
      rooms.push(this);
      // LiveKit's own default: out of the room as soon as the browser asks.
      if (options.disconnectOnPageLeave !== false) dom.window.addEventListener('beforeunload', () => this.disconnect());
      const lp = {
        trackPublications: new Map(), isMicrophoneEnabled: false, isCameraEnabled: false,
        createTracks: async (o: Obj) => {
          await (ctl.prompt?.shift() ?? Promise.resolve());
          const made = ['audio', 'video'].filter((k) => o[k]).map((kind): FakeTrack => ({
            kind, stopped: false, stop() { this.stopped = true; }, mediaStreamTrack: { readyState: 'live', getSettings: () => ({}) },
          }));
          this.tracks.push(...made);
          return made;
        },
        publishTrack: async (t: FakeTrack) => {
          if (this.closed) throw new Error('room closed');
          this.published.push(t.kind);
          if (t.kind === 'audio') lp.isMicrophoneEnabled = true; else lp.isCameraEnabled = true;
        },
        // As LiveKit's own: it opens the device through createTracks, then publishes.
        setMicrophoneEnabled: async (on: boolean) => {
          this.mic.push(on);
          if (on) for (const t of await lp.createTracks({ audio: true })) await lp.publishTrack(t);
          lp.isMicrophoneEnabled = on;
        },
        setCameraEnabled: async (on: boolean) => {
          if (on) for (const t of await lp.createTracks({ video: true })) await lp.publishTrack(t);
          lp.isCameraEnabled = on;
        },
      };
      this.localParticipant = lp;
    }
    on(e: string, fn: Fn) { (this.handlers[e] ||= []).push(fn); return this; }
    emit(e: string, ...args: unknown[]) { (this.handlers[e] || []).forEach((fn) => fn(...args)); }
    connect() { return ctl.handshake?.shift() ?? Promise.resolve(); }
    disconnect() { this.closed = true; }
  }
  const sdk = {
    Room, RoomEvent: new Proxy({}, { get: (_t, k) => String(k) }),
    Track: { Kind: { Audio: 'audio', Video: 'video' }, Source: { Microphone: 'microphone', Camera: 'camera' } },
  };

  win.__gs_call_sdk_url = SDK_URL;
  win.eval(SRC);
  const { engine } = win.__gs_call;
  const seen: string[] = [];
  engine.on('state', (s) => seen.push(String(s)));
  engine.on('error', (e) => seen.push('error:' + (e as { code: string }).code));
  const tags = () => Array.from(win.document.querySelectorAll<HTMLScriptElement>('script[data-gs-livekit-sdk]'));
  return {
    win, engine, rooms, seen, tags,
    isActive: () => win.__gs_call.isActive(),
    page: (event: string) => { dom.window.dispatchEvent(new (dom.window.Event)(event)); },
    /** The SDK's file arrives (with or without its global), or fails. */
    sdkIn: () => { win.LivekitClient = sdk; tags().forEach((s) => s.dispatchEvent(new (dom.window.Event)('load'))); },
    sdkEmpty: () => { tags().forEach((s) => s.dispatchEvent(new (dom.window.Event)('load'))); },
    sdkFails: () => { tags().forEach((s) => s.dispatchEvent(new (dom.window.Event)('error'))); },
  };
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const JOIN = { wsUrl: 'wss://lk.example', token: 't' };
const outcome = (p: Promise<unknown>) => p.then(() => 'resolved', (e: { code?: string }) => 'rejected:' + e.code);
const openDevices = (room: FakeRoom) => room.tracks.filter((t) => !t.stopped).map((t) => t.kind);

describe('the call SDK', () => {
  it.each(['sdkFails', 'sdkEmpty'] as const)('a load that failed (%s) is not kept: the next Join asks for the file again', async (failure) => {
    const h = boot();
    const first = outcome(h.engine.connect(JOIN));
    expect(h.tags()).toHaveLength(1);
    h[failure]();
    expect(await first).toBe('rejected:sdk_load_failed');
    expect(h.engine.getState().state).toBe('failed');

    const second = outcome(h.engine.connect(JOIN));
    expect(h.tags().map((s) => s.src), 'one new request, the failed tag gone').toEqual([SDK_URL]);
    h.sdkIn();
    expect(await second).toBe('resolved');
    expect(h.engine.getState().state).toBe('connected');
    expect(h.rooms).toHaveLength(1);
  });

  it('two Joins during one download share it', async () => {
    const h = boot();
    const first = outcome(h.engine.connect(JOIN));
    await h.engine.disconnect();
    const second = outcome(h.engine.connect(JOIN));
    expect(h.tags()).toHaveLength(1);
    h.sdkIn();
    expect(await Promise.all([first, second])).toEqual(['resolved', 'resolved']);
  });
});

describe('a hang-up ends the attempt', () => {
  it('while the SDK loads: no room, no microphone, and the next call connects', async () => {
    const h = boot();
    const first = outcome(h.engine.connect(JOIN));
    await h.engine.disconnect();
    h.sdkIn();
    expect(await first).toBe('resolved');
    await flush();
    expect(h.rooms).toHaveLength(0);
    expect(h.isActive()).toBe(false);
    expect(h.seen).toEqual(['connecting', 'disconnected']);

    expect(await outcome(h.engine.connect(JOIN))).toBe('resolved');
    expect(h.engine.getState().state).toBe('connected');
  });

  it('while the SDK loads, then Join again: only the second call opens, and it stays up', async () => {
    const h = boot();
    const first = outcome(h.engine.connect({ ...JOIN, publishCamera: true }));
    await h.engine.disconnect();
    const second = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    expect(await Promise.all([first, second])).toEqual(['resolved', 'resolved']);
    await flush();
    expect(h.rooms).toHaveLength(1);
    expect(h.rooms[0].closed).toBe(false);
    expect(h.rooms[0].tracks.map((t) => t.kind)).toEqual(['audio']);
    expect(h.seen).toEqual(['connecting', 'disconnected', 'connecting', 'connected']);
  });

  it('during the handshake: a room that connects anyway is left, and the next call is untouched', async () => {
    const slow = gate();
    const h = boot({ handshake: [slow.promise] });
    const first = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    await flush();
    await h.engine.disconnect();
    h.rooms[0].closed = false; // the handshake wins over the disconnect
    const second = outcome(h.engine.connect(JOIN));
    slow.open();
    expect(await Promise.all([first, second])).toEqual(['resolved', 'resolved']);
    expect(h.rooms.map((r) => r.closed)).toEqual([true, false]);
    expect(openDevices(h.rooms[0])).toEqual([]);
    expect(h.engine.getState().state).toBe('connected');
    expect(h.seen).not.toContain('error:livekit_connect_failed');
  });

  it('while the browser asks for the microphone: allowed afterwards, it is closed and not asked for again', async () => {
    const prompt = gate();
    const h = boot({ prompt: [prompt.promise] });
    const first = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    await flush();
    await h.engine.disconnect();
    prompt.open();
    expect(await first).toBe('resolved');
    await flush();
    expect(h.rooms[0].mic, 'no second request after the hang-up').toEqual([]);
    expect(h.rooms[0].published).toEqual([]);
    expect(openDevices(h.rooms[0])).toEqual([]);
    expect(h.seen).toEqual(['connecting', 'disconnected']);
  });

  it('the same at LiveKit\'s own request, after a refused early one', async () => {
    const prompt = gate();
    const h = boot({ prompt: [Promise.reject(new Error('no camera here')), prompt.promise] });
    const first = outcome(h.engine.connect({ ...JOIN, publishCamera: false }));
    h.sdkIn();
    await flush();
    expect(h.rooms[0].mic).toEqual([true]);
    await h.engine.disconnect();
    prompt.open();
    expect(await first).toBe('resolved');
    await flush();
    expect(openDevices(h.rooms[0])).toEqual([]);
    expect(h.seen, 'a hang-up is not a refused microphone').toEqual(['connecting', 'disconnected']);
  });

  it('the camera allowed after the other side ended the call is closed', async () => {
    const prompt = gate();
    const h = boot({ prompt: [Promise.resolve(), prompt.promise] });
    h.engine.connect(JOIN);
    h.sdkIn();
    await flush();
    const camera = h.engine.toggleCamera();
    await flush();
    h.rooms[0].emit('Disconnected');
    expect(h.engine.getState().state).toBe('disconnected');
    prompt.open();
    expect(await camera).toBe(false);
    expect(h.rooms[0].tracks.map((t) => [t.kind, t.stopped])).toContainEqual(['video', true]);
    expect(h.seen.filter((s) => s.startsWith('error'))).toEqual([]);
  });

  it('the other side ends the call while the browser still asks: it is over, never connected afterwards', async () => {
    const prompt = gate();
    const h = boot({ prompt: [prompt.promise] });
    const first = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    await flush();
    h.rooms[0].emit('Disconnected');
    expect(h.engine.getState().state).toBe('disconnected');
    prompt.open();
    expect(await first).toBe('resolved');
    await flush();
    expect(h.rooms[0].published).toEqual([]);
    expect(openDevices(h.rooms[0])).toEqual([]);
    expect(h.seen).toEqual(['connecting', 'disconnected']);
    expect(await outcome(h.engine.connect(JOIN))).toBe('resolved');
  });

  it('a room that is over says nothing about the next one', async () => {
    const h = boot();
    h.engine.connect(JOIN);
    h.sdkIn();
    await flush();
    await h.engine.disconnect();
    expect(await outcome(h.engine.connect(JOIN))).toBe('resolved');
    const before = [...h.seen];
    h.rooms[0].emit('LocalTrackUnpublished', { kind: 'audio' });
    h.rooms[0].emit('Reconnecting');
    expect(h.engine.getState()).toMatchObject({ state: 'connected', micEnabled: true });
    expect(h.seen).toEqual(before);
  });
});

describe('the page a call lives in', () => {
  it('the call goes on while the browser asks, and is left once the page goes', async () => {
    const h = boot();
    const joined = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    expect(await joined).toBe('resolved');
    h.page('beforeunload');
    expect(h.rooms[0].closed).toBe(false);
    expect(h.isActive()).toBe(true);
    h.page('pagehide');
    expect(h.rooms[0].closed).toBe(true);
    expect(h.seen[h.seen.length - 1]).toBe('disconnected');
  });
});

describe('the other side of the call', () => {
  const pub = (kind: string, isMuted = false) => ({ kind, isMuted, track: { mediaStreamTrack: { id: kind, readyState: 'live' } } });
  const connected = async () => {
    const h = boot();
    const said: Obj[] = [];
    h.engine.on('remote', (r) => said.push(r as Obj));
    const joined = outcome(h.engine.connect(JOIN));
    h.sdkIn();
    expect(await joined).toBe('resolved');
    const room = h.rooms[0];
    const last = () => {
      const { peer, muted, cameraOff, audio, video } = said[said.length - 1];
      return { peer, muted, cameraOff, sound: !!audio, picture: !!video };
    };
    return { h, room, last };
  };

  it('is not there yet, comes, mutes and goes', async () => {
    const { h, room, last } = await connected();
    expect(last()).toEqual({ peer: 'none', muted: false, cameraOff: false, sound: false, picture: false });

    const [mic, cam] = [pub('audio'), pub('video')];
    room.remoteParticipants.set('op', { trackPublications: new Map([['a', mic], ['v', cam]]) });
    room.emit('TrackSubscribed', cam.track, cam, {});
    expect(last()).toEqual({ peer: 'in', muted: false, cameraOff: false, sound: true, picture: true });
    mic.isMuted = true;
    room.emit('TrackMuted', mic, {});
    expect(last()).toMatchObject({ muted: true, picture: true });
    // A camera that is off leaves a black track behind: no picture.
    cam.isMuted = true;
    room.emit('TrackMuted', cam, {});
    expect(last()).toEqual({ peer: 'in', muted: true, cameraOff: true, sound: true, picture: false });
    mic.isMuted = cam.isMuted = false;
    room.emit('TrackUnmuted', cam, {});
    expect(last()).toEqual({ peer: 'in', muted: false, cameraOff: false, sound: true, picture: true });

    room.remoteParticipants.clear();
    room.emit('ParticipantDisconnected', {});
    expect(last()).toEqual({ peer: 'left', muted: false, cameraOff: false, sound: false, picture: false });

    // The next call starts with nobody.
    await h.engine.disconnect();
    expect(await outcome(h.engine.connect(JOIN))).toBe('resolved');
    expect(last()).toMatchObject({ peer: 'none' });
  });

  it('was muted before the visitor came', async () => {
    const { room, last } = await connected();
    room.remoteParticipants.set('op', { trackPublications: new Map([['a', pub('audio', true)]]) });
    room.emit('ParticipantConnected', {});
    expect(last()).toMatchObject({ peer: 'in', muted: true, cameraOff: true });
  });

  it('without a microphone in the 6 s it has to open, reads as muted until one comes', async () => {
    const { h, room, last } = await connected();
    // The engine's own timers, run by hand.
    let due: { fn: () => void; ms: number } | null = null;
    h.win.setTimeout = (fn: () => void, ms: number) => { due = { fn, ms }; return 1; };
    h.win.clearTimeout = () => { due = null; };
    const pubs = new Map<string, Obj>();
    room.remoteParticipants.set('op', { trackPublications: pubs });
    room.emit('ParticipantConnected', {});
    expect(last()).toMatchObject({ peer: 'in', muted: false });
    expect(due!.ms).toBe(6000);
    due!.fn();
    expect(last()).toMatchObject({ peer: 'in', muted: true });

    const mic = pub('audio');
    pubs.set('a', mic);
    room.emit('TrackSubscribed', mic.track, mic, {});
    expect(last()).toMatchObject({ muted: false, sound: true });
    expect(due).toBeNull();

    // Gone before the time is up: nobody is there to be muted.
    pubs.clear();
    room.emit('TrackUnsubscribed', mic.track, mic, {});
    expect(due).not.toBeNull();
    room.remoteParticipants.clear();
    room.emit('ParticipantDisconnected', {});
    expect(due).toBeNull();
    expect(last()).toMatchObject({ peer: 'left', muted: false });
  });
});

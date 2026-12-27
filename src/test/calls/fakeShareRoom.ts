/**
 * A LiveKit room without its server, for the operator's shared screen: the
 * events carry LiveKit's own names, a published screen that the browser ends
 * is taken off the room by the room itself (as LocalParticipant does), and the
 * test brings the others in, gives rights and takes them back. With it: a
 * window that can capture a screen, and the routes of a call.
 */
import { vi } from 'vitest';
import { SHARE_ATTRIBUTES } from '../../../shared/callScreenShare';

type Handler = (...args: unknown[]) => void;
export const SEES = { [SHARE_ATTRIBUTES.view]: '1' };
export const SEES_AND_SHOWS = { ...SEES, [SHARE_ATTRIBUTES.start]: '1' };
export const ME = 'operator:0000000000000000';
export const VISITOR = 'visitor:v1';

/** What getDisplayMedia hands out. `surface`: what the person chose in the picker. */
export class CapturedTrack extends EventTarget {
  kind = 'video';
  readyState = 'live';
  constructor(public surface: 'window' | 'browser' | 'monitor' = 'window') { super(); }
  getSettings() { return { displaySurface: this.surface }; }
  /** As in a browser: stopped from the page, it says nothing. */
  stop() { this.readyState = 'ended'; }
  /** The browser's own "Stop sharing", or the window that was closed. */
  endedByBrowser() { this.readyState = 'ended'; this.dispatchEvent(new Event('ended')); }
}

/** A track on the page, local or remote: which elements show it. */
export class ShownTrack {
  kind = 'video';
  source?: string;
  shownIn = new Set<Element>();
  mediaStreamTrack: CapturedTrack;
  constructor(public sid: string, surface?: CapturedTrack['surface']) { this.mediaStreamTrack = new CapturedTrack(surface); }
  attach(el?: Element) {
    const at = el ?? document.createElement(this.kind);
    this.shownIn.add(at);
    return at;
  }
  detach(el?: Element) { if (el) this.shownIn.delete(el); else this.shownIn.clear(); return []; }
  stop() { this.mediaStreamTrack.stop(); }
}

export interface FakePublication { kind: string; source: string; trackSid: string; isMuted: boolean; isSubscribed: boolean; track: unknown }
export interface FakeParticipant {
  identity: string; sid: string; attributes: Record<string, string>; trackPublications: Map<string, FakePublication>;
  audioTrackPublications: Map<string, FakePublication>; videoTrackPublications: Map<string, FakePublication>;
}
const person = (identity: string, sid: string, attributes: Record<string, string> = {}): FakeParticipant => ({
  identity, sid, attributes, trackPublications: new Map(), audioTrackPublications: new Map(), videoTrackPublications: new Map(),
});
const publish = (who: FakeParticipant, pub: FakePublication) => {
  who.trackPublications.set(pub.trackSid, pub);
  (pub.kind === 'audio' ? who.audioTrackPublications : who.videoTrackPublications).set(pub.trackSid, pub);
};
const unpublish = (who: FakeParticipant, sid: string) => {
  for (const list of [who.trackPublications, who.audioTrackPublications, who.videoTrackPublications]) list.delete(sid);
};

const RIGHTS = [1, 2];
/** LiveKit's number of a shared screen in a token's `canPublishSources`. */
const SCREEN = 3;

export class FakeShareRoom {
  /** The rooms this test made, in order. */
  static made: FakeShareRoom[] = [];
  static get last(): FakeShareRoom { return FakeShareRoom.made[FakeShareRoom.made.length - 1]; }

  state = 'connected';
  isRecording = false;
  handlers = new Map<string, Handler[]>();
  remoteParticipants = new Map<string, FakeParticipant>();
  /** Each picker, and what the person chooses in it: a track, an error, or nothing yet. */
  picker: () => Promise<ShownTrack[]> = async () => [new ShownTrack('TR_mine')];
  /** This side's own camera, once it is on. */
  camera = new ShownTrack('TR_my_camera');
  localParticipant = Object.assign(person(ME, 'PA_me', SEES_AND_SHOWS), {
    isCameraEnabled: false,
    isMicrophoneEnabled: false,
    getTrackPublication: (source: string) => [...this.localParticipant.trackPublications.values()].find((pub) => pub.source === source),
    permissions: { canPublish: true, canPublishSources: [...RIGHTS] } as { canPublish: boolean; canPublishSources: number[] } | undefined,
    createTracks: async () => [],
    createScreenTracks: vi.fn((_options: unknown) => this.picker()),
    setMicrophoneEnabled: vi.fn(async (on: boolean) => { this.localParticipant.isMicrophoneEnabled = on; }),
    setCameraEnabled: vi.fn(async (on: boolean) => {
      const { camera, localParticipant: me } = this;
      me.isCameraEnabled = on;
      const had = me.trackPublications.get(camera.sid);
      if (had) had.isMuted = !on;
      else if (on) await me.publishTrack(camera, { source: 'camera' });
    }),
    publishData: vi.fn(async (_bytes: Uint8Array, _options: unknown) => undefined),
    publishTrack: vi.fn(async (track: ShownTrack, options: { source: string }) => {
      const pub = { kind: track.kind, source: options.source, trackSid: track.sid, isMuted: false, isSubscribed: true, track };
      publish(this.localParticipant, pub);
      track.mediaStreamTrack.addEventListener('ended', () => { void this.localParticipant.unpublishTrack(track); });
      this.emit('localTrackPublished', pub, this.localParticipant);
      return pub;
    }),
    unpublishTrack: vi.fn(async (track: ShownTrack, _stop?: boolean) => {
      const pub = this.localParticipant.trackPublications.get(track.sid);
      if (!pub) return undefined;
      track.stop();
      unpublish(this.localParticipant, track.sid);
      this.emit('localTrackUnpublished', pub, this.localParticipant);
      return pub;
    }),
  });

  constructor(_options?: unknown) { FakeShareRoom.made.push(this); }

  on(event: string, fn: Handler) { this.handlers.set(event, [...(this.handlers.get(event) ?? []), fn]); return this; }
  off(event: string, fn: Handler) { this.handlers.set(event, (this.handlers.get(event) ?? []).filter((had) => had !== fn)); return this; }
  emit(event: string, ...args: unknown[]) { for (const fn of this.handlers.get(event) ?? []) fn(...args); }
  async connect() { /* joined */ }
  async disconnect() {
    if (this.state === 'disconnected') return;
    this.state = 'disconnected';
    this.emit('disconnected', 1);
  }
  async switchActiveDevice() { return true; }

  // ── What happens on the other side ─────────────────────────────────────
  join(identity: string, attributes: Record<string, string> = SEES_AND_SHOWS, sid = `PA_${identity}`) {
    const who = person(identity, sid, attributes);
    this.remoteParticipants.set(sid, who);
    this.emit('participantConnected', who);
    return who;
  }
  leave(who: FakeParticipant) {
    this.remoteParticipants.delete(who.sid);
    this.emit('participantDisconnected', who);
  }
  /** They send this; `kind` is audio only for a microphone. */
  shows(who: FakeParticipant, source: string, track = new ShownTrack(`TR_${source}`)) {
    track.kind = source === 'microphone' ? 'audio' : 'video';
    track.source = source;
    const pub = { kind: track.kind, source, trackSid: track.sid, isMuted: false, isSubscribed: true, track };
    publish(who, pub);
    this.emit('trackPublished', pub, who);
    this.emit('trackSubscribed', track, pub, who);
    return track;
  }
  hides(who: FakeParticipant, track: ShownTrack) {
    const pub = who.trackPublications.get(track.sid);
    unpublish(who, track.sid);
    this.emit('trackUnsubscribed', track, pub, who);
    this.emit('trackUnpublished', pub, who);
  }
  says(who: FakeParticipant, text: string, topic = 'screen_share') {
    this.emit('dataReceived', new TextEncoder().encode(text), who, 0, topic);
  }

  // ── What the server does ───────────────────────────────────────────────
  /** The right to show a screen reaches this connection, or leaves it. */
  allow(shows: boolean) {
    const before = this.localParticipant.permissions;
    this.localParticipant.permissions = { canPublish: true, canPublishSources: shows ? [...RIGHTS, SCREEN] : [...RIGHTS] };
    this.emit('participantPermissionsChanged', before, this.localParticipant);
  }
}

// ── The browser, and the call's routes ───────────────────────────────────

/** A browser that can capture a screen, or one that cannot. The returned function puts the old one back. */
export function captureScreens(there = true): () => void {
  const had = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      ...(there ? { getDisplayMedia: async () => null } : {}),
      enumerateDevices: async () => [], addEventListener() {}, removeEventListener() {},
    },
  });
  return () => {
    if (had) Object.defineProperty(navigator, 'mediaDevices', had);
    else Reflect.deleteProperty(navigator, 'mediaDevices');
  };
}

type Answer = { status?: number; body: unknown } | Error;
export interface Asked { method: string; path: string; body: unknown; keepalive: boolean }

/**
 * The server behind `fetch`: `routes` answers `METHOD /path` (its first match,
 * without the query), an Error is a network that failed, and everything the
 * page asked is in `asked`.
 */
export function serve(routes: Array<[string, RegExp, (asked: Asked) => Answer | Promise<Answer>]>) {
  const asked: Asked[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const { pathname } = new URL(url, 'https://panel.test');
    const call: Asked = {
      method: init.method ?? 'GET', path: pathname, keepalive: init.keepalive === true,
      body: typeof init.body === 'string' ? JSON.parse(init.body) : undefined,
    };
    asked.push(call);
    const route = routes.find(([method, path]) => method === call.method && path.test(call.path));
    const answer = route ? await route[2](call) : { status: 404, body: { error: 'not_found' } };
    if (answer instanceof Error) throw answer;
    return new Response(JSON.stringify(answer.body), { status: answer.status ?? 200, headers: { 'Content-Type': 'application/json' } });
  });
  return {
    asked,
    /** What was asked of a path: its bodies, in order. */
    of: (method: string, path: RegExp) => asked.filter((a) => a.method === method && path.test(a.path)),
  };
}

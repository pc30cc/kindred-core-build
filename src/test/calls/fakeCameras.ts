/**
 * A phone's front and back camera (and a microphone) for a jsdom window, so
 * LiveKit's own LocalVideoTrack can run in a test: which camera a request
 * opens follows its constraints, as in a browser.
 */
import { LocalTrackPublication, type LocalParticipant } from 'livekit-client';

export type Facing = 'user' | 'environment';
export interface VideoAsk { facingMode?: unknown; deviceId?: unknown }

export interface FakeCameras {
  /** The video part of every getUserMedia call, in order. */
  asked: VideoAsk[];
  /** Which way every camera that is open now points. */
  open(): Facing[];
  /** Answers instead of the defaults: throw to refuse, return a facing to open that camera. */
  answer: ((ask: VideoAsk) => Facing | Promise<Facing> | null) | null;
}

const DEVICE: Record<Facing, string> = { user: 'cam-front', environment: 'cam-back' };
const valueOf = (v: unknown): string | null =>
  typeof v === 'string' ? v : v && typeof v === 'object' ? String((v as { exact?: unknown; ideal?: unknown }).exact ?? (v as { ideal?: unknown }).ideal ?? '') : null;

export function installFakeCameras(win: Window): FakeCameras {
  const w = win as unknown as Record<string, unknown> & { EventTarget: typeof EventTarget; navigator: Navigator };
  const live: Array<{ kind: string; readyState: string; facing: Facing }> = [];
  const cams: FakeCameras = {
    asked: [],
    open: () => live.filter((t) => t.kind === 'video' && t.readyState === 'live').map((t) => t.facing),
    answer: null,
  };

  class MediaTrack extends w.EventTarget {
    readyState = 'live';
    enabled = true;
    muted = false;
    id = Math.random().toString(36).slice(2);
    constructor(public kind: string, public facing: Facing, private asked: MediaTrackConstraints) { super(); live.push(this); }
    stop() { this.readyState = 'ended'; }
    getConstraints() { return this.asked; }
    applyConstraints() { return Promise.resolve(); }
    getCapabilities() { return {}; }
    clone() { return this; }
    getSettings() { return this.kind === 'video' ? { facingMode: this.facing, deviceId: DEVICE[this.facing], width: 1280, height: 720 } : {}; }
  }
  class Stream {
    constructor(private tracks: MediaTrack[] = []) {}
    getTracks() { return this.tracks; }
    getVideoTracks() { return this.tracks.filter((t) => t.kind === 'video'); }
    getAudioTracks() { return this.tracks.filter((t) => t.kind === 'audio'); }
    addTrack(t: MediaTrack) { this.tracks.push(t); }
    removeTrack() {}
    addEventListener() {}
  }
  w.MediaStream = Stream;
  w.MediaStreamTrack = MediaTrack;
  Object.defineProperty(w.navigator, 'mediaDevices', {
    configurable: true,
    value: {
      async getUserMedia(c: { audio?: unknown; video?: VideoAsk | boolean }) {
        const made: MediaTrack[] = [];
        if (c.video) {
          const ask: VideoAsk = typeof c.video === 'object' ? c.video : {};
          cams.asked.push(ask);
          let facing = cams.answer ? await cams.answer(ask) : null;
          if (!facing) {
            const id = valueOf(ask.deviceId);
            facing = id === DEVICE.environment ? 'environment' : id === DEVICE.user ? 'user'
              : valueOf(ask.facingMode) === 'environment' ? 'environment' : 'user';
          }
          made.push(new MediaTrack('video', facing, ask as MediaTrackConstraints));
        }
        if (c.audio) made.push(new MediaTrack('audio', 'user', {}));
        return new Stream(made);
      },
      enumerateDevices: async () => [
        { kind: 'videoinput', deviceId: DEVICE.user, groupId: 'g1', label: 'Front Camera' },
        { kind: 'videoinput', deviceId: DEVICE.environment, groupId: 'g2', label: 'Back Camera' },
      ],
      addEventListener() {}, removeEventListener() {},
    },
  });
  return cams;
}

/** A camera that cannot serve what was asked, as a browser says it. */
export const overconstrained = () => Object.assign(new Error('Overconstrained'), { name: 'OverconstrainedError' });

/**
 * LiveKit's own publishTrack, without its server: the track gets its
 * publication, and everything after (mute, restart) is LiveKit's code.
 * `Publication` is the class of the build under test.
 */
export function publishLocally(this: LocalParticipant, Publication: typeof LocalTrackPublication, track: { kind: string; source: string }, opts?: { source?: string }) {
  const source = opts?.source || track.source;
  track.source = source;
  const info = { sid: `TR_${track.kind}`, name: '', type: track.kind === 'video' ? 1 : 0, muted: false, source: source === 'camera' ? 1 : 2, simulcast: false };
  const pub = new (Publication as unknown as new (...a: unknown[]) => LocalTrackPublication)(track.kind, info, track, {});
  (pub as unknown as { source: string }).source = source;
  (this as unknown as { addTrackPublication(p: unknown): void }).addTrackPublication(pub);
  return pub;
}

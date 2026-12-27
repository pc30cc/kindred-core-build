/**
 * The page of e2e/screenShareRoom.spec.ts's operator: the panel's own call
 * console (OperatorMediaConsole), its words, styles and share session, in a
 * real browser. Real: everything of the panel's, LiveKit's own names among it.
 * Made up: the room (`Room` below), which the spec moves through
 * `window.__room`, and the pictures, which are drawn on a canvas.
 *
 * `?locale=fa|en`, `?type=audio|video`.
 */
import { createRoot } from 'react-dom/client';
import * as livekit from 'livekit-client';
import { OperatorMediaConsole } from '@/components/call-center/OperatorMediaConsole';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import '@/index.css';

type Handler = (...args: unknown[]) => void;
interface Track { sid: string; kind: 'audio' | 'video'; source: string; mediaStreamTrack: MediaStreamTrack; attach(el?: HTMLMediaElement): HTMLMediaElement; detach(el?: HTMLMediaElement): HTMLMediaElement[]; stop(): void }
interface Publication { kind: string; source: string; trackSid: string; isMuted: boolean; isSubscribed: boolean; track: Track }
interface Person { identity: string; sid: string; attributes: Record<string, string>; trackPublications: Map<string, Publication>; audioTrackPublications: Map<string, Publication>; videoTrackPublications: Map<string, Publication> }

let made = 0;
/** A moving picture; a screen has another colour in each corner. */
function draw(screen: boolean): MediaStream {
  const canvas = Object.assign(document.createElement('canvas'), screen ? { width: 1600, height: 900 } : { width: 320, height: 240 });
  const cx = canvas.getContext('2d')!;
  let frame = 0;
  const paint = () => {
    cx.fillStyle = screen ? '#F4F6F8' : '#3D7F8F';
    cx.fillRect(0, 0, canvas.width, canvas.height);
    if (screen) {
      cx.fillStyle = '#D3DAE1';
      for (let row = 0; row < 9; row++) cx.fillRect(260, 150 + row * 72, 1080 - ((row * 210) % 420), 26);
      ([['#FF0000', 0, 0], ['#00C000', 1440, 0], ['#0000FF', 0, 740], ['#FFC800', 1440, 740]] as const).forEach(([c, x, y]) => { cx.fillStyle = c; cx.fillRect(x, y, 160, 160); });
    }
    cx.fillStyle = '#3F4551';
    cx.fillRect((frame++ * 7) % canvas.width, canvas.height - 40, 24, 24);
  };
  paint();
  setInterval(paint, 66);
  return canvas.captureStream(15);
}
function trackOf(source: string, stream: MediaStream): Track {
  const kind = source === 'microphone' ? 'audio' : 'video';
  return {
    sid: `TR_${source}_${++made}`, kind, source, mediaStreamTrack: stream.getTracks()[0],
    attach(into) {
      const el = into ?? document.createElement(kind);
      if (kind === 'video') el.muted = true;
      el.srcObject = stream;
      void el.play().catch(() => undefined);
      return el;
    },
    detach(from) { if (from) from.srcObject = null; return from ? [from] : []; },
    stop() { stream.getTracks().forEach((t) => t.stop()); },
  };
}
const person = (identity: string, sid: string, attributes: Record<string, string>): Person => ({
  identity, sid, attributes, trackPublications: new Map(), audioTrackPublications: new Map(), videoTrackPublications: new Map(),
});
function put(who: Person, track: Track): Publication {
  const pub = { kind: track.kind, source: track.source, trackSid: track.sid, isMuted: false, isSubscribed: true, track };
  who.trackPublications.set(track.sid, pub);
  (track.kind === 'audio' ? who.audioTrackPublications : who.videoTrackPublications).set(track.sid, pub);
  return pub;
}
function take(who: Person, sid: string): Publication | undefined {
  const pub = who.trackPublications.get(sid);
  for (const list of [who.trackPublications, who.audioTrackPublications, who.videoTrackPublications]) list.delete(sid);
  return pub;
}
const screensOf = (who: Person) => [...who.trackPublications.values()].filter((p) => p.source === 'screen_share').map((p) => p.track);

const captured: MediaStreamTrack[] = [];
const asked: boolean[] = [];
/** What the browser's own question is answered with; the spec writes it. */
let picks: 'window' | 'refused' = 'window';
navigator.mediaDevices.getDisplayMedia = async () => {
  asked.push(navigator.userActivation.isActive);
  if (picks === 'refused') throw new DOMException('Permission denied', 'NotAllowedError');
  const stream = draw(true);
  const [track] = stream.getVideoTracks();
  const settings = track.getSettings.bind(track);
  track.getSettings = () => ({ ...settings(), displaySurface: 'window' });
  captured.push(track);
  return stream;
};

let room: Room;
const opened = (made: Room) => { room = made; };
class Room {
  isRecording = false;
  private readonly heard = new Map<string, Handler[]>();
  readonly remoteParticipants = new Map<string, Person>();
  readonly said: string[] = [];
  readonly localParticipant = Object.assign(person('operator:0000000000000000', 'PA_operator', { share_view: '1', share_start: '1' }), {
    isMicrophoneEnabled: true, isCameraEnabled: false,
    permissions: { canPublish: true, canPublishSources: [1, 2] },
    getTrackPublication: (source: string) => [...this.localParticipant.trackPublications.values()].find((p) => p.source === source),
    createTracks: async () => [],
    setMicrophoneEnabled: async (on: boolean) => { this.localParticipant.isMicrophoneEnabled = on; },
    setCameraEnabled: async (on: boolean) => { this.localParticipant.isCameraEnabled = on; },
    createScreenTracks: async (options: DisplayMediaStreamOptions) => {
      const track = trackOf('screen_share', await navigator.mediaDevices.getDisplayMedia(options));
      track.mediaStreamTrack.addEventListener('ended', () => { void this.localParticipant.unpublishTrack(track); });
      return [track];
    },
    publishTrack: async (track: Track) => put(this.localParticipant, track),
    unpublishTrack: async (track: Track) => {
      const pub = take(this.localParticipant, track.sid);
      if (pub) { track.stop(); this.emit('localTrackUnpublished', pub, this.localParticipant); }
      return pub;
    },
    publishData: async (bytes: Uint8Array) => { this.said.push(new TextDecoder().decode(bytes)); },
  });
  constructor() { opened(this); }
  on(event: string, fn: Handler) { this.heard.set(event, [...(this.heard.get(event) ?? []), fn]); return this; }
  off(event: string, fn: Handler) { this.heard.set(event, (this.heard.get(event) ?? []).filter((had) => had !== fn)); return this; }
  emit(event: string, ...args: unknown[]) { for (const fn of this.heard.get(event) ?? []) fn(...args); }
  async connect() { /* joined */ }
  async disconnect() { this.emit('disconnected', 1); }
  async switchActiveDevice() { return true; }
}
Object.assign(window, { LivekitClient: { ...livekit, Room } });

const visitor = () => room.remoteParticipants.get('PA_visitor')!;
/** What the spec does to the room, and reads of it. */
const controls = {
  /** The visitor comes in; `old`: an app or a page from before screens. */
  join(old = false) {
    const who = person('visitor:v1', 'PA_visitor', old ? {} : { share_view: '1', share_start: '1' });
    room.remoteParticipants.set(who.sid, who);
    room.emit('participantConnected', who);
  },
  /** The visitor's screen is in the room, or gone from it. */
  theirs(on: boolean) {
    const who = visitor();
    if (on) {
      const pub = put(who, trackOf('screen_share', draw(true)));
      room.emit('trackPublished', pub, who);
      room.emit('trackSubscribed', pub.track, pub, who);
      return;
    }
    for (const track of screensOf(who)) {
      const pub = take(who, track.sid);
      room.emit('trackUnsubscribed', track, pub, who);
      room.emit('trackUnpublished', pub, who);
    }
  },
  /** The right to show a screen; one that is shown goes with it. */
  right(given: boolean) {
    const me = room.localParticipant, before = me.permissions;
    me.permissions = { canPublish: true, canPublishSources: given ? [1, 2, 3] : [1, 2] };
    room.emit('participantPermissionsChanged', before, me);
    if (!given) for (const track of screensOf(me)) void me.unpublishTrack(track);
  },
  hears(text: string) { room.emit('dataReceived', new TextEncoder().encode(text), visitor(), 0, 'screen_share'); },
  emit(event: string) { room.emit(event); },
  picks(what: typeof picks) { picks = what; },
  /** The browser's own "Stop sharing". */
  stopNatively() { for (const t of captured) if (t.readyState === 'live') { t.stop(); t.dispatchEvent(new Event('ended')); } },
  state: () => ({ shown: screensOf(room.localParticipant).length, captured: captured.filter((t) => t.readyState === 'live').length, asked: [...asked], said: [...room.said] }),
  there: () => room !== undefined,
};
export type OperatorRoom = typeof controls;
Object.assign(window, { __room: controls });

const query = new URLSearchParams(location.search);
const locale = query.get('locale') === 'fa' ? 'fa' : 'en';
document.documentElement.lang = locale;
document.documentElement.dir = locale === 'fa' ? 'rtl' : 'ltr';
createRoot(document.getElementById('root')!).render(
  <I18nProvider initialLocale={locale} initialTranslations={(locale === 'fa' ? fa : en) as typeof en}>
    <main className="mx-auto min-h-screen max-w-4xl bg-background p-3 text-foreground">
      <OperatorMediaConsole
        callId="call-1" callType={query.get('type') ?? 'audio'} token="tok" visitorName="Sam" connectedAt={Date.now()}
        connect={{ supported: true, provider: 'livekit', server_url: 'wss://media.test', room_id: 'room-1', screen_share: { holder: null, mine: false, blocked: null } }}
        onEnd={async () => undefined}
      />
    </main>
  </I18nProvider>,
);

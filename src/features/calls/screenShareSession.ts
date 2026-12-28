/**
 * A screen shown in a call, on the operator's side: one of these for each room
 * that may share (docs/visitor-widget/P7.md §7.3 and §9; the widgets' own is
 * public/widget/runtime-share.js). useScreenShare holds it for both consoles.
 *
 * It shows this side's own screen after a click and the browser's own picker,
 * follows the one the other side shows, asks the visitor for theirs (which
 * starts nothing by itself), and ends what has to end: a share is never
 * taken up again on its own. The camera is never its business.
 *
 * Who may show is the server's to say. Between two of its answers the room
 * itself tells who is there and what their programs can draw. Without React,
 * and of LiveKit only its types: the call center's console brings its own.
 */
import type { LocalTrack, LocalVideoTrack, Participant, RemoteParticipant, RemoteTrack, Room } from 'livekit-client';
import {
  canStartShare,
  canViewShare,
  readShareMessage,
  SCREEN_SHARE_BLOCKS,
  SCREEN_SHARE_LIMITS,
  SHARE_TOPIC,
  shareMessage,
  type ScreenShareBlock,
  type ScreenShareView,
  type ShareClientStop,
  type ShareSide,
} from '../../../shared/callScreenShare';
import { screenCaptureOptions, screenPublishOptions } from '@/lib/livekit-tuning';
import { canCaptureScreen } from '@/lib/screenShare';
import { isTeamIdentity } from './remoteTileFace';
import { publicationOf, trackRole, type SourcedTrack } from './trackSources';

/** Why this side cannot show a screen now, or cannot ask for the visitor's. Each has words of its own. */
export type ShareReason = ScreenShareBlock | 'browser' | 'visitor_browser' | 'asked_already';
/** What became of this side's own screen, said for a while. */
export type ShareNote = 'notStarted' | 'ended' | 'interrupted' | 'failed';
/** What the server answered instead of doing it, said for a while. */
export type ShareRefusal = ScreenShareBlock | 'not_in_call' | 'provider_error';

/** The call's own share routes (`callsApi`). Each rejects with the route's `status` and `code`. */
export interface ScreenShareApi {
  read(): Promise<ScreenShareView>;
  claim(sid: string): Promise<ScreenShareView>;
  stop(sid: string, reason: ShareClientStop): Promise<ScreenShareView>;
}

export interface ScreenShareState {
  /** Whether this call may share at all. */
  on: boolean;
  mine: 'off' | 'starting' | 'live';
  /** This side's own window or tab as it is shown; never a whole screen, which would show itself. */
  preview: LocalVideoTrack | null;
  theirs: RemoteTrack | null;
  /** Whose that is: the visitor's, or a colleague's who is in the call too. */
  theirsOf: ShareSide | null;
  /** Whose screen the call shows, as far as anyone here knows. */
  holder: ShareSide | null;
  canStart: boolean;
  why: ShareReason | null;
  asking: 'no' | 'waiting' | 'declined' | 'unanswered';
  whyNotAsk: ShareReason | null;
  note: ShareNote | null;
  refused: ShareRefusal | null;
  /** The visitor's share is being ended from here. */
  ending: boolean;
}

export const SCREEN_SHARE_OFF: ScreenShareState = {
  on: false, mine: 'off', preview: null, theirs: null, theirsOf: null, holder: null, canStart: false, why: null,
  asking: 'no', whyNotAsk: null, note: null, refused: null, ending: false,
};

export interface ScreenShareSession {
  state(): ScreenShareState;
  subscribe(changed: () => void): () => void;
  /** Inside the click: a browser opens its picker nowhere else. */
  start(): void;
  stop(): void;
  /** Ends the visitor's. */
  end(): void;
  ask(): void;
  /** What the console knows of the call's recording before the room says it. */
  setRecording(on: boolean): void;
  destroy(): void;
}

/** After something changed in the room: long enough for the server to have heard of it too. */
const ASK_AFTER_MS = 500;
/** How long a note, a refusal or the visitor's "not now" is said. */
export const SAID_MS = 10_000;
/** How long the picture of a share ended from here may still take to go. */
const ENDING_MS = 5_000;
/** `screen_share` in a token's `canPublishSources` (LiveKit's TrackSource). */
const SCREEN_SOURCE = 3;

/** LiveKit's RoomEvent names: its enum would bring the library along. */
type Listener = (...args: never[]) => void;
type Emitter = { on(event: string, fn: Listener): unknown; off(event: string, fn: Listener): unknown };

/** One try to show this side's screen, from the click to its end. */
interface Own {
  track: LocalVideoTrack | null;
  /** The connection it was claimed on. */
  sid: string;
  claim: 'none' | 'asked' | 'given';
  /** Handed to the room: it has to be taken off it again. */
  published: boolean;
  live: boolean;
  /** Hears the browser's own stop, and the window that was closed. */
  ended: (() => void) | null;
  /** Why it ended, for a claim whose answer comes after that. */
  over: ShareClientStop | null;
}

const failure = (e: unknown): { status?: number; code?: string | null; name?: string } =>
  (e && typeof e === 'object' ? e as { status?: number; code?: string | null; name?: string } : {});
/** The server answered, and it was a no. */
const answered = (e: unknown): boolean => typeof failure(e).status === 'number';
/** This call shares nothing any more, whatever happens in it. */
const turnedOff = (e: unknown): boolean => [401, 403, 404].includes(failure(e).status ?? 0);
const isBlock = (code: unknown): code is ScreenShareBlock => (SCREEN_SHARE_BLOCKS as readonly unknown[]).includes(code);

export function createScreenShareSession(input: { room: Room; view: ScreenShareView; api: ScreenShareApi; recording?: boolean }): ScreenShareSession {
  const { room, api } = input;
  const me = room.localParticipant;
  let view = input.view;
  let recording = input.recording === true;
  /** `off`: the server said that this call shares no more. `over`: the room or this session has ended. */
  let off = false;
  let over = false;

  let own: Own | null = null;
  let theirs: RemoteTrack | null = null;
  let theirsOf: ShareSide | null = null;
  let ending = false;
  let asking: ScreenShareState['asking'] = 'no';
  let askedAt = -Infinity;
  let note: ShareNote | null = null;
  let refused: ShareRefusal | null = null;
  /** An end the server could not be told: sent once more when the connection is back. */
  let untold: { sid: string; reason: ShareClientStop } | null = null;

  // ── Timers, each by its name ──────────────────────────────
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const cancel = (name: string) => { clearTimeout(timers.get(name)); timers.delete(name); };
  const later = (name: string, ms: number, run: () => void) => {
    cancel(name);
    timers.set(name, setTimeout(() => { timers.delete(name); run(); }, ms));
  };

  // ── What is known ─────────────────────────────────────────
  const others = (): RemoteParticipant[] => [...room.remoteParticipants.values()];
  const visitorHere = () => others().find((p) => !isTeamIdentity(p.identity));
  const recorded = () => recording || room.isRecording || view.blocked === 'call_recording';
  const everyoneSees = () => others().every((p) => canViewShare(p.attributes));

  function whyNot(): ShareReason | null {
    if (!canCaptureScreen()) return 'browser';
    if (view.blocked === 'call_not_active') return 'call_not_active';
    if (recorded()) return 'call_recording';
    // `mine` with nothing shown from here is what an earlier connection left: a new claim replaces it.
    if (theirs || (view.holder && !view.mine)) return 'screen_share_busy';
    if (!others().length) return 'nobody_there';
    return everyoneSees() ? null : 'viewer_cannot_show';
  }

  function whyNotAsk(): ShareReason | null {
    if (view.blocked === 'call_not_active') return 'call_not_active';
    if (recorded()) return 'call_recording';
    if (own || theirs || (view.holder && !view.mine)) return 'screen_share_busy';
    const visitor = visitorHere();
    if (!visitor) return 'nobody_there';
    // A page from before this says neither: it is old, whatever its browser could do.
    if (!everyoneSees()) return 'viewer_cannot_show';
    if (!canStartShare(visitor.attributes)) return 'visitor_browser';
    return Date.now() - askedAt < SCREEN_SHARE_LIMITS.askEveryMs ? 'asked_already' : null;
  }

  function preview(): LocalVideoTrack | null {
    if (!own?.live || !own.track) return null;
    const surface = own.track.mediaStreamTrack.getSettings?.().displaySurface;
    return surface === 'window' || surface === 'browser' ? own.track : null;
  }

  // ── What is said ──────────────────────────────────────────
  let state: ScreenShareState = SCREEN_SHARE_OFF;
  const heard = new Set<() => void>();

  function tell(): void {
    if (over) return;
    const why = off || own ? null : whyNot();
    const next: ScreenShareState = off ? { ...SCREEN_SHARE_OFF, note, refused } : {
      on: true,
      mine: own ? (own.live ? 'live' : 'starting') : 'off',
      preview: preview(),
      theirs, theirsOf,
      holder: own ? 'operator' : theirs ? theirsOf : view.mine ? null : view.holder,
      canStart: !own && why === null,
      why, asking, whyNotAsk: whyNotAsk(), note, refused, ending,
    };
    watch();
    const keys = Object.keys(next) as Array<keyof ScreenShareState>;
    if (keys.every((key) => next[key] === state[key])) return;
    state = next;
    heard.forEach((changed) => changed());
  }

  function say(what: { note?: ShareNote | null; refused?: ShareRefusal | null }): void {
    note = what.note ?? null;
    refused = what.refused ?? null;
    if (note || refused) later('said', SAID_MS, () => { note = null; refused = null; tell(); });
    else cancel('said');
    tell();
  }

  // ── The server ────────────────────────────────────────────
  function turnOff(): void {
    if (off) return;
    off = true;
    const was = own;
    own = null;
    if (was) letGo(was);
    asking = 'no';
    for (const name of ['ask', 'check', 'wait', 'again', 'unanswered']) cancel(name);
    if (was) say({ note: was.live ? 'ended' : 'notStarted' });
    else tell();
  }

  let asked = false;
  let askAgain = false;
  function ask(): void {
    if (off || over) return;
    if (asked) { askAgain = true; return; }
    asked = true;
    const during = own;
    const shown = own?.live === true;
    api.read().then((answer) => {
      // A start or an end since then knows more than this answer.
      if (off || over || own !== during || (during && !shown)) return;
      view = answer;
      if (during && !(answer.holder && answer.mine)) {
        own = null;
        letGo(during);
        say({ note: whyNot() ? null : 'ended' });
      }
      tell();
    }, (e) => { if (!over && turnedOff(e)) turnOff(); }).finally(() => {
      asked = false;
      if (askAgain) { askAgain = false; ask(); }
    });
  }
  const askSoon = () => { if (!off && !over && !timers.has('ask')) later('ask', ASK_AFTER_MS, ask); };
  /** Pressed although it cannot be done now, which is said beside the button already: it may be over. */
  const askAfter = (why: ShareReason) => { if (isBlock(why)) ask(); };

  /**
   * Asked again every half minute: while this side shows, whether it still
   * may; and while the server names something nobody sees here (a recording
   * about to start or being saved, a share without a picture), whether that is
   * over.
   */
  function watch(): void {
    const unseen = !own && (
      (view.holder !== null && !view.mine && !theirs)
      || (view.blocked === 'call_recording' && !recording && !room.isRecording)
      || view.blocked === 'call_not_active');
    if (off || over || !(own?.live || unseen)) cancel('check');
    else if (!timers.has('check')) later('check', SCREEN_SHARE_LIMITS.checkEveryMs, () => { ask(); tell(); });
  }

  function tellStop(sid: string, reason: ShareClientStop): void {
    api.stop(sid, reason).then((answer) => { if (!own && !over) { view = answer; tell(); } }, (e) => {
      if (over) return;
      if (!answered(e)) untold = { sid, reason };
      else if (turnedOff(e)) turnOff();
    });
  }

  // ── This side's own screen ────────────────────────────────
  const mayPublish = (): boolean => {
    const rights = me.permissions;
    if (!rights || rights.canPublish === false) return false;
    const sources: readonly number[] = rights.canPublishSources ?? [];
    return sources.length === 0 || sources.includes(SCREEN_SOURCE);
  };

  let rightCame: (() => void) | null = null;
  /** Until the right to show has reached this connection, which is a moment after the claim's answer. */
  const right = (share: Own): Promise<boolean> => new Promise((resolve) => {
    if (mayPublish()) { resolve(true); return; }
    const done = (yes: boolean) => { rightCame = null; cancel('wait'); resolve(yes); };
    rightCame = () => { if (own !== share) done(false); else if (mayPublish()) done(true); };
    later('wait', SCREEN_SHARE_LIMITS.permissionWaitMs, () => done(false));
  });

  /** Nothing is captured any more, and nothing of it is left for the room to send again. Nothing is waited for. */
  function letGo(share: Own): void {
    const { track, ended } = share;
    if (!track) return;
    if (ended) track.mediaStreamTrack.removeEventListener('ended', ended, true);
    try { track.stop(); } catch { /* stopped already */ }
    if (share.published) void me.unpublishTrack(track, true).catch(() => { /* the room is gone */ });
    rightCame?.();
  }

  function endOwn(reason: ShareClientStop, saying: ShareNote | null): void {
    const share = own;
    if (!share) return;
    own = null;
    share.over = reason;
    letGo(share);
    // A claim still on its way is given back when its answer comes (begin).
    if (share.claim === 'given') tellStop(share.sid, reason);
    say({ note: saying });
  }

  /** The right is gone, or the server took the picture off the room: why is its to say. */
  function takenBack(): void {
    const share = own;
    if (!share) return;
    own = null;
    share.over = 'source_ended';
    letGo(share);
    tell();
    api.read().then((answer) => {
      if (over || own) return;
      view = answer;
      // Still this side's: it was the browser's own stop after all, told in another order.
      if (answer.mine) tellStop(share.sid, 'source_ended');
      say({ note: whyNot() ? null : 'ended' });
    }, (e) => {
      if (over) return;
      if (turnedOff(e)) turnOff();
      if (!own) say({ note: 'ended' });
    });
  }

  async function begin(share: Own, opened: Promise<LocalTrack[]>): Promise<void> {
    let track: LocalVideoTrack | null = null;
    try {
      for (const made of await opened) {
        if (!track && made.kind === 'video') track = made as LocalVideoTrack;
        else made.stop();
      }
      if (!track) throw new Error('no_picture');
    } catch (e) {
      if (own !== share) return;
      own = null;
      // Closed, refused, or forbidden on this computer: the browser does not say which.
      say({ note: failure(e).name === 'NotAllowedError' ? 'notStarted' : 'failed' });
      return;
    }
    // Stopped, or the call over, while the picker was open.
    if (own !== share) { track.stop(); return; }
    share.track = track;
    // Heard before the library takes the track off the room by itself.
    share.ended = () => { if (own === share) endOwn('source_ended', 'ended'); };
    track.mediaStreamTrack.addEventListener('ended', share.ended, true);

    share.sid = me.sid;
    share.claim = 'asked';
    try {
      const answer = await api.claim(share.sid);
      share.claim = 'given';
      if (own !== share) { tellStop(share.sid, share.over ?? 'stopped'); return; }
      view = answer;
    } catch (e) {
      share.claim = 'none';
      // Nobody answered: it may have been given all the same.
      if (!answered(e)) tellStop(share.sid, share.over ?? 'failed');
      if (own !== share) return;
      own = null;
      letGo(share);
      const { code } = failure(e);
      if (turnedOff(e)) { turnOff(); say({ note: 'notStarted' }); return; }
      say(isBlock(code) || code === 'not_in_call' || code === 'provider_error' ? { refused: code } : { note: 'failed' });
      askSoon();
      return;
    }

    if (!(await right(share))) { if (own === share) endOwn('failed', 'failed'); return; }
    if (own !== share) return;
    share.published = true;
    try {
      await me.publishTrack(track, screenPublishOptions());
    } catch {
      if (own === share) endOwn('failed', 'failed');
      return;
    }
    if (own !== share) return;
    share.live = true;
    cancel('check');
    tell();
  }

  // ── The other side's ──────────────────────────────────────
  function look(): void {
    let track: RemoteTrack | null = null;
    let of: ShareSide | null = null;
    for (const p of others()) {
      const pub = publicationOf(p.trackPublications?.values(), 'screen');
      if (!pub?.track || pub.isSubscribed === false) continue;
      track = pub.track as RemoteTrack;
      of = isTeamIdentity(p.identity) ? 'operator' : 'visitor';
      break;
    }
    if (track === theirs) return;
    const gone = theirs !== null && track === null;
    theirs = track;
    theirsOf = of;
    if (gone) { ending = false; cancel('ending'); askSoon(); }
    if (track) {
      // They show it: the question is answered, and what was said before is old.
      asking = 'no';
      note = null;
      refused = null;
      cancel('unanswered');
      cancel('said');
    }
  }

  // ── The room ──────────────────────────────────────────────
  const listeners: Record<string, Listener> = {
    participantConnected(p: RemoteParticipant) {
      // Their program would draw a screen as somebody's camera: it ends before they see it.
      if (own && !canViewShare(p.attributes)) endOwn('interrupted', null);
      look();
      askSoon();
      tell();
    },
    participantDisconnected() {
      if (own && !others().length) endOwn('interrupted', 'interrupted');
      if (asking === 'waiting' && !visitorHere()) { asking = 'no'; cancel('unanswered'); }
      look();
      askSoon();
      tell();
    },
    participantAttributesChanged() { tell(); },
    trackSubscribed() { look(); tell(); },
    trackUnsubscribed() { look(); tell(); },
    trackUnpublished() { look(); tell(); },
    localTrackUnpublished(pub: SourcedTrack & { track?: unknown }) {
      if (!own?.published || trackRole(pub) !== 'screen') return;
      // An earlier one's, stopped while it was still being sent: the room says so only afterwards.
      if (pub.track && pub.track !== own.track) return;
      own.published = false;
      takenBack();
    },
    participantPermissionsChanged(_before: unknown, who?: Participant) {
      if (who && who !== me) return;
      if (rightCame) rightCame();
      else if (own?.live && !mayPublish()) takenBack();
    },
    recordingStatusChanged() { askSoon(); tell(); },
    // The library puts back on the room whatever is still there when the line returns.
    signalReconnecting() { endOwn('interrupted', 'interrupted'); },
    reconnecting() { endOwn('interrupted', 'interrupted'); },
    reconnected() {
      const late = untold;
      untold = null;
      if (late) tellStop(late.sid, late.reason);
      look();
      askSoon();
      tell();
    },
    disconnected() {
      endOwn('interrupted', 'interrupted');
      off = true;
      tell();
      close();
    },
    dataReceived(bytes: Uint8Array, from?: RemoteParticipant, _kind?: unknown, topic?: string) {
      if (asking !== 'waiting' || topic !== SHARE_TOPIC || !from?.identity.startsWith('visitor:')) return;
      if (bytes.length > 200 || readShareMessage(new TextDecoder().decode(bytes)) !== 'no') return;
      asking = 'declined';
      later('unanswered', SAID_MS, () => { asking = 'no'; tell(); });
      tell();
    },
  };
  const emitter = room as unknown as Emitter;
  for (const [event, listener] of Object.entries(listeners)) emitter.on(event, listener);
  // Before the room itself leaves with the page (leaveWithPage).
  const hide = () => endOwn('stopped', null);
  window.addEventListener('pagehide', hide, true);

  function close(): void {
    if (over) return;
    over = true;
    for (const name of [...timers.keys()]) cancel(name);
    rightCame?.();
    rightCame = null;
    for (const [event, listener] of Object.entries(listeners)) emitter.off(event, listener);
    window.removeEventListener('pagehide', hide, true);
  }

  look();
  // What stood in the way when the token was asked for may be over already.
  if (view.blocked) askSoon();
  tell();

  return {
    state: () => state,
    subscribe(changed) { heard.add(changed); return () => { heard.delete(changed); }; },
    start() {
      if (off || over || own) return;
      const why = whyNot();
      if (why) { askAfter(why); return; }
      const share: Own = { track: null, sid: '', claim: 'none', published: false, live: false, ended: null, over: null };
      own = share;
      asking = 'no';
      cancel('unanswered');
      let opened: Promise<LocalTrack[]>;
      try { opened = me.createScreenTracks(screenCaptureOptions()); } catch (e) { opened = Promise.reject(e); }
      void begin(share, opened);
      say({});
    },
    stop: () => endOwn('stopped', own?.live ? 'ended' : 'notStarted'),
    end() {
      if (off || over || !theirs || theirsOf !== 'visitor' || ending) return;
      ending = true;
      tell();
      api.stop(me.sid, 'stopped').then((answer) => {
        if (over) return;
        if (!own) view = answer;
        // The picture goes with the right: a moment, as the room hears of it.
        later('ending', ENDING_MS, () => { ending = false; tell(); });
        tell();
      }, (e) => {
        if (over) return;
        ending = false;
        if (turnedOff(e)) turnOff();
        else say({ refused: 'provider_error' });
      });
    },
    ask() {
      if (off || over) return;
      const why = whyNotAsk();
      if (why) { askAfter(why); return; }
      askedAt = Date.now();
      asking = 'waiting';
      later('again', SCREEN_SHARE_LIMITS.askEveryMs, tell);
      later('unanswered', SCREEN_SHARE_LIMITS.askShownMs, () => {
        asking = 'unanswered';
        later('unanswered', SAID_MS, () => { asking = 'no'; tell(); });
        tell();
      });
      void me.publishData(new TextEncoder().encode(shareMessage('ask')), { reliable: true, topic: SHARE_TOPIC }).catch(() => {
        if (over || asking !== 'waiting') return;
        // It never left: they may ask again at once.
        askedAt = -Infinity;
        asking = 'no';
        cancel('unanswered');
        say({ refused: 'provider_error' });
      });
      say({});
    },
    setRecording(on) {
      if (recording === on) return;
      recording = on;
      askSoon();
      tell();
    },
    destroy() {
      endOwn('stopped', null);
      close();
      heard.clear();
    },
  };
}

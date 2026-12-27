/**
 * OperatorMediaConsole — standalone Call Center operator-side media UI.
 *
 * Hardened (CC-2D):
 *   - Explicit lifecycle: waiting_for_visitor / visitor_connected /
 *     visitor_away / visitor_disconnected / elsewhere / reconnecting /
 *     reconnect_failed / ended_by_operator / ended_by_visitor /
 *     backend_end_failed / token_expired.
 *   - A visitor who drops out of the room (a page reload, another network)
 *     is waited for (VISITOR_RETURN_MS); a colleague's coming and going
 *     never moves the call. One who never comes is said to be missing
 *     (VISITOR_JOIN_MS); ending the call then is the operator's to do.
 *   - Robust remote participant + track handling (existing participants,
 *     unsubscribe cleanup, no duplicate elements).
 *   - Compact device picker (mic / camera / speaker + refresh), during the
 *     call too.
 *   - The visitor's muted microphone and their switched-off camera are said,
 *     from the room itself.
 *   - Local Web-Audio mic level meter; remote speaking via active speakers.
 *   - End call calls backend first (with timeout), then disconnects;
 *     surfaces backend failure with Retry.
 *   - Token expiry → manual Reconnect (single safe retry via accept).
 *   - Joining again keeps the operator's choice: a microphone or a camera
 *     they switched off stays off until they turn it on, over a reload of the
 *     page as well (deskCallMemory.ts).
 *   - The time shown is the call's own (`connectedAt`), wherever and whenever
 *     the operator joined it.
 *   - A screen can be shown in the call, by either side (useScreenShare), when
 *     the accept's answer says so. It has a place of its own above the people,
 *     and what is there is always a person's camera.
 *
 * STRICT:
 *   - Never renders or logs the operator token.
 *   - Never imports the chat-call runtime or chat-call hook.
 *   - Self-hosted SDK via loadLiveKitClient(); no CDN.
 */
import { useEffect, useId, useMemo, useRef, useState, useCallback } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { loadLiveKitClient } from '@/lib/livekit-loader';
import { callRoomOptions, leaveWithPage, precaptureLocalMedia, publishPrecaptured } from '@/lib/livekit-tuning';
import {
  Mic, MicOff, Video as VideoIcon, VideoOff, PhoneOff, Loader2,
  AlertTriangle, Wifi, WifiOff, RefreshCw, ShieldCheck, ChevronDown, ChevronUp,
} from 'lucide-react';
import type { Participant, Room, Track, TrackPublication } from 'livekit-client';
import { OperatorSilhouette } from '@/components/ui/avatar-glyphs';
import { useTranslation } from '@/i18n';
import { consoleErrorMessage } from '@/features/calls/callLabels';
import { deskCallMedia, keepDeskCallMedia } from '@/features/calls/deskCallMemory';
import { DEVICES_UNKNOWN, remoteDevices, useDeviceOff, type RemoteDevices } from '@/features/calls/remoteDevices';
import { isTeamIdentity, remoteTileFace } from '@/features/calls/remoteTileFace';
import { publicationOf, trackRole, type SourcedTrack } from '@/features/calls/trackSources';
import { screenShareApi, useScreenShare } from '@/features/calls/useScreenShare';
import { OwnScreen, ScreenShareControls, ScreenShareLiveBar, SharedScreen } from '@/features/calls/ScreenShareParts';
import type { ScreenShareView } from '../../../shared/callScreenShare';

export interface OperatorConnectInfo {
  supported: boolean;
  provider: string;
  server_url?: string | null;
  room_id?: string | null;
  identity?: string | null;
  reason?: string;
  /**
   * The relay the accept answered with for this operator (it may be gated
   * by country), and the ICE policy. Absent from an older server.
   */
  turn?: { urls?: string[]; username?: string | null; credential?: string | null } | null;
  ice_policy?: 'all' | 'relay' | string | null;
  /** Only when a screen may be shown in this call. */
  screen_share?: ScreenShareView;
}

/**
 * The connect options for the relay, or undefined when there is none. Only a
 * non-empty list goes to LiveKit: ICE servers given at connect REPLACE the
 * ones LiveKit sends (its own TURN among them), so an empty list would leave
 * the operator with no relay at all. The server answers that empty list to an
 * operator outside the relay's countries, who keeps LiveKit's TURN this way.
 */
function relayConnectOptions(connect: OperatorConnectInfo | null | undefined):
  { rtcConfig: RTCConfiguration } | undefined {
  const turn = connect?.turn;
  const urls = Array.isArray(turn?.urls) ? turn.urls.filter((u) => typeof u === 'string' && u.length > 0) : [];
  if (urls.length === 0) return undefined;
  return {
    rtcConfig: {
      iceServers: [{ urls, username: turn?.username || undefined, credential: turn?.credential || undefined }],
      iceTransportPolicy: connect?.ice_policy === 'relay' ? 'relay' : 'all',
    },
  };
}

export interface OperatorMediaConsoleProps {
  callId: string;
  callType: 'audio' | 'video' | 'voice' | string;
  connect: OperatorConnectInfo;
  token: string | null;
  visitorName?: string | null;
  /** When the call began, in ms of this device's clock; null while the server does not know. */
  connectedAt?: number | null;
  /** Backend end. Should resolve when server-side end is acknowledged; reject on failure. */
  onEnd: () => Promise<void>;
  /** Re-call accept; return new token + connect, or throw. */
  onReconnect?: () => Promise<{ token: string; connect: OperatorConnectInfo } | null>;
  /**
   * External signal: backend reports the call has ended/cancelled/failed, or
   * (`handed_over`) that a colleague took it: the console leaves the room once
   * that colleague is in it.
   */
  externalEndedReason?: 'ended_by_visitor' | 'ended_by_operator' | 'cancelled' | 'failed' | 'handed_over' | null;
  /**
   * Called when the console has finished showing the post-end UX and is safe
   * to unmount. `goesOn`: only this console is over, the operator has the
   * call open in another tab or on their phone.
   */
  onEndedConfirmed?: (goesOn: boolean) => void;
  /** At once when the operator opened the call in another tab or on their phone, while the console still says so. */
  onElsewhere?: () => void;
  onError?: (error: string) => void;
  /** Something here waits for the operator: an offer to join or end again, why the call could not be joined, a visitor who does not come. */
  onAttention?: () => void;
  /**
   * Extra controls rendered inside the console's own control bar, between the
   * camera and end-call buttons — recording and transfer live here so an
   * operator has ONE toolbar for the call instead of separate cards scattered
   * down the page. The parent owns the API calls; the console only positions
   * them. `isLive` tells the parent whether media is actually up, `sharing`
   * whether a screen is shown in the call, which is not recorded meanwhile.
   */
  toolbarSlot?: (state: { isLive: boolean; sharing: boolean }) => React.ReactNode;
  /** The call is recorded, or about to be, as far as the parent knows: no screen is shown meanwhile. */
  recording?: boolean;
  /** Rendered as a full-width strip under the control bar (recording status). */
  statusSlot?: React.ReactNode;
}

type Phase =
  | 'idle'
  | 'loading_sdk'
  | 'connecting'
  | 'waiting_for_visitor'
  | 'visitor_connected'
  /** The visitor dropped out while the room is up: they may be on their way back. */
  | 'visitor_away'
  | 'visitor_disconnected'
  /** This operator opened the call in another tab, or on their phone: it goes on there. */
  | 'elsewhere'
  /** A colleague this call was handed to is in it: it goes on with them. */
  | 'handed_over'
  | 'reconnecting'
  | 'reconnect_failed'
  | 'ending'
  | 'ended_by_operator'
  | 'ended_by_visitor'
  | 'backend_end_failed'
  | 'token_expired'
  | 'error';

/**
 * How long the console waits for a visitor who dropped out. The call widget
 * rejoins by itself after a page reload or a network change.
 */
const VISITOR_RETURN_MS = 30_000;
/**
 * How long the console waits for a visitor who has not come into the call
 * before it says so, as the panel's chat calls and the phone apps wait. It
 * never ends the call: the server keeps one with somebody in its room.
 */
const VISITOR_JOIN_MS = 45_000;
/** LiveKit's DisconnectReason for a room this identity joined again from somewhere else. */
const DUPLICATE_IDENTITY = 2;
/** How long "Try again" / "Reconnect" stays on screen before the console closes. */
const RECONNECT_OFFER_MS = 30_000;

function fmtDur(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = sec % 60;
  return `${m}:${s.toString().padStart(2, '0')}`;
}

interface DeviceOpt { deviceId: string; label: string }

/**
 * The SDK is the self-hosted build loadLiveKitClient() puts on the page; its
 * types come from the npm package (`import type`: nothing of it is bundled
 * here). That build need not be the package's version, so the console also
 * reads the names older builds used, optional here.
 */
type LiveKitModule = typeof import('livekit-client');
type SdkTrack = Track & { trackSid?: string };
type SdkParticipant = Participant & { tracks?: Map<string, TrackPublication> };

/** Whether this browser lets a page choose where a call is heard. */
const canChooseSpeaker = () => typeof HTMLMediaElement !== 'undefined' && 'setSinkId' in HTMLMediaElement.prototype;

/** What a thrown value says about itself (an Error, a DOMException or anything else). */
function thrown(e: unknown): { name?: string; message?: string } {
  return e && typeof e === 'object' ? (e as { name?: string; message?: string }) : {};
}

/** Why the camera did not open, as a `callCenter.console.error` code. */
function cameraNotice(e: unknown): string {
  return thrown(e).name === 'NotAllowedError' ? 'camera_permission_denied' : 'camera_unavailable';
}

export function OperatorMediaConsole(props: OperatorMediaConsoleProps) {
  const {
    callId, callType, connect, token, visitorName, connectedAt,
    onEnd, onReconnect, externalEndedReason, onEndedConfirmed, onElsewhere, onError, onAttention,
    toolbarSlot, recording, statusSlot,
  } = props;
  const { t } = useTranslation();
  const fieldId = useId();
  const wantVideo = callType === 'video';
  const humanError = useCallback((code: string) => consoleErrorMessage(t, code), [t]);

  const [phase, setPhase] = useState<Phase>('idle');
  const [errorCode, setErrorCode] = useState<string | null>(null);
  const [kept] = useState(() => deskCallMedia(callId));
  const [micOn, setMicOn] = useState(kept.mic);
  const [camOn, setCamOn] = useState(wantVideo && kept.cam);
  /** Why the microphone or the camera is off although it was asked for: the call goes on. */
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [camNotice, setCamNotice] = useState<string | null>(null);
  const [remoteIdentities, setRemoteIdentities] = useState<string[]>([]);
  const [hasRemoteVideo, setHasRemoteVideo] = useState(false);
  const [startedAt, setStartedAt] = useState<number | null>(null);
  const [now, setNow] = useState(Date.now());

  // Devices
  const [micDevices, setMicDevices] = useState<DeviceOpt[]>([]);
  const [camDevices, setCamDevices] = useState<DeviceOpt[]>([]);
  const [selectedMic, setSelectedMic] = useState<string>('');
  const [speakerDevices, setSpeakerDevices] = useState<DeviceOpt[]>([]);
  const [selectedCam, setSelectedCam] = useState<string>('');
  const [selectedSpeaker, setSelectedSpeaker] = useState<string>('');
  const [deviceSwitchSupported, setDeviceSwitchSupported] = useState(true);

  // Audio levels
  const [localLevel, setLocalLevel] = useState(0);
  const [remoteSpeaking, setRemoteSpeaking] = useState(false);
  const [visitorDevices, setVisitorDevices] = useState<RemoteDevices>(DEVICES_UNKNOWN);

  // Connection quality (best-effort from LiveKit)
  const [quality, setQuality] = useState<'excellent' | 'good' | 'poor' | 'unknown'>('unknown');

  // Connection token state (for reconnect)
  const [activeToken, setActiveToken] = useState<string | null>(token);
  const [activeConnect, setActiveConnect] = useState<OperatorConnectInfo>(connect);
  // Counter to force connect-effect re-run on reconnect (token swap with same room/server).
  const [connectAttempt, setConnectAttempt] = useState(0);

  const [showDevices, setShowDevices] = useState(false);
  const [showDebug, setShowDebug] = useState(false);

  // What the operator last chose for each device, over every room of the call.
  // One that did not open is still wanted, and tried again.
  const wantMicRef = useRef(kept.mic);
  const wantCamRef = useRef(kept.cam);
  const roomRef = useRef<Room | null>(null);
  const lkRef = useRef<LiveKitModule | null>(null);
  const localVideoRef = useRef<HTMLVideoElement | null>(null);
  const remoteContainerRef = useRef<HTMLDivElement | null>(null);
  // Map of trackSid -> attached HTMLElements
  const attachedElsRef = useRef<Map<string, HTMLElement[]>>(new Map());
  const micAnalyserRef = useRef<{ ctx: AudioContext; analyser: AnalyserNode; raf: number; src: MediaStreamAudioSourceNode } | null>(null);

  // A shared screen lives in the room this console is in: a new one with each Reconnect.
  const [joinedRoom, setJoinedRoom] = useState<Room | null>(null);
  const shareApi = useMemo(() => screenShareApi(callId), [callId]);
  const share = useScreenShare({ room: joinedRoom, view: activeConnect?.screen_share ?? null, api: shareApi, recording });
  const stopSharing = share.stop;

  // Re-sync token/connect props when parent re-accepts
  useEffect(() => { setActiveToken(token); }, [token]);
  useEffect(() => { setActiveConnect(connect); }, [connect.server_url, connect.room_id, connect.provider, connect.supported, connect.reason]); // eslint-disable-line react-hooks/exhaustive-deps

  // Pre-flight gating
  const preflight = useMemo(() => {
    if (!activeConnect) return 'provider_client_not_configured';
    if (!activeConnect.supported) return activeConnect.reason || 'provider_client_not_supported';
    if (activeConnect.provider !== 'livekit') return 'provider_client_not_supported';
    if (!activeConnect.server_url || !activeToken || !activeConnect.room_id) {
      return 'provider_client_not_configured';
    }
    return null;
  }, [activeConnect, activeToken]);

  const fail = useCallback((code: string) => {
    setErrorCode(code);
    setPhase('error');
    onError?.(code);
  }, [onError]);

  /** The visitor has not come into the call, and it is time to say so. */
  const [visitorLate, setVisitorLate] = useState(false);
  useEffect(() => {
    if (phase !== 'waiting_for_visitor') return;
    const timer = setTimeout(() => setVisitorLate(true), VISITOR_JOIN_MS);
    return () => { clearTimeout(timer); setVisitorLate(false); };
  }, [phase]);

  const needsOperator = visitorLate || phase === 'error' || phase === 'reconnect_failed' || phase === 'token_expired' || phase === 'backend_end_failed';
  useEffect(() => { if (needsOperator) onAttention?.(); }, [needsOperator, onAttention]);
  useEffect(() => { if (phase === 'elsewhere') onElsewhere?.(); }, [phase, onElsewhere]);

  // The call's time runs from when the visitor is in it, over reconnects: from
  // here at first, and from the server's time once it says so.
  useEffect(() => {
    if (phase !== 'visitor_connected') return;
    setNow(Date.now());
    setStartedAt((cur) => cur ?? Date.now());
  }, [phase]);
  useEffect(() => {
    // A moment's difference is the network's: the clock does not jump for it.
    if (connectedAt) setStartedAt((cur) => (cur !== null && Math.abs(cur - connectedAt) < 2000 ? cur : connectedAt));
  }, [connectedAt]);

  // External end signal
  useEffect(() => {
    if (!externalEndedReason) return;
    if (phase === 'ended_by_operator' || phase === 'backend_end_failed') return;
    const r = externalEndedReason;
    if (r === 'handed_over' && !remoteIdentities.some(isTeamIdentity)) return;
    try { roomRef.current?.disconnect(); } catch { /* noop */ }
    if (r !== 'failed') setErrorCode(null);
    if (r === 'ended_by_visitor') setPhase('ended_by_visitor');
    else if (r === 'ended_by_operator') setPhase('ended_by_operator');
    else if (r === 'cancelled') setPhase('ended_by_visitor');
    else if (r === 'handed_over') setPhase('handed_over');
    else if (r === 'failed') { setPhase('error'); setErrorCode('room_disconnected'); }
  }, [externalEndedReason, phase, remoteIdentities]);

  // Tick for call timer
  useEffect(() => {
    if (phase !== 'visitor_connected' && phase !== 'visitor_away' && phase !== 'waiting_for_visitor' && phase !== 'reconnecting') return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [phase]);

  // ── Device discovery ──────────────────────────────────────
  const refreshDevices = useCallback(async () => {
    try {
      const all = await navigator.mediaDevices.enumerateDevices();
      const mics = all.filter((d) => d.kind === 'audioinput')
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || t('callCenter.console.micFallback', { n: i + 1 }),
        }));
      const cams = all.filter((d) => d.kind === 'videoinput')
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || t('callCenter.console.cameraFallback', { n: i + 1 }),
        }));
      const speakers = !canChooseSpeaker() ? [] : all.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default')
        .map((d, i) => ({
          deviceId: d.deviceId,
          label: d.label || t('callCenter.console.speakerFallback', { n: i + 1 }),
        }));
      setMicDevices(mics);
      setCamDevices(cams);
      setSpeakerDevices(speakers);
    } catch { /* noop */ }
  }, [t]);

  useEffect(() => {
    refreshDevices();
    const handler = () => refreshDevices();
    try { navigator.mediaDevices?.addEventListener?.('devicechange', handler); } catch { /* noop */ }
    return () => { try { navigator.mediaDevices?.removeEventListener?.('devicechange', handler); } catch { /* noop */ } };
  }, [refreshDevices]);

  // ── Track helpers ─────────────────────────────────────────
  /** Whether anyone's picture is on the stage: a camera that is off is a black one, and is taken off it. */
  const syncRemoteVideo = useCallback(() => {
    let shown = false;
    attachedElsRef.current.forEach((els) => {
      if (els.some((e) => e.tagName === 'VIDEO' && e.isConnected && e.style.display !== 'none')) shown = true;
    });
    setHasRemoteVideo(shown);
  }, []);

  /** Reads what everybody else in the room sends: on joining, and when any of it changes. */
  const syncRemoteDevices = useCallback((room: Room, leaving?: SdkParticipant) => {
    const others = Array.from<SdkParticipant>(room.remoteParticipants?.values?.() || []).filter((p) => p !== leaving);
    others.forEach((p) => {
      const { cam } = remoteDevices(p.trackPublications || p.tracks);
      attachedElsRef.current.forEach((els) => {
        if (els[0]?.dataset.participant !== p.identity) return;
        els.forEach((el) => { if (el.tagName === 'VIDEO') el.style.display = cam === 'off' ? 'none' : ''; });
      });
    });
    syncRemoteVideo();
    const visitor = others.find((p) => !isTeamIdentity(p?.identity || ''));
    setVisitorDevices(visitor ? remoteDevices(visitor.trackPublications || visitor.tracks) : DEVICES_UNKNOWN);
  }, [syncRemoteVideo]);

  const detachTrack = useCallback((track: SdkTrack) => {
    try {
      const sid = track?.sid || track?.trackSid || '';
      const els = attachedElsRef.current.get(sid);
      if (els) {
        els.forEach((el) => { try { el.remove(); } catch { /* noop */ } });
        attachedElsRef.current.delete(sid);
      }
      try { track.detach?.(); } catch { /* noop */ }
    } catch { /* noop */ }
    syncRemoteVideo();
  }, [syncRemoteVideo]);

  const attachTrack = useCallback((track: SdkTrack, participant: Participant, pub?: SourcedTrack) => {
    try {
      // A screen they show has its own place above the stage; what is here is the person.
      if (trackRole({ kind: track?.kind, source: pub?.source ?? track?.source }) === 'screen') return;
      const sid = track?.sid || track?.trackSid || `${participant?.identity || 'p'}-${track?.kind}-${Date.now()}`;
      // Avoid duplicate attach
      if (attachedElsRef.current.has(sid)) return;
      const el = track.attach();
      el.style.width = '100%';
      el.style.height = '100%';
      el.style.objectFit = 'cover';
      el.setAttribute('playsinline', 'true');
      el.dataset.trackSid = sid;
      el.dataset.participant = participant?.identity || '';
      if (track.kind === 'video') {
        (el as HTMLVideoElement).autoplay = true;
        setHasRemoteVideo(true);
      } else {
        (el as HTMLAudioElement).autoplay = true;
      }
      attachedElsRef.current.set(sid, [el]);
      remoteContainerRef.current?.appendChild(el);
    } catch { /* noop */ }
  }, []);

  // ── Local mic analyser ────────────────────────────────────
  const stopMicAnalyser = useCallback(() => {
    const ref = micAnalyserRef.current;
    if (!ref) return;
    try { cancelAnimationFrame(ref.raf); } catch { /* noop */ }
    try { ref.src.disconnect(); } catch { /* noop */ }
    try { ref.ctx.close(); } catch { /* noop */ }
    micAnalyserRef.current = null;
  }, []);

  const startMicAnalyser = useCallback((mediaStream: MediaStream) => {
    stopMicAnalyser();
    try {
      const Ctx = window.AudioContext || (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const src = ctx.createMediaStreamSource(mediaStream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      src.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);
      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let peak = 0;
        for (let i = 0; i < data.length; i++) {
          const v = Math.abs(data[i] - 128) / 128;
          if (v > peak) peak = v;
        }
        setLocalLevel(peak);
        const raf = requestAnimationFrame(tick);
        if (micAnalyserRef.current) micAnalyserRef.current.raf = raf;
      };
      const raf = requestAnimationFrame(tick);
      micAnalyserRef.current = { ctx, analyser, raf, src };
    } catch { /* noop */ }
  }, [stopMicAnalyser]);

  const meterMic = useCallback((room: Room) => {
    try {
      const pub = publicationOf(room.localParticipant.audioTrackPublications?.values?.(), 'microphone');
      const t = pub?.track || pub?.audioTrack;
      const ms = t?.mediaStream || (t?.mediaStreamTrack ? new MediaStream([t.mediaStreamTrack]) : null);
      if (ms) startMicAnalyser(ms);
    } catch { /* noop */ }
  }, [startMicAnalyser]);

  // ── Connect lifecycle ─────────────────────────────────────
  // NOTE: connectKey must NOT include the raw token. We use a counter that bumps on reconnect.
  const connectKey = `${callId}|${activeConnect?.server_url || ''}|${activeConnect?.room_id || ''}|${connectAttempt}`;

  useEffect(() => {
    let cancelled = false;

    if (preflight) { fail(preflight); return; }

    setPhase('loading_sdk');
    setErrorCode(null);
    setMicNotice(null);
    setCamNotice(null);

    (async () => {
      let LK: LiveKitModule;
      try {
        LK = await loadLiveKitClient();
        lkRef.current = LK;
      } catch (e: unknown) {
        if (!cancelled) fail(thrown(e).message || 'livekit_client_load_failed');
        return;
      }
      if (cancelled) return;

      const room = new LK.Room(callRoomOptions());
      leaveWithPage(room);
      roomRef.current = room;
      // End pressed, or the console gone, while this is still on its way: no
      // device opens after that.
      const left = () => cancelled || roomRef.current !== room;
      // Open the devices while the room connects: one prompt, and the
      // handshake no longer waits for it. Untaken tracks are stopped below.
      const precaptured = precaptureLocalMedia(room, {
        audio: wantMicRef.current && (selectedMic ? { deviceId: selectedMic } : true),
        video: wantVideo && wantCamRef.current && (selectedCam ? { deviceId: selectedCam } : true),
      });
      const RoomEvent = LK.RoomEvent;

      // The room switches devices; an SDK build too old for it cannot.
      setDeviceSwitchSupported(typeof room.switchActiveDevice === 'function');

      // Whether the visitor is in the room, whoever else is (a colleague
      // after a transfer, a supervisor). `leaving` is on its way out.
      let visitorSeen = false;
      const phaseByVisitor = (leaving?: SdkParticipant): Phase => {
        const here = Array.from<SdkParticipant>(room.remoteParticipants?.values?.() || [])
          .some((p) => p !== leaving && !isTeamIdentity(p?.identity || ''));
        if (here) visitorSeen = true;
        return here ? 'visitor_connected' : visitorSeen ? 'visitor_away' : 'waiting_for_visitor';
      };

      const handleParticipantTracks = (participant: SdkParticipant) => {
        try {
          const pubs = participant.trackPublications || participant.tracks;
          if (!pubs?.forEach) return;
          pubs.forEach((pub) => {
            if (pub?.track && pub?.isSubscribed !== false) attachTrack(pub.track, participant, pub);
          });
        } catch { /* noop */ }
      };

      room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
        attachTrack(track, participant, pub);
        syncRemoteDevices(room);
      });
      room.on(RoomEvent.TrackUnsubscribed, (track) => {
        detachTrack(track);
      });
      for (const changed of [RoomEvent.TrackMuted, RoomEvent.TrackUnmuted, RoomEvent.TrackPublished, RoomEvent.TrackUnpublished] as const) {
        room.on(changed, () => syncRemoteDevices(room));
      }
      room.on(RoomEvent.ParticipantConnected, (p) => {
        setRemoteIdentities((cur) => Array.from(new Set([...cur, p?.identity || 'remote'])));
        if (!isTeamIdentity(p?.identity || '')) {
          visitorSeen = true;
          setPhase((cur) => (
            cur === 'waiting_for_visitor' || cur === 'connecting' || cur === 'visitor_away' || cur === 'visitor_disconnected'
              ? 'visitor_connected' : cur));
        }
        handleParticipantTracks(p);
        syncRemoteDevices(room);
      });
      room.on(RoomEvent.ParticipantDisconnected, (p) => {
        // Detach any remaining tracks attached for this participant
        const id = p?.identity;
        attachedElsRef.current.forEach((els, sid) => {
          if (els[0]?.dataset.participant === id) {
            els.forEach((el) => { try { el.remove(); } catch { /* noop */ } });
            attachedElsRef.current.delete(sid);
          }
        });
        syncRemoteDevices(room, p);
        setRemoteIdentities((cur) => cur.filter((x) => x !== id));
        // The room is still up: the call goes on, or the visitor is waited for.
        if (room.state === 'connected' || room.state === 'reconnecting') {
          const next = phaseByVisitor(p);
          setPhase((cur) => (cur === 'visitor_connected' ? next : cur));
        }
      });
      room.on(RoomEvent.ActiveSpeakersChanged, (speakers) => {
        const remote = speakers?.some((s) => s?.identity && s.identity !== room.localParticipant?.identity);
        setRemoteSpeaking(!!remote);
      });
      room.on(RoomEvent.Disconnected, (reason) => {
        setJoinedRoom((now) => (now === room ? null : now));
        if (cancelled) return;
        const r = String(reason || '').toLowerCase();
        if (r.includes('expired') || r.includes('token')) {
          setPhase('token_expired');
          setErrorCode('token_expired');
        } else {
          // No reason: nobody closed the room, this side's own connection was
          // lost for good. The visitor may still be on the line, so the
          // operator is offered to join again.
          const lost = reason === undefined;
          const next: Phase = lost ? 'reconnect_failed' : reason === DUPLICATE_IDENTITY ? 'elsewhere' : 'visitor_disconnected';
          const over = (cur: Phase) =>
            cur === 'ending' || cur === 'ended_by_operator' || cur === 'ended_by_visitor' || cur === 'backend_end_failed' || cur === 'handed_over' || cur === 'error';
          if (lost) setErrorCode((cur) => cur ?? 'reconnect_failed');
          setPhase((cur) => (over(cur) ? cur : next));
        }
        stopMicAnalyser();
      });
      room.on(RoomEvent.Reconnecting, () => { if (!cancelled) setPhase('reconnecting'); });
      room.on(RoomEvent.Reconnected, () => {
        if (cancelled) return;
        const remotes: SdkParticipant[] = Array.from(room.remoteParticipants?.values?.() || []);
        const ids = remotes.map((p) => p?.identity).filter(Boolean) as string[];
        setRemoteIdentities(ids);
        // Re-attach any already-published remote tracks safely (attachTrack dedupes by sid).
        remotes.forEach((p) => {
          try {
            const pubs = p.trackPublications || p.tracks;
            pubs?.forEach?.((pub) => {
              if (pub?.track && pub?.isSubscribed !== false) attachTrack(pub.track, p, pub);
            });
          } catch { /* noop */ }
        });
        syncRemoteDevices(room);
        setPhase(phaseByVisitor());
      });
      if (RoomEvent.ConnectionQualityChanged) {
        room.on(RoomEvent.ConnectionQualityChanged, (q, p) => {
          if (p?.identity !== room.localParticipant?.identity) return;
          const v = String(q || '').toLowerCase();
          if (v.includes('excellent')) setQuality('excellent');
          else if (v.includes('good')) setQuality('good');
          else if (v.includes('poor')) setQuality('poor');
        });
      }

      setPhase('connecting');
      try {
        await room.connect(activeConnect.server_url!, activeToken!, relayConnectOptions(activeConnect));
      } catch (e: unknown) {
        precaptured.dispose();
        if (left()) return;
        const msg = String(thrown(e).message || '').toLowerCase();
        if (msg.includes('expired') || msg.includes('invalid token') || msg.includes('unauthorized')) {
          setPhase('token_expired');
          setErrorCode('token_expired');
        } else {
          fail('room_connect_failed');
        }
        return;
      }
      // The browser's question about the devices may still be open: what it
      // opens after End is closed again.
      await precaptured.ready;
      if (left()) { precaptured.dispose(); try { room.disconnect(); } catch { /* noop */ } return; }

      // Mic and camera publish together. A device the early capture could not
      // open falls back to the original call, which fails the way it always did.
      const micStep = async (): Promise<boolean> => {
        if (!wantMicRef.current) { setMicOn(false); return true; }
        try {
          const pub = await publishPrecaptured(room, precaptured, 'audio', LK.Track.Source.Microphone);
          if (!pub && !left()) await room.localParticipant.setMicrophoneEnabled(true, selectedMic ? { deviceId: selectedMic } : undefined);
          setMicOn(true);
          meterMic(room);
        } catch (e: unknown) {
          if (thrown(e).name === 'NotAllowedError') return false;
          // None on this computer, or in use elsewhere: the operator hears the
          // visitor, and is told that the visitor does not hear them.
          setMicOn(false);
          setMicNotice('microphone_unavailable');
        }
        return true;
      };
      const camStep = async (): Promise<void> => {
        if (!wantCamRef.current) { setCamOn(false); return; }
        try {
          const pub = await publishPrecaptured(room, precaptured, 'video', LK.Track.Source.Camera);
          if (!pub && !left()) await room.localParticipant.setCameraEnabled(true, selectedCam ? { deviceId: selectedCam } : undefined);
          const vpub = publicationOf(room.localParticipant.videoTrackPublications?.values?.(), 'camera');
          const t = vpub?.track || vpub?.videoTrack;
          if (t && localVideoRef.current) t.attach(localVideoRef.current);
          setCamOn(true);
        } catch (e: unknown) {
          setCamOn(false);
          setCamNotice(cameraNotice(e));
        }
      };
      const [micOk] = await Promise.all([micStep(), wantVideo ? camStep() : Promise.resolve()]);
      precaptured.dispose();
      if (left()) return;
      if (!micOk) { fail('microphone_permission_denied'); try { room.disconnect(); } catch { /* noop */ } return; }

      // Refresh device labels now that permissions exist
      refreshDevices();

      // Determine initial post-connect phase based on existing remotes
      const existingRemotes: SdkParticipant[] = Array.from(room.remoteParticipants?.values?.() || []);
      existingRemotes.forEach((p) => handleParticipantTracks(p));
      syncRemoteDevices(room);
      if (selectedSpeaker) void room.switchActiveDevice?.('audiooutput', selectedSpeaker).catch(() => { /* heard where the system says */ });
      setRemoteIdentities(existingRemotes.map((p) => p.identity).filter(Boolean));
      setJoinedRoom(room);
      setPhase(phaseByVisitor());
    })();

    return () => {
      cancelled = true;
      stopMicAnalyser();
      const room = roomRef.current;
      roomRef.current = null;
      setJoinedRoom(null);
      try {
        attachedElsRef.current.forEach((els) => els.forEach((el) => { try { el.remove(); } catch { /* noop */ } }));
        attachedElsRef.current.clear();
      } catch { /* noop */ }
      if (room) { try { room.disconnect(); } catch { /* noop */ } }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [connectKey]);

  // ── Controls ──────────────────────────────────────────────
  const toggleMic = useCallback(async () => {
    const room = roomRef.current; if (!room) return;
    const next = !micOn;
    wantMicRef.current = next;
    keepDeskCallMedia(callId, { mic: next, cam: wantCamRef.current });
    try {
      await room.localParticipant.setMicrophoneEnabled(next, next && selectedMic ? { deviceId: selectedMic } : undefined);
      setMicOn(next);
      setMicNotice(null);
      if (next && !micAnalyserRef.current) meterMic(room);
    } catch (e: unknown) {
      if (next) setMicNotice(thrown(e).name === 'NotAllowedError' ? 'microphone_permission_denied' : 'microphone_unavailable');
    }
  }, [callId, micOn, meterMic, selectedMic]);

  const toggleCam = useCallback(async () => {
    const room = roomRef.current; if (!room) return;
    const next = !camOn;
    wantCamRef.current = next;
    keepDeskCallMedia(callId, { mic: wantMicRef.current, cam: next });
    try {
      await room.localParticipant.setCameraEnabled(next, next && selectedCam ? { deviceId: selectedCam } : undefined);
      setCamOn(next);
      setCamNotice(null);
      if (next) {
        const pub = publicationOf(room.localParticipant.videoTrackPublications?.values?.(), 'camera');
        const t = pub?.track || pub?.videoTrack;
        if (t && localVideoRef.current) t.attach(localVideoRef.current);
      } else if (localVideoRef.current) {
        localVideoRef.current.srcObject = null;
      }
    } catch (e: unknown) {
      // The call goes on without the camera, as it does when it starts so.
      if (next) setCamNotice(cameraNotice(e));
    }
  }, [callId, camOn, selectedCam]);

  // Another device during the call. One that does not open gives the call back
  // the one it had. '' is the system's own choice: no exact id to ask for.
  const [switchFailed, setSwitchFailed] = useState(false);
  const switchDevice = useCallback(async (
    kind: 'audioinput' | 'videoinput' | 'audiooutput', deviceId: string, before: string, select: (id: string) => void,
  ) => {
    select(deviceId);
    setSwitchFailed(false);
    const room = roomRef.current;
    if (!room?.switchActiveDevice) return;
    const use = (id: string) => (id || kind === 'audiooutput'
      ? room.switchActiveDevice(kind, id)
      : room.switchActiveDevice(kind, 'default', false));
    try {
      await use(deviceId);
    } catch {
      select(before);
      setSwitchFailed(true);
      try { await use(before); } catch (e: unknown) {
        if (kind === 'audioinput') setMicNotice('microphone_unavailable');
        else if (kind === 'videoinput') setCamNotice(cameraNotice(e));
      }
    }
    // The meter follows the microphone that is open now.
    if (kind === 'audioinput' && wantMicRef.current && roomRef.current === room) meterMic(room);
  }, [meterMic]);

  // End call: backend first (with timeout), then disconnect.
  const [endRetrying, setEndRetrying] = useState(false);
  const handleEnd = useCallback(async () => {
    setPhase('ending');
    setEndRetrying(true);
    // Nobody sees this side's screen from here on, however long the server takes.
    stopSharing();
    let backendOk = false;
    try {
      await Promise.race([
        onEnd().then(() => { backendOk = true; }),
        new Promise((_r, rej) => setTimeout(() => rej(new Error('backend_timeout')), 6000)),
      ]);
    } catch { backendOk = false; }
    setEndRetrying(false);
    const room = roomRef.current; roomRef.current = null;
    try { room?.disconnect(); } catch { /* noop */ }
    stopMicAnalyser();
    setPhase(backendOk ? 'ended_by_operator' : 'backend_end_failed');
    if (!backendOk) setErrorCode('backend_end_failed');
  }, [onEnd, stopMicAnalyser, stopSharing]);

  const retryBackendEnd = useCallback(async () => {
    setEndRetrying(true);
    try {
      await onEnd();
      setPhase('ended_by_operator');
      setErrorCode(null);
    } catch { /* keep state */ }
    setEndRetrying(false);
  }, [onEnd]);

  const [reconnecting, setReconnecting] = useState(false);
  const handleReconnect = useCallback(async () => {
    if (!onReconnect) return;
    setReconnecting(true);
    try {
      const r = await onReconnect();
      if (!r) { setPhase('reconnect_failed'); setErrorCode('reconnect_failed'); return; }
      // Disconnect existing room before swapping creds
      try { roomRef.current?.disconnect(); } catch { /* noop */ }
      roomRef.current = null;
      setActiveToken(r.token);
      setActiveConnect(r.connect);
      setErrorCode(null);
      // Bump attempt so connect-effect re-runs even when room/server are unchanged.
      setConnectAttempt((n) => n + 1);
    } catch {
      setPhase('reconnect_failed');
      setErrorCode('reconnect_failed');
    } finally {
      setReconnecting(false);
    }
  }, [onReconnect]);

  // After any terminal phase, briefly show the "Call ended" overlay then
  // notify the parent so it can unmount the media console. This covers
  // operator-ended, visitor-ended, backend-failure and reconnect-failed
  // paths so the workspace returns to the queue view automatically.
  // IMPORTANT: parent re-creates `onEndedConfirmed` on every render
  // (parent polls every 4-5s via react-query). If we depended on it
  // directly the timeout would be reset forever and the console would
  // never close. We pin it in a ref and trigger purely on phase.
  const onEndedConfirmedRef = useRef(onEndedConfirmed);
  useEffect(() => { onEndedConfirmedRef.current = onEndedConfirmed; }, [onEndedConfirmed]);
  const firedEndedRef = useRef(false);
  // The visitor's time to come back; then the call reads as left.
  useEffect(() => {
    if (phase !== 'visitor_away') return;
    const t = setTimeout(() => setPhase('visitor_disconnected'), VISITOR_RETURN_MS);
    return () => clearTimeout(t);
  }, [phase]);
  useEffect(() => {
    const terminal =
      phase === 'ended_by_operator' ||
      phase === 'ended_by_visitor' ||
      phase === 'backend_end_failed' ||
      phase === 'reconnect_failed' ||
      phase === 'token_expired' ||
      phase === 'visitor_disconnected' ||
      phase === 'elsewhere' ||
      phase === 'handed_over' ||
      phase === 'error';
    // Joining again: the console stays until that is answered.
    if (!terminal || reconnecting) return;
    if (firedEndedRef.current) return;
    // A phase that offers a button gives the operator time to press it.
    const delay =
      phase === 'backend_end_failed' ? 6000
      : phase === 'reconnect_failed' || phase === 'token_expired' ? RECONNECT_OFFER_MS
      : phase === 'visitor_disconnected' ? 2500
      : phase === 'error' || phase === 'elsewhere' || phase === 'handed_over' ? 4000
      : 1600;
    const t = setTimeout(() => {
      firedEndedRef.current = true;
      try { onEndedConfirmedRef.current?.(phase === 'elsewhere'); } catch { /* noop */ }
    }, delay);
    return () => clearTimeout(t);
  }, [phase, reconnecting]);

  // ── Derived UI bits ───────────────────────────────────────
  const duration = startedAt ? Math.max(0, Math.floor((now - startedAt) / 1000)) : 0;
  const isLive = phase === 'visitor_connected' || phase === 'visitor_away' || phase === 'waiting_for_visitor' || phase === 'reconnecting';
  const showEndedOverlay =
    phase === 'ended_by_operator' || phase === 'ended_by_visitor' ||
    phase === 'backend_end_failed' || phase === 'token_expired' ||
    phase === 'reconnect_failed' || phase === 'visitor_disconnected' || phase === 'elsewhere' || phase === 'handed_over';

  const visitorIn = phase === 'visitor_connected';
  const visitorMuted = useDeviceOff(visitorIn ? visitorDevices.mic : 'unknown');
  const visitorCameraOff = useDeviceOff(visitorIn && wantVideo ? visitorDevices.cam : 'unknown');

  const phaseLabel: string = t(`callCenter.console.phase.${phase}` as never);
  const qualityLabel: string = t(`callCenter.console.quality.${quality}` as never);

  // The remote tile: the visitor's initial, never a team member's (a
  // transfer, a supervision); only team members there: the silhouette.
  const remoteFace = remoteTileFace(visitorName, remoteIdentities);
  const remoteFaceNode = 'glyph' in remoteFace ? <OperatorSilhouette /> : remoteFace.letter;

  const qualityColor = quality === 'excellent' ? 'text-success'
    : quality === 'good' ? 'text-success/80'
    : quality === 'poor' ? 'text-warning' : 'text-call-stage-foreground/60';

  return (
    // Clipped, not hidden: a box that hides its overflow holds its own sticky row.
    <div className="rounded-lg overflow-clip border bg-call-stage text-call-stage-foreground shadow-md" data-call-surface="">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 py-2 bg-call-stage/90 border-b border-call-stage-foreground/10">
        <div className="flex min-w-0 items-center gap-2 text-xs">
          {phase === 'visitor_connected' ? <Wifi className="h-3.5 w-3.5 text-success" />
            : phase === 'reconnecting' || phase === 'connecting' || phase === 'loading_sdk'
              ? <Loader2 className="h-3.5 w-3.5 animate-spin text-warning" />
            : phase === 'waiting_for_visitor' || phase === 'visitor_away' ? <Wifi className="h-3.5 w-3.5 text-warning/80" />
            : <WifiOff className="h-3.5 w-3.5 text-destructive" />}
          <span className="font-medium uppercase tracking-wide">{phaseLabel}</span>
          {isLive && startedAt && <span className="ms-2 tabular-nums text-call-stage-foreground/80">{fmtDur(duration)}</span>}
          <span className={cn('ms-2 inline-flex items-center gap-1', qualityColor)}>
            <ShieldCheck className="h-3 w-3" />
            <span className="text-[10px] uppercase">{t('callCenter.console.secure')}</span>
          </span>
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-[10px] text-call-stage-foreground/60">
          {visitorName && <span dir="auto" className="truncate max-w-[140px]" title={visitorName}>{visitorName}</span>}
          {visitorName && <span>·</span>}
          <span>{wantVideo ? t('callCenter.console.video') : t('callCenter.console.voice')}</span>
          <span>·</span>
          <span>{t('callCenter.console.connectedCount', { count: remoteIdentities.length })}</span>
          <span>·</span>
          <span className={qualityColor}>{qualityLabel}</span>
        </div>
      </div>

      <SharedScreen share={share} className="m-2" />

      {/* Stage: the people. Under a shared screen it is low, and shows them whole, the visitor clear of the operator's own picture. */}
      <div
        className={cn(
          'relative w-full',
          wantVideo
            ? cn('bg-black', share.theirs ? 'h-32 [&_video]:!object-contain [&_video]:!object-left' : 'aspect-video')
            : cn('bg-gradient-to-br from-call-stage-muted/40 via-call-stage to-call-stage px-6 py-8', share.preview && 'pe-40'),
        )}
      >
        {/* Remote media container is always present so attachTrack() can append audio
            elements even on voice calls. For voice we hide it visually. */}
        <div
          ref={remoteContainerRef}
          className={cn(
            wantVideo
              ? 'absolute inset-0 flex items-center justify-center'
              : 'sr-only',
          )}
        />

        {wantVideo ? (
          <>
            {!hasRemoteVideo && (
              // Beside the operator's own picture where the stage is narrow
              // (under 40rem, whatever the window: the console floats too);
              // on a wider one the picture is clear of the middle.
              <div className="absolute inset-0 flex flex-col items-center justify-center text-center gap-3 pointer-events-none pl-3 pr-[clamp(0.75rem,calc((40rem-100%)*99),9.5rem)]">
                <div data-console="remote-face" className={cn(
                  'h-20 w-20 rounded-full flex items-center justify-center text-2xl font-semibold transition-all',
                  remoteSpeaking ? 'bg-success/35 ring-2 ring-success/60 scale-105' : 'bg-call-stage-muted',
                )}>
                  {remoteFaceNode}
                </div>
                <div className="text-sm text-call-stage-foreground/80">
                  {phase === 'waiting_for_visitor' && t('callCenter.console.waitingVisitorJoin')}
                  {phase === 'visitor_connected' && (visitorCameraOff
                    ? t('callCenter.console.visitorCameraOff')
                    : t('callCenter.console.waitingVisitorVideo'))}
                  {phase === 'visitor_away' && t('callCenter.console.visitorAway')}
                  {phase === 'visitor_disconnected' && t('callCenter.console.visitorLeft')}
                  {(phase === 'connecting' || phase === 'loading_sdk') && t('callCenter.console.establishing')}
                  {phase === 'reconnecting' && t('callCenter.console.reconnecting')}
                </div>
              </div>
            )}
            {visitorMuted && (
              <span role="status" data-console="visitor-muted" className="absolute start-3 top-3 inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2.5 py-1 text-xs text-white">
                <MicOff className="h-3.5 w-3.5" aria-hidden="true" />
                {t('callCenter.console.visitorMuted')}
              </span>
            )}
            <div className="absolute bottom-3 right-3 w-32 h-24 rounded-md overflow-hidden border border-call-stage-foreground/20 bg-call-stage shadow-lg">
              <video ref={localVideoRef} autoPlay muted playsInline
                className={cn('w-full h-full object-cover', !camOn && 'hidden')} />
              {!camOn && (
                <div className="w-full h-full flex items-center justify-center text-call-stage-foreground/45">
                  <VideoOff className="h-5 w-5" />
                </div>
              )}
            </div>
          </>
        ) : (
          // ── Voice-only professional layout ─────────────────────
          <div className="flex items-center gap-5">
            <div className="relative">
              <div data-console="remote-face" className={cn(
                'h-20 w-20 rounded-full flex items-center justify-center text-2xl font-semibold transition-all',
                'bg-gradient-to-br from-primary/30 to-success/20 ring-1 ring-call-stage-foreground/20',
                remoteSpeaking && 'ring-2 ring-success/80 shadow-[0_0_24px_-4px_rgba(16,185,129,0.55)]',
              )}>
                {remoteFaceNode}
              </div>
              {remoteSpeaking && (
                <>
                  <span className="absolute inset-0 rounded-full animate-ping bg-success/20 pointer-events-none" />
                  <span className="absolute -inset-1 rounded-full animate-ping bg-success/10 pointer-events-none [animation-delay:200ms]" />
                </>
              )}
              <span className={cn(
                'absolute -bottom-0.5 -right-0.5 h-4 w-4 rounded-full border-2 border-call-stage',
                phase === 'visitor_connected' ? 'bg-success'
                  : phase === 'waiting_for_visitor' || phase === 'visitor_away' ? 'bg-warning'
                  : phase === 'reconnecting' ? 'bg-warning animate-pulse'
                  : 'bg-call-stage-foreground/35',
              )} />
            </div>
            <div className="flex-1 min-w-0">
              <div dir="auto" className="text-base font-semibold truncate">
                {visitorName || remoteIdentities[0] || t('callCenter.console.visitor')}
              </div>
              <div className="text-xs text-call-stage-foreground/60 mt-0.5 flex items-center gap-2">
                {visitorMuted && <MicOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />}
                <span>{phase === 'visitor_connected'
                  ? (visitorMuted ? t('callCenter.console.visitorMuted')
                    : remoteSpeaking ? t('callCenter.console.speaking') : t('callCenter.console.onTheLine'))
                  : phase === 'waiting_for_visitor' ? t('callCenter.console.waitingVisitorJoin')
                  : phase === 'visitor_away' ? t('callCenter.console.visitorAway')
                  : phase === 'visitor_disconnected' ? t('callCenter.console.visitorLeft')
                  : phase === 'reconnecting' ? t('callCenter.console.reconnecting')
                  : (phase === 'connecting' || phase === 'loading_sdk') ? t('callCenter.console.establishing')
                  : phaseLabel}</span>
                {isLive && startedAt && <span className="text-call-stage-foreground/35">·</span>}
                {isLive && startedAt && <span className="tabular-nums font-mono text-call-stage-foreground/80">{fmtDur(duration)}</span>}
              </div>
              {/* Visitor speaking indicator bars */}
              <div className="mt-3 flex items-end gap-1 h-6">
                {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => (
                  <span
                    key={i}
                    className={cn(
                      'w-1.5 rounded-sm bg-success/70 transition-all duration-150',
                      remoteSpeaking ? '' : 'bg-call-stage-muted',
                    )}
                    style={{
                      height: remoteSpeaking
                        ? `${20 + Math.abs(Math.sin((Date.now() / 120) + i)) * 80}%`
                        : '20%',
                    }}
                  />
                ))}
              </div>
            </div>
          </div>
        )}

        {/* On the stage: under it, the controls of the small window would cover it. */}
        <OwnScreen share={share} className={cn('absolute w-32', wantVideo ? 'bottom-3 left-3' : 'end-3 top-3')} />

        {/* End/Status overlay */}
        {showEndedOverlay && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/75 p-6">
            <div className="max-w-sm rounded-md border border-call-stage-foreground/20 bg-call-stage/90 p-4 text-center space-y-3">
              <AlertTriangle className={cn('h-5 w-5 mx-auto',
                phase === 'backend_end_failed' || phase === 'reconnect_failed' || phase === 'token_expired' ? 'text-warning' : 'text-call-stage-foreground/80')} />
              <div className="text-sm font-medium">{phaseLabel}</div>
              {phase === 'elsewhere' || phase === 'handed_over'
                ? <div className="text-xs text-call-stage-foreground/80">{t(`callCenter.console.${phase === 'elsewhere' ? 'elsewhere' : 'handedOver'}`)}</div>
                : errorCode && <div className="text-xs text-call-stage-foreground/80">{humanError(errorCode)}</div>}
              <div className="flex flex-wrap justify-center gap-2">
                {phase === 'backend_end_failed' && (
                  <Button size="sm" variant="secondary" onClick={retryBackendEnd} disabled={endRetrying}>
                    {endRetrying ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1.5" /> : <RefreshCw className="h-3.5 w-3.5 me-1.5" />}
                    {t('callCenter.console.retryEnd')}
                  </Button>
                )}
                {phase === 'token_expired' && onReconnect && (
                  <Button size="sm" variant="secondary" onClick={handleReconnect} disabled={reconnecting}>
                    {reconnecting ? <Loader2 className="h-3.5 w-3.5 animate-spin me-1.5" /> : <RefreshCw className="h-3.5 w-3.5 me-1.5" />}
                    {t('callCenter.console.reconnect')}
                  </Button>
                )}
                {phase === 'reconnect_failed' && onReconnect && (
                  <Button size="sm" variant="secondary" onClick={handleReconnect} disabled={reconnecting}>
                    <RefreshCw className="h-3.5 w-3.5 me-1.5" /> {t('callCenter.console.tryAgain')}
                  </Button>
                )}
              </div>
            </div>
          </div>
        )}

        {/* Error overlay (pre-connect failures) */}
        {phase === 'error' && errorCode && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/70 p-6">
            <div className="max-w-sm rounded-md border border-destructive/50 bg-destructive/15 p-4 text-center">
              <AlertTriangle className="h-5 w-5 mx-auto text-destructive mb-2" />
              <div className="text-sm font-medium">{t('callCenter.console.cannotConnect')}</div>
              <div className="text-xs text-destructive-foreground/90 mt-1">{humanError(errorCode)}</div>
            </div>
          </div>
        )}
      </div>

      <ScreenShareLiveBar share={share} />

      {/* Local mic level bar */}
      <div className="px-4 pt-2 bg-call-stage/60">
        <div className="h-1 w-full rounded bg-call-stage-muted overflow-hidden">
          <div
            className={cn('h-full transition-[width] duration-75', micOn ? 'bg-success' : 'bg-call-stage-foreground/30')}
            style={{ width: `${Math.min(100, Math.round(localLevel * 140))}%` }}
          />
        </div>
        <div className="text-[10px] text-call-stage-foreground/45 mt-1 flex justify-between">
          <span>
            {t('callCenter.console.yourMic')}
            {micOn ? '' : ` (${t('callCenter.console.mutedSuffix')})`}
          </span>
          <span>{remoteSpeaking ? `🟢 ${t('callCenter.console.visitorSpeaking')}` : ''}</span>
        </div>
      </div>

      {isLive && (micNotice || camNotice) && (
        <div role="alert" className="space-y-1 bg-call-stage/60 px-4 pt-2 text-xs text-warning">
          {[micNotice, camNotice].map((code) => code && (
            <p key={code} className="flex items-start gap-1.5">
              <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
              {humanError(code)}
            </p>
          ))}
        </div>
      )}

      {visitorLate && (
        <p role="status" className="flex items-start gap-1.5 bg-call-stage/60 px-4 pt-2 text-xs text-warning">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('callCenter.console.visitorLate')}
        </p>
      )}

      {/* Controls — ONE toolbar for the whole call: media, recording,
          transfer and hang-up, in the order an operator reaches for them.
          Where the console is taller than its place (the desk's column, the
          floating window, a phone's page), the row stays at the bottom edge
          of what is in sight. */}
      <div data-console="controls" className="sticky bottom-0 z-10 flex items-center justify-center gap-x-1.5 gap-y-2 px-2 py-2.5 [&_button]:gap-0 [&_button]:px-2.5 bg-call-stage border-t border-call-stage-foreground/10 flex-wrap">
        <Button type="button" variant={micOn ? 'secondary' : 'destructive'} size="sm"
          onClick={toggleMic} disabled={!isLive}
          title={micOn ? t('callCenter.console.muteTitle') : t('callCenter.console.unmuteTitle')}>
          {micOn ? <Mic className="h-4 w-4" /> : <MicOff className="h-4 w-4" />}
          <span className="ms-1.5">{micOn ? t('callCenter.console.mute') : t('callCenter.console.unmute')}</span>
        </Button>
        <Button type="button" variant={camOn ? 'secondary' : 'outline'} size="sm"
          // The outline is a light button: here it is read on the dark stage.
          className={cn(!camOn && 'border-call-stage-foreground/30 bg-transparent text-call-stage-foreground hover:bg-call-stage-foreground/10 hover:text-call-stage-foreground')}
          onClick={toggleCam} disabled={!wantVideo || !isLive}
          title={wantVideo
            ? (camOn ? t('callCenter.console.cameraOffTitle') : t('callCenter.console.cameraOnTitle'))
            : t('callCenter.console.voiceOnlyTitle')}>
          {camOn ? <VideoIcon className="h-4 w-4" /> : <VideoOff className="h-4 w-4" />}
          <span className="ms-1.5">{camOn ? t('callCenter.console.cameraOn') : t('callCenter.console.cameraOff')}</span>
        </Button>
        {isLive && <ScreenShareControls share={share} look="toolbar" />}
        <Button type="button" variant="ghost" size="sm" onClick={() => setShowDevices((v) => !v)}>
          {showDevices ? <ChevronUp className="h-3.5 w-3.5 me-1" /> : <ChevronDown className="h-3.5 w-3.5 me-1" />}
          {t('callCenter.console.devices')}
        </Button>
        {toolbarSlot?.({ isLive, sharing: share.holder !== null })}
        <Button type="button" variant="destructive" size="sm" onClick={handleEnd}
          disabled={phase === 'ending' || phase === 'ended_by_operator'}>
          {phase === 'ending' ? <Loader2 className="h-4 w-4 animate-spin" /> : <PhoneOff className="h-4 w-4" />}
          <span className="ms-1.5">{t('callCenter.console.endCall')}</span>
        </Button>
      </div>

      {statusSlot && (
        <div className="px-4 py-2 bg-call-stage/75 border-t border-call-stage-foreground/10">{statusSlot}</div>
      )}

      {showDevices && (
        <div className="px-4 py-3 bg-call-stage/75 border-t border-call-stage-foreground/10 space-y-2 text-xs">
          {!deviceSwitchSupported && (
            <div className="text-[11px] text-warning/80">{t('callCenter.console.deviceSwitchUnsupported')}</div>
          )}
          {switchFailed && (
            <div role="alert" className="text-[11px] text-warning">{t('callCenter.console.deviceSwitchFailed')}</div>
          )}
          <div className="flex items-center gap-2">
            <label htmlFor={`${fieldId}-mic`} className="w-20 text-call-stage-foreground/60">{t('callCenter.console.micLabel')}</label>
            <select
              id={`${fieldId}-mic`}
              className="flex-1 min-w-0 bg-call-stage border border-call-stage-foreground/10 rounded px-2 py-1 disabled:opacity-50"
              value={selectedMic}
              disabled={!deviceSwitchSupported || !isLive}
              onChange={(e) => { void switchDevice('audioinput', e.target.value, selectedMic, setSelectedMic); }}
            >
              <option value="">{t('callCenter.console.defaultDevice')}</option>
              {micDevices.map((d) => (
                <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
              ))}
            </select>
          </div>
          {wantVideo && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${fieldId}-camera`} className="w-20 text-call-stage-foreground/60">{t('callCenter.console.cameraLabel')}</label>
              <select
                id={`${fieldId}-camera`}
                className="flex-1 min-w-0 bg-call-stage border border-call-stage-foreground/10 rounded px-2 py-1 disabled:opacity-50"
                value={selectedCam}
                disabled={!deviceSwitchSupported || !isLive}
                onChange={(e) => { void switchDevice('videoinput', e.target.value, selectedCam, setSelectedCam); }}
              >
                <option value="">{t('callCenter.console.defaultDevice')}</option>
                {camDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                ))}
              </select>
            </div>
          )}
          {speakerDevices.length > 0 && (
            <div className="flex items-center gap-2">
              <label htmlFor={`${fieldId}-speaker`} className="w-20 text-call-stage-foreground/60">{t('callCenter.console.speakerLabel')}</label>
              <select
                id={`${fieldId}-speaker`}
                className="flex-1 min-w-0 bg-call-stage border border-call-stage-foreground/10 rounded px-2 py-1 disabled:opacity-50"
                value={selectedSpeaker}
                disabled={!deviceSwitchSupported || !isLive}
                onChange={(e) => { void switchDevice('audiooutput', e.target.value, selectedSpeaker, setSelectedSpeaker); }}
              >
                <option value="">{t('callCenter.console.defaultDevice')}</option>
                {speakerDevices.map((d) => (
                  <option key={d.deviceId} value={d.deviceId}>{d.label}</option>
                ))}
              </select>
            </div>
          )}
          <div className="flex justify-end">
            <Button type="button" variant="ghost" size="sm" onClick={refreshDevices}>
              <RefreshCw className="h-3 w-3 me-1.5" /> {t('callCenter.console.refresh')}
            </Button>
          </div>
        </div>
      )}

      <div className="px-4 pb-3 bg-call-stage/60 text-[10px] text-call-stage-foreground/45">
        <button className="underline-offset-2 hover:underline" onClick={() => setShowDebug((v) => !v)}>
          {showDebug ? t('callCenter.console.hideDetails') : t('callCenter.console.showDetails')}
        </button>
        {showDebug && (
          <div className="mt-1 space-y-0.5">
            <div>{t('callCenter.console.provider')}: {activeConnect?.provider}</div>
            <div>{t('callCenter.console.room')}: {activeConnect?.room_id}</div>
            <div>{t('callCenter.console.stateLabel')}: {phaseLabel}</div>
            <div>{t('callCenter.console.qualityLabel')}: {qualityLabel}</div>
            {errorCode && <div>{t('callCenter.console.codeLabel')}: {errorCode}</div>}
          </div>
        )}
      </div>
    </div>
  );
}

export default OperatorMediaConsole;

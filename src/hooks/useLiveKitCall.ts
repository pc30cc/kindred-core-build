/**
 * Phase 8B - LiveKit room lifecycle hook (operator + widget surfaces).
 *
 * Responsibilities:
 *  - Connect/disconnect to a LiveKit room with a server-issued token
 *  - Surface participant join/leave + remote tracks
 *  - Local mic / camera publish controls
 *  - Reconnect handling via the SDK's built-in retry
 *
 * Strict rules:
 *  - Token + URL ALWAYS comes from backend (callsApi.token). Never minted here.
 *  - No hardcoded RTC URL. The hook accepts whatever the backend returns.
 *  - No provider branching - this assumes a LiveKit-compatible WS URL because
 *    the resolver has already chosen the effective provider server-side.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DisconnectReason,
  Room,
  RoomEvent,
  Track,
  VideoPresets,
  type VideoPreset,
  type RemoteParticipant,
  type RemoteTrack,
  type RemoteTrackPublication,
  type LocalTrackPublication,
  type LocalVideoTrack,
  type RemoteAudioTrack,
  type RemoteVideoTrack,
  type VideoCaptureOptions,
} from 'livekit-client';
import { computeCanSwitchCamera, enumerateCameras, type CameraDevice, type CameraFacing } from '@/features/calls/cameraFacing';
import { callRoomOptions, leaveWithPage, precaptureLocalMedia, publishPrecaptured } from '@/lib/livekit-tuning';
import { remoteDevices, type RemoteDevices } from '@/features/calls/remoteDevices';
import { trackRole } from '@/features/calls/trackSources';

/**
 * Client-side defensive re-normalization of the LiveKit ws_url.
 *
 * The backend already runs `normalizeClientWsUrl()` (see
 * server/services/calls/rtcResolver.ts) but if a stale frontend bundle
 * is paired with a stale backend, or an admin saves a malformed value
 * (`https://host/rtc/v1`, `wss://host/rtc/`), we still hand the SDK a
 * clean `wss://host[:port]` origin. LiveKit's JS SDK appends `/rtc`
 * and `/rtc/validate` itself; including any path here produces
 * `/rtc/v1/validate 404` symptoms in the operator network log.
 *
 * Returns the input unchanged when it cannot be parsed so the original
 * "Missing RTC ws_url" / SDK error surfaces with the bad value visible.
 */
function normalizeWsUrlForSdk(raw: string): string {
  if (!raw) return raw;
  const trimmed = String(raw).trim().replace(/\/+$/, '');
  if (!trimmed) return raw;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return raw;
  }
  let protocol = parsed.protocol;
  if (protocol === 'http:') protocol = 'ws:';
  else if (protocol === 'https:') protocol = 'wss:';
  if (protocol !== 'ws:' && protocol !== 'wss:') return raw;
  if (!parsed.host) return raw;
  return `${protocol}//${parsed.host}`;
}

export type CallConnState =
  | 'idle'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'disconnected'
  | 'failed';

/** Video quality preset selectable by operator UI / workspace default. */
export type CallVideoQuality = 'auto' | 'low' | 'medium' | 'high' | 'hd';

function presetForQuality(q: CallVideoQuality): VideoPreset {
  switch (q) {
    case 'low': return VideoPresets.h360;
    case 'medium': return VideoPresets.h540;
    case 'high': return VideoPresets.h720;
    case 'hd': return VideoPresets.h1080;
    case 'auto':
    default:
      return VideoPresets.h720;
  }
}

/** The camera track this participant has published, muted or not. */
function publishedCamera(room: Room): LocalVideoTrack | null {
  return (room.localParticipant.getTrackPublication(Track.Source.Camera)?.track as LocalVideoTrack | undefined) ?? null;
}

/**
 * Opens the published camera again, with new options or (none) as it was.
 * Everything that changes the camera mid-call goes through here:
 * setCameraEnabled(true, options) only unmutes a camera that is already
 * published and never reads the options. A camera turned off meanwhile is
 * closed again.
 */
async function reopenCamera(camera: LocalVideoTrack, options?: VideoCaptureOptions): Promise<void> {
  await camera.restartTrack(options);
  if (camera.isMuted) camera.mediaStreamTrack.stop();
}

/** Which way the open camera points; '' when the browser does not say. */
function facingOfTrack(camera: LocalVideoTrack, cameras: readonly CameraDevice[]): CameraFacing {
  const { facingMode, deviceId } = camera.mediaStreamTrack.getSettings();
  if (facingMode === 'user' || facingMode === 'environment') return facingMode;
  return (deviceId && cameras.find((c) => c.deviceId === deviceId)?.facing) || '';
}

export interface RemoteMediaEntry {
  participantSid: string;
  identity: string;
  /** LiveKit track objects — use track.attach(el) / track.detach(el). */
  audioTrack?: RemoteAudioTrack | null;
  /** Their camera, never the screen they show. */
  videoTrack?: RemoteVideoTrack | null;
  /** The screen they show in the call: not a camera, so never mirrored, turned or cut. */
  screenTrack?: RemoteVideoTrack | null;
  /** What their program says of itself in the room (whether it can show a screen, or share one). */
  attributes?: Readonly<Record<string, string>>;
  /** Diagnostics only — DO NOT use these to attach to <video> elements.
   *  Use audioTrack/videoTrack with the LiveKit attach/detach API instead. */
  audio?: MediaStreamTrack | null;
  video?: MediaStreamTrack | null;
  /** Whether their microphone and camera are on: a muted track is still here above. */
  devices?: RemoteDevices;
}

export type LiveKitDisconnectReason =
  | 'explicit_hangup'
  | 'server_call_ended'
  | 'visitor_left'
  | 'operator_left_conversation'
  | 'component_unmount_no_active_call'
  | 'conversation_switch_active_call'
  | 'app_shutdown';

export interface LiveKitDisconnectContext {
  activeCallSessionId?: string | null;
  activeCallConversationId?: string | null;
  currentConversationId?: string | null;
}

export interface UseLiveKitCallOptions {
  /** Whether to publish local microphone on connect. Default true. */
  publishMic?: boolean;
  /** Whether to publish local camera on connect. Default false (audio-first). */
  publishCamera?: boolean;
  /**
   * The call goes on without the camera when it cannot be opened (none on
   * this computer, in use by another app, refused): only the microphone may
   * fail the connect. A failed connect leaves the room, which ends a
   * colleague call for both (the webhook), so a video call from a computer
   * without a camera must still connect. Default false (the visitor call's
   * behaviour is unchanged).
   */
  cameraOptional?: boolean;
  /** Optional owner lifecycle diagnostics; does not affect media attach. */
  onRemoteParticipantSeen?: (info: { identity: string; source: 'participant_connected' | 'track_subscribed' | 'snapshot' }) => void;
  onRemoteParticipantDisconnected?: (info: { identity: string }) => void;
  onRemoteTrackSubscribed?: (info: { identity: string; kind: string; trackSid?: string }) => void;
  /** The server took this person out of the room (not a lost connection, nor the room closing). Stable: read once, when connecting. */
  onRemoved?: () => void;
}

export interface UseLiveKitCallApi {
  /** The room while the call is joined, null before and after: what a shared screen lives in (features/calls/useScreenShare). */
  room: Room | null;
  state: CallConnState;
  error: string | null;
  remote: RemoteMediaEntry[];
  localVideoTrack: LocalVideoTrack | null;
  micEnabled: boolean;
  cameraEnabled: boolean;
  /** Connect to a room. URL/token come from the backend token endpoint. */
  connect(input: {
    wsUrl: string;
    token: string;
    iceServers?: RTCIceServer[];
    iceTransportPolicy?: 'all' | 'relay';
  }): Promise<void>;
  disconnect(reason: LiveKitDisconnectReason, context?: LiveKitDisconnectContext): Promise<void>;
  toggleMic(): Promise<void>;
  toggleCamera(): Promise<void>;
  /** Microphone and camera off at once, without waiting: the call is on its way out. */
  stopSending(): void;
  /**
   * Flip between the front and the back camera. Resolves to the facing that
   * ended up published, or null when the device cannot switch at all.
   */
  switchCamera(): Promise<'user' | 'environment' | null>;
  /**
   * True only when this device has a front AND a back camera. Guard the
   * control on this — counting cameras puts a dead button on every laptop
   * with a second webcam.
   */
  canSwitchCamera: boolean;
  switchingCamera: boolean;
  /** Replace the published camera track with a new preset. Best-effort. */
  setVideoQuality(q: CallVideoQuality): Promise<void>;
  videoQuality: CallVideoQuality;
  /**
   * Play the call through this audio output (a `deviceId` from
   * enumerateDevices). Only where the browser can choose one (setSinkId);
   * resolves false otherwise or when the switch failed. Best-effort.
   */
  setAudioOutput(deviceId: string): Promise<boolean>;
}

export function useLiveKitCall(opts: UseLiveKitCallOptions = {}): UseLiveKitCallApi {
  const { publishMic = true, publishCamera = false, cameraOptional = false, onRemoteParticipantSeen, onRemoteParticipantDisconnected, onRemoteTrackSubscribed, onRemoved } = opts;
  const roomRef = useRef<Room | null>(null);
  // Re-entrancy guard. While a connect attempt is in flight OR a room is
  // already active, a second connect() call must NOT spin up a second Room
  // — that orphans the first one and the LiveKit server sees the leave as
  // CLIENT_REQUEST_LEAVE on the just-joined participant. This was the
  // primary cause of the "join then immediate leave" symptom.
  const connectingRef = useRef(false);
  const [joinedRoom, setJoinedRoom] = useState<Room | null>(null);
  const [state, setState] = useState<CallConnState>('idle');
  const [error, setError] = useState<string | null>(null);
  const [remote, setRemote] = useState<RemoteMediaEntry[]>([]);
  const [localVideoTrack, setLocalVideoTrack] = useState<LocalVideoTrack | null>(null);
  const [micEnabled, setMicEnabled] = useState(publishMic);
  const [cameraEnabled, setCameraEnabled] = useState(publishCamera);
  const [videoQuality, setVideoQualityState] = useState<CallVideoQuality>('auto');
  const videoQualityRef = useRef<CallVideoQuality>('auto');
  const [canSwitchCamera, setCanSwitchCamera] = useState(false);
  const [switchingCamera, setSwitchingCamera] = useState(false);
  const camerasRef = useRef<CameraDevice[]>([]);
  const facingRef = useRef<'user' | 'environment' | ''>('');
  const switchingRef = useRef(false);

  const refreshLocalVideo = useCallback(() => {
    const room = roomRef.current;
    if (!room) {
      setLocalVideoTrack(null);
      return;
    }
    let next: LocalVideoTrack | null = null;
    room.localParticipant.videoTrackPublications.forEach((pub: LocalTrackPublication) => {
      if (trackRole(pub) !== 'camera') return;
      const t = pub.track;
      if (t && (t as unknown as { mediaStreamTrack?: MediaStreamTrack }).mediaStreamTrack?.readyState === 'live') next = t as LocalVideoTrack;
    });
    setLocalVideoTrack(next);
  }, []);

  const refreshRemotes = useCallback(() => {
    const room = roomRef.current;
    if (!room) {
      setRemote([]);
      return;
    }
    const list: RemoteMediaEntry[] = [];
    room.remoteParticipants.forEach((p: RemoteParticipant) => {
      const entry: RemoteMediaEntry = {
        participantSid: p.sid,
        identity: p.identity,
        audioTrack: null,
        videoTrack: null,
        screenTrack: null,
        audio: null,
        video: null,
        devices: remoteDevices(p.trackPublications),
        attributes: p.attributes,
      };
      p.trackPublications.forEach((pub: RemoteTrackPublication) => {
        const t = pub.track as RemoteTrack | undefined;
        if (!t || !t.mediaStreamTrack) return;
        const role = trackRole(pub);
        if (role === 'microphone') {
          entry.audioTrack = t as RemoteAudioTrack;
          entry.audio = t.mediaStreamTrack;
        }
        if (role === 'camera') {
          entry.videoTrack = t as RemoteVideoTrack;
          entry.video = t.mediaStreamTrack;
        }
        if (role === 'screen') entry.screenTrack = t as RemoteVideoTrack;
      });
      list.push(entry);
    });
    setRemote(list);
  }, []);

  const wireRoom = useCallback((room: Room) => {
    room
      .on(RoomEvent.ParticipantConnected, (p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] ParticipantConnected', p.identity);
        onRemoteParticipantSeen?.({ identity: p.identity, source: 'participant_connected' });
        refreshRemotes();
      })
      .on(RoomEvent.ParticipantDisconnected, (p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] ParticipantDisconnected', p.identity);
        onRemoteParticipantDisconnected?.({ identity: p.identity });
        refreshRemotes();
      })
      .on(RoomEvent.TrackSubscribed, (track: RemoteTrack, _pub, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackSubscribed', track.kind, p.identity, track.sid);
        onRemoteParticipantSeen?.({ identity: p.identity, source: 'track_subscribed' });
        onRemoteTrackSubscribed?.({ identity: p.identity, kind: track.kind, trackSid: track.sid });
        refreshRemotes();
      })
      .on(RoomEvent.TrackUnsubscribed, (track: RemoteTrack, _pub, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackUnsubscribed', track.kind, p.identity, track.sid);
        refreshRemotes();
      })
      // CRITICAL: when LiveKit pauses/resumes a video track (network drop,
      // simulcast layer switch, sender mute) without unsubscribing, only
      // these events fire. Without re-emitting `remote`, the operator's
      // <video> keeps the now-stale MediaStreamTrack and shows the last
      // decoded frame as a freeze. Recompute snapshots on every change.
      .on(RoomEvent.TrackMuted, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackMuted', pub.kind, p.identity);
        refreshRemotes();
      })
      .on(RoomEvent.TrackUnmuted, (pub: RemoteTrackPublication, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackUnmuted', pub.kind, p.identity);
        refreshRemotes();
      })
      .on(RoomEvent.TrackStreamStateChanged, (pub: RemoteTrackPublication, streamState, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackStreamStateChanged', pub.kind, p.identity, streamState);
        refreshRemotes();
      })
      .on(RoomEvent.TrackSubscriptionStatusChanged, (pub: RemoteTrackPublication, status, p: RemoteParticipant) => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] TrackSubscriptionStatusChanged', pub.kind, p.identity, status);
        refreshRemotes();
      })
      // The other side switched a device on or off: what is shown of it follows.
      .on(RoomEvent.TrackPublished, () => refreshRemotes())
      .on(RoomEvent.TrackUnpublished, () => refreshRemotes())
      .on(RoomEvent.ParticipantAttributesChanged, () => refreshRemotes())
      // A screen that starts or ends here switches no microphone and no camera.
      .on(RoomEvent.LocalTrackPublished, (pub: LocalTrackPublication) => {
        const role = trackRole(pub);
        if (role === 'microphone') setMicEnabled(true);
        if (role === 'camera') { setCameraEnabled(true); refreshLocalVideo(); }
      })
      .on(RoomEvent.LocalTrackUnpublished, (pub: LocalTrackPublication) => {
        const role = trackRole(pub);
        if (role === 'microphone') setMicEnabled(false);
        if (role === 'camera') { setCameraEnabled(false); refreshLocalVideo(); }
      })
      .on(RoomEvent.Reconnecting, () => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] Reconnecting');
        setState('reconnecting');
      })
      .on(RoomEvent.Reconnected, () => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] Reconnected');
        setState('connected');
        // Re-attach: simulcast/SFU may hand us new track refs after
        // re-subscribe. Force the consumer to rebuild srcObject.
        refreshRemotes();
      })
      .on(RoomEvent.Disconnected, () => {
        // eslint-disable-next-line no-console
        console.debug('[livekit] Disconnected');
        setState('disconnected');
        setJoinedRoom((now) => (now === room ? null : now));
        refreshRemotes();
      });
    // Capture LiveKit's own disconnect reason in addition to the basic
    // event. Helps distinguish CLIENT_INITIATED (we called disconnect) vs
    // server/peer-driven leaves.
    room.on(RoomEvent.Disconnected, (reason?: unknown) => {
      // eslint-disable-next-line no-console
      console.warn('[livekit] room emitted Disconnected', { reason });
      if (onRemoved && reason === DisconnectReason.PARTICIPANT_REMOVED) onRemoved();
    });
  }, [refreshRemotes, refreshLocalVideo, onRemoteParticipantSeen, onRemoteParticipantDisconnected, onRemoteTrackSubscribed, onRemoved]);

  const connect = useCallback(async (input: {
    wsUrl: string;
    token: string;
    iceServers?: RTCIceServer[];
    iceTransportPolicy?: 'all' | 'relay';
  }) => {
    if (!input.wsUrl) throw new Error('Missing RTC ws_url from backend resolver');
    // Belt-and-suspenders: re-normalize on the client so a stale bundle
    // paired with a misconfigured backend cannot poison the SDK with a
    // path-bearing URL like `wss://host/rtc/v1`.
    const wsUrl = normalizeWsUrlForSdk(input.wsUrl);
    if (wsUrl !== input.wsUrl) {
      // Visible in the operator console so the misconfig is obvious
      // without needing the diagnostics endpoint.
      console.warn(
        '[livekit] ws_url normalized client-side:',
        input.wsUrl, '→', wsUrl,
      );
    }
    // Idempotency: if a room is already live or a connect is mid-flight,
    // skip silently. The caller (SidebarCallCard) already drives lifecycle
    // via surface.phase — re-entrant calls are bugs we want to swallow,
    // not errors we want to surface.
    if (connectingRef.current || roomRef.current) {
      return;
    }
    connectingRef.current = true;
    setError(null);
    setState('connecting');
    const room = new Room(callRoomOptions());
    leaveWithPage(room);
    // Open the devices now, while the room connects (one prompt, no wait for
    // the handshake). Whatever is not published is stopped on every exit.
    const capturePreset = presetForQuality(videoQualityRef.current);
    const precaptured = precaptureLocalMedia(room, {
      audio: publishMic,
      video: publishCamera ? { resolution: capturePreset.resolution } : false,
    });
    // Apply ICE config via the connect-time options (LiveKit forwards this
    // to the underlying RTCPeerConnection). Falls back to defaults when the
    // backend resolver returned no TURN config.
    const connectOptions = input.iceServers
      ? {
          rtcConfig: {
            iceServers: input.iceServers,
            iceTransportPolicy: (input.iceTransportPolicy ?? 'all') as RTCIceTransportPolicy,
          },
        }
      : undefined;
    roomRef.current = room;
    wireRoom(room);
    // disconnect() lets go of the room, which ends this connect wherever it
    // is: a device the browser allows after that is closed, not published or
    // asked for again.
    const over = () => roomRef.current !== room;
    try {
      // eslint-disable-next-line no-console
      console.debug('[livekit] room.connect() →', wsUrl);
      await room.connect(wsUrl, input.token, connectOptions);
      // Race guard: if someone called disconnect() while we were awaiting
      // the WS handshake, roomRef was cleared. The Room we just joined is
      // now orphaned — tear it down immediately or LiveKit will mark it
      // CLIENT_REQUEST_LEAVE on its own timeout. This is the precise
      // disconnect path that produced the operator's premature leave.
      if (over()) {
        precaptured.dispose();
        try { await room.disconnect(); } catch { /* ignore */ }
        return;
      }
      // The browser's prompt can take seconds on a first call.
      await precaptured.ready;
      if (over()) {
        precaptured.dispose();
        return;
      }
      // Mic and camera publish together. A device the early capture could not
      // open falls back to the original call, which fails (or prompts) the
      // way it always did.
      await Promise.all([
        publishMic
          ? (async () => {
              const pub = await publishPrecaptured(room, precaptured, 'audio', Track.Source.Microphone);
              if (!pub && !over()) await room.localParticipant.setMicrophoneEnabled(true);
              setMicEnabled(true);
            })()
          : setMicEnabled(false),
        publishCamera
          ? (async () => {
              try {
                const pub = await publishPrecaptured(room, precaptured, 'video', Track.Source.Camera);
                if (!pub && !over()) {
                  const preset = presetForQuality(videoQualityRef.current);
                  await room.localParticipant.setCameraEnabled(true, { resolution: preset.resolution });
                }
                setCameraEnabled(true);
                refreshLocalVideo();
              } catch (camErr) {
                if (!cameraOptional) throw camErr;
                console.warn('[livekit] camera unavailable; the call goes on without it', camErr);
                setCameraEnabled(false);
                refreshLocalVideo();
              }
            })()
          : setCameraEnabled(false),
      ]);
      precaptured.dispose();
      // Re-check after the (potentially long) device-publish phase too —
      // device prompts can take seconds on first call.
      if (over()) {
        try { await room.disconnect(); } catch { /* ignore */ }
        return;
      }
      setState('connected');
      setJoinedRoom(room);
      refreshRemotes();
    } catch (e: unknown) {
      precaptured.dispose();
      if (!over()) {
        setError((e as { message?: string } | null)?.message || 'Failed to connect');
        setState('failed');
      }
      try { await room.disconnect(); } catch { /* ignore */ }
      // Only clear the ref if we still own it. If disconnect() already
      // cleared and replaced it (unlikely but defensive), don't stomp.
      if (roomRef.current === room) roomRef.current = null;
      throw e;
    } finally {
      connectingRef.current = false;
    }
  }, [publishMic, publishCamera, cameraOptional, wireRoom, refreshRemotes, refreshLocalVideo]);

  const disconnect = useCallback(async (reason: LiveKitDisconnectReason, context: LiveKitDisconnectContext = {}) => {
    const room = roomRef.current;
    if (!room) {
      // eslint-disable-next-line no-console
      console.warn('[livekit] disconnect requested', {
        reason,
        activeCallSessionId: context.activeCallSessionId ?? null,
        activeCallConversationId: context.activeCallConversationId ?? null,
        currentConversationId: context.currentConversationId ?? null,
        stack: new Error('disconnect-trace').stack,
      });
      return;
    }
    // Forensic: every operator-side disconnect must be traceable. The
    // operator freeze bug had multiple candidate triggers (conversation
    // switch, unmount, race after toggle). Logging the stack pinpoints
    // the exact React effect/handler that pulled the room down.
    // eslint-disable-next-line no-console
    console.warn('[livekit] disconnect requested', {
      reason,
      activeCallSessionId: context.activeCallSessionId ?? null,
      activeCallConversationId: context.activeCallConversationId ?? null,
      currentConversationId: context.currentConversationId ?? null,
      stack: new Error('disconnect-trace').stack,
    });
    // Clear the ref BEFORE awaiting so any concurrent disconnect/connect
    // call sees a clean slate and does not double-fire. A connect still on
    // its way ends by itself; the next call does not wait for it.
    roomRef.current = null;
    connectingRef.current = false;
    setJoinedRoom(null);
    try { await room.disconnect(); } catch { /* ignore */ }
    setRemote([]);
    setLocalVideoTrack(null);
    setState('disconnected');
  }, []);

  const toggleMic = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !room.localParticipant.isMicrophoneEnabled;
    await room.localParticipant.setMicrophoneEnabled(next);
    setMicEnabled(next);
  }, []);

  const toggleCamera = useCallback(async () => {
    const room = roomRef.current;
    if (!room) return;
    const next = !room.localParticipant.isCameraEnabled;
    if (next) {
      const preset = presetForQuality(videoQualityRef.current);
      await room.localParticipant.setCameraEnabled(true, {
        resolution: preset.resolution,
      });
    } else {
      await room.localParticipant.setCameraEnabled(false);
    }
    setCameraEnabled(next);
    refreshLocalVideo();
  }, [refreshLocalVideo]);

  const stopSending = useCallback(() => {
    const lp = roomRef.current?.localParticipant;
    if (!lp) return;
    void lp.setMicrophoneEnabled(false).catch(() => undefined);
    void lp.setCameraEnabled(false).catch(() => undefined);
    setMicEnabled(false);
    setCameraEnabled(false);
  }, []);

  /**
   * Re-read the camera list. Labels and capabilities only become available
   * once camera permission has been granted, so this has to run again after
   * the camera is actually publishing, not just on mount.
   */
  const refreshCameras = useCallback(async () => {
    const cams = await enumerateCameras();
    camerasRef.current = cams;
    setCanSwitchCamera(computeCanSwitchCamera(cams));
  }, []);

  /**
   * Flip to the other side. The camera track is restarted in place, so the
   * room is never renegotiated and the call stays up across a switch.
   */
  const switchCamera = useCallback(async (): Promise<'user' | 'environment' | null> => {
    const room = roomRef.current;
    if (!room) return null;
    // The button is hidden without a front/back pair, but enumeration can
    // land after a render and the hook is a public API, so refuse here too.
    // Failing silently beats tearing down a live camera track for a switch
    // that cannot succeed.
    if (!computeCanSwitchCamera(camerasRef.current)) return null;
    if (switchingRef.current) return facingRef.current || null;
    if (!room.localParticipant.isCameraEnabled) return facingRef.current || null;

    const camera = publishedCamera(room);
    if (!camera) return facingRef.current || null;

    switchingRef.current = true;
    setSwitchingCamera(true);
    const lp = room.localParticipant;
    const current = facingRef.current || facingOfTrack(camera, camerasRef.current) || 'user';
    const next: 'user' | 'environment' = current === 'environment' ? 'user' : 'environment';
    const preset = presetForQuality(videoQualityRef.current);

    // Nothing opens once the call is over. A browser that takes `facingMode`
    // as a hint may answer with the camera it had: that is no switch.
    const switchTo = async (constraints: MediaTrackConstraints) => {
      if (roomRef.current !== room) throw new Error('call_over');
      await reopenCamera(camera, { resolution: preset.resolution, ...constraints } as VideoCaptureOptions);
      const facing = facingOfTrack(camera, camerasRef.current);
      if (facing && facing !== next) throw new Error('same_camera');
    };

    try {
      try {
        await switchTo({ facingMode: { exact: next } });
      } catch {
        // `exact` is rejected by browsers that only honour facingMode as a
        // hint; fall back to the hint, then to the device id outright.
        try {
          await switchTo({ facingMode: next });
        } catch {
          const target = camerasRef.current.find((c) => c.facing === next);
          if (!target?.deviceId) throw new Error('no_camera_for_facing');
          await switchTo({ deviceId: { exact: target.deviceId } });
        }
      }
      if (roomRef.current !== room) return null;
      facingRef.current = next;
      setCameraEnabled(!!lp.isCameraEnabled);
      refreshLocalVideo();
      void refreshCameras();
      return next;
    } catch {
      if (roomRef.current !== room) return null;
      // A restart stops the camera first, so the original one is opened
      // again; if that fails too, the camera is off, and its button opens it.
      try {
        await reopenCamera(camera);
      } catch {
        await lp.setCameraEnabled(false).catch(() => undefined);
      }
      if (roomRef.current !== room) return null;
      setCameraEnabled(!!lp.isCameraEnabled);
      refreshLocalVideo();
      return facingRef.current || null;
    } finally {
      switchingRef.current = false;
      setSwitchingCamera(false);
    }
  }, [refreshLocalVideo, refreshCameras]);

  // Enumerate once the call is up, and again whenever the camera starts
  // publishing — that is the point at which the browser reveals labels and
  // capabilities, and therefore the point at which we can answer whether
  // this device has a back camera at all.
  useEffect(() => {
    if (state !== 'connected') {
      facingRef.current = '';
      camerasRef.current = [];
      setCanSwitchCamera(false);
      return;
    }
    void refreshCameras();
  }, [state, cameraEnabled, refreshCameras]);

  const setVideoQuality = useCallback(async (q: CallVideoQuality) => {
    videoQualityRef.current = q;
    setVideoQualityState(q);
    const room = roomRef.current;
    if (!room) return;
    if (!room.localParticipant.isCameraEnabled) return;
    const camera = publishedCamera(room);
    // A switch under way opens its camera itself.
    if (!camera || switchingRef.current) return;
    const preset = presetForQuality(q);
    // Best-effort: we do not block on errors — the call must keep flowing
    // even if a layer change fails. The camera in use is opened again with
    // the new resolution (the same device: after a switch it is not the
    // browser's default one), or as it was when that is refused.
    const { deviceId } = camera.mediaStreamTrack.getSettings();
    try {
      await reopenCamera(camera, { resolution: preset.resolution, ...(deviceId ? { deviceId } : {}) });
    } catch (err) {
      // eslint-disable-next-line no-console
      console.warn('[livekit] setVideoQuality failed', err);
      if (roomRef.current !== room) return;
      try {
        await reopenCamera(camera);
      } catch {
        await room.localParticipant.setCameraEnabled(false).catch(() => undefined);
        if (roomRef.current === room) setCameraEnabled(false);
      }
    } finally {
      refreshLocalVideo();
    }
  }, [refreshLocalVideo]);

  const setAudioOutput = useCallback(async (deviceId: string): Promise<boolean> => {
    const room = roomRef.current;
    if (!room) return false;
    if (typeof HTMLMediaElement === 'undefined' || !('setSinkId' in HTMLMediaElement.prototype)) return false;
    try {
      return await room.switchActiveDevice('audiooutput', deviceId);
    } catch (err) {
      console.warn('[livekit] setAudioOutput failed', err);
      return false;
    }
  }, []);

  // Cleanup on unmount. Do not blindly disconnect an active room here: the
  // operator call surface can temporarily unmount during inbox/sidebar data
  // refreshes. Intentional leaves must go through `disconnect(reason, ctx)`
  // from the owning component so the console always shows who requested it.
  useEffect(() => {
    return () => {
      const room = roomRef.current;
      if (room) {
        // eslint-disable-next-line no-console
        console.warn('[livekit] hook unmounted with active room; preserving connection for owner-managed shutdown', {
          stack: new Error('unmount-trace').stack,
        });
      }
    };
  }, []);

  // Periodic safety refresh while connected. Some SFU paths swap the
  // underlying MediaStreamTrack (simulcast layer change, ICE restart)
  // without firing a full TrackSubscribed/Unsubscribed cycle — the only
  // signal is `pub.track.mediaStreamTrack` returning a new identity. A
  // 1Hz recompute keeps the consumer in sync without leaning on render
  // timing. Cheap (one Map walk per second) and gated to active calls.
  useEffect(() => {
    if (state !== 'connected' && state !== 'reconnecting') return;
    const id = setInterval(() => refreshRemotes(), 1000);
    return () => clearInterval(id);
  }, [state, refreshRemotes]);

  return {
    room: joinedRoom, state, error, remote, localVideoTrack, micEnabled, cameraEnabled,
    connect, disconnect, toggleMic, toggleCamera, stopSending, switchCamera,
    canSwitchCamera, switchingCamera, setVideoQuality, videoQuality,
    setAudioOutput,
  };
}
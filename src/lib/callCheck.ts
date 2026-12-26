/**
 * One route of the call check (server/routes/callCheck.ts): a phone calls
 * itself. Side A sends a moving picture and a tone into a throwaway LiveKit
 * room, side B receives them, both over the route being tried, so the
 * network's way out and its way back are both used, as in a real call.
 */
import type { Room as LiveKitRoom } from 'livekit-client';
import { API_BASE } from './apiBase';
import { loadLiveKitClient } from './livekit-loader';

export type CheckRoute = 'direct' | 'own' | 'cf-udp' | 'cf-tls' | 'cf-tcp';

export interface RouteResult {
  route: CheckRoute;
  ok: boolean;
  /** How long media was watched for. */
  seconds: number;
  /** From pressing connect to the first picture data; null if none came. */
  connect_ms: number | null;
  longest_gap_ms: number;
  video_bytes: number;
  audio_bytes: number;
  reconnects: number;
  /** As the browser reports it, e.g. "relay/tls"; null when unknown. */
  transport: string | null;
  error: string | null;
}

/** Longer than the filters seen in Iran need to act: they cut within seconds. */
export const WATCH_SECONDS = 40;
const CONNECT_TIMEOUT_MS = 20_000;
const SAMPLE_MS = 500;
/** A silence longer than this is one a person hears. */
const MAX_GAP_MS = 4_000;
/** Less than this over the whole watch is no usable picture. */
const MIN_VIDEO_BYTES_PER_SECOND = 5_000;

export async function callCheckPost<T>(path: string, body: Record<string, unknown>): Promise<T> {
  const res = await fetch(`${API_BASE}/api/call-check/${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const answer = await res.json().catch(() => ({})) as T & { error?: string };
  if (!res.ok) throw new Error(answer.error || `HTTP ${res.status}`);
  return answer;
}

/** Whether what arrived was a call a person could have used. */
export function routeWorked(r: Omit<RouteResult, 'ok'>): boolean {
  return r.error === null && r.connect_ms !== null && r.audio_bytes > 0 &&
    r.longest_gap_ms <= MAX_GAP_MS && r.video_bytes >= MIN_VIDEO_BYTES_PER_SECOND * r.seconds;
}

/** A picture that keeps changing (a still one costs no bytes) and a tone. Make it inside a tap: iOS needs one for sound. */
export function makeTestMedia(): { video: MediaStreamTrack; audio: MediaStreamTrack; stop(): void } {
  const canvas = document.createElement('canvas');
  canvas.width = 480;
  canvas.height = 360;
  const g = canvas.getContext('2d')!;
  const draw = () => {
    for (let x = 0; x < 480; x += 24) {
      for (let y = 0; y < 360; y += 24) {
        g.fillStyle = `hsl(${Math.random() * 360} 70% 50%)`;
        g.fillRect(x, y, 24, 24);
      }
    }
  };
  draw();
  const timer = setInterval(draw, 100);
  const video = canvas.captureStream(10).getVideoTracks()[0];
  const context = new AudioContext();
  void context.resume();
  const tone = context.createOscillator();
  const out = context.createMediaStreamDestination();
  tone.connect(out);
  tone.start();
  const audio = out.stream.getAudioTracks()[0];
  return {
    video,
    audio,
    stop() {
      clearInterval(timer);
      video.stop();
      audio.stop();
      tone.stop();
      void context.close();
    },
  };
}

interface Start {
  ws_url: string;
  tokens: [string, string];
  turn: { urls: string[]; username: string | null; credential: string | null };
  ice_policy: RTCIceTransportPolicy;
}

type StatRow = Record<string, unknown> & { type?: string };

function transportOf(report: RTCStatsReport): string | null {
  const rows = new Map<string, StatRow>();
  report.forEach((row: StatRow, id: string) => rows.set(id, row));
  for (const row of rows.values()) {
    if (row.type !== 'candidate-pair' || row.state !== 'succeeded' || row.nominated === false) continue;
    const local = rows.get(String(row.localCandidateId));
    if (local) return `${local.candidateType ?? '?'}/${local.relayProtocol ?? local.protocol ?? '?'}`.slice(0, 40);
  }
  return null;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function checkRoute(
  link: string,
  route: CheckRoute,
  media: { video: MediaStreamTrack; audio: MediaStreamTrack },
  onSecond?: (seconds: number) => void,
): Promise<RouteResult> {
  const result: Omit<RouteResult, 'ok'> = {
    route, seconds: 0, connect_ms: null, longest_gap_ms: 0, video_bytes: 0, audio_bytes: 0, reconnects: 0, transport: null, error: null,
  };
  const rooms: LiveKitRoom[] = [];
  try {
    const start = await callCheckPost<Start>('start', { t: link, route });
    const lk = await loadLiveKitClient();
    const connectOptions = {
      autoSubscribe: true,
      rtcConfig: {
        iceTransportPolicy: start.ice_policy,
        ...(start.turn.urls.length > 0
          ? { iceServers: [{ urls: start.turn.urls, username: start.turn.username ?? undefined, credential: start.turn.credential ?? undefined }] }
          : {}),
      },
    };
    const [a, b] = [0, 1].map(() => new lk.Room({ adaptiveStream: false, dynacast: false, stopLocalTrackOnUnpublish: false }));
    rooms.push(a, b);
    for (const room of rooms) {
      room.on(lk.RoomEvent.Reconnecting, () => { result.reconnects += 1; });
      room.on(lk.RoomEvent.Disconnected, () => { result.error ??= 'disconnected'; });
    }
    const began = Date.now();
    const joined = (async () => {
      await b.connect(start.ws_url, start.tokens[1], connectOptions);
      await a.connect(start.ws_url, start.tokens[0], connectOptions);
      await a.localParticipant.publishTrack(media.audio, { source: lk.Track.Source.Microphone, dtx: false });
      await a.localParticipant.publishTrack(media.video, { source: lk.Track.Source.Camera, simulcast: false });
    })();
    joined.catch(() => { /* read below, unless the time ran out first */ });
    await Promise.race([joined, wait(CONNECT_TIMEOUT_MS).then(() => { throw new Error('connect_timeout'); })]);

    // Counted by what each sample adds: a track replaced after a reconnect starts from zero again.
    let before = { video: 0, audio: 0 };
    let lastArrival = Date.now();
    let watchFrom: number | null = null;
    while (result.error === null) {
      const now = Date.now();
      if (watchFrom === null && now - began > CONNECT_TIMEOUT_MS) throw new Error('no_media');
      if (watchFrom !== null && now - watchFrom >= WATCH_SECONDS * 1000) break;
      await wait(SAMPLE_MS);
      const seen = { video: 0, audio: 0 };
      for (const remote of b.remoteParticipants.values()) {
        for (const pub of remote.trackPublications.values()) {
          const report = await pub.track?.getRTCStatsReport();
          report?.forEach((row: StatRow) => {
            if (row.type === 'inbound-rtp' && (row.kind === 'video' || row.kind === 'audio')) seen[row.kind] += Number(row.bytesReceived) || 0;
          });
          if (report) result.transport = transportOf(report) ?? result.transport;
        }
      }
      const at = Date.now();
      const added = (kind: 'video' | 'audio') => (seen[kind] >= before[kind] ? seen[kind] - before[kind] : seen[kind]);
      if (added('video') > 0) {
        if (watchFrom === null) {
          watchFrom = at;
          result.connect_ms = at - began;
        }
        lastArrival = at;
      }
      result.video_bytes += added('video');
      result.audio_bytes += added('audio');
      before = seen;
      if (watchFrom !== null) {
        result.longest_gap_ms = Math.max(result.longest_gap_ms, at - lastArrival);
        result.seconds = Math.round((at - watchFrom) / 1000);
        onSecond?.(result.seconds);
      }
    }
  } catch (err) {
    result.error ??= (err instanceof Error ? err.message : String(err)).slice(0, 200);
  } finally {
    const error = result.error;
    await Promise.all(rooms.map((room) => room.disconnect(false).catch(() => undefined)));
    result.error = error;
  }
  return { ...result, ok: routeWorked(result) };
}

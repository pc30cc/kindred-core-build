/**
 * Shared LiveKit video / audio attach surface used by both the sidebar
 * call card and the floating operator call window.
 *
 * Carries the production-tested behavior from SidebarCallCard:
 *   - track.attach(el) / track.detach(el) (NEVER manual MediaStream)
 *   - separate <audio> element so video-only mute/stall cannot tear
 *     down audio
 *   - 1Hz freeze watchdog that detach+attach on currentTime stagnation
 *   - per-element diagnostic events (timeupdate / stalled / waiting)
 *   - central real-world orientation correction on every camera video
 */
import { useEffect, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react';
import type { LocalVideoTrack, RemoteAudioTrack, RemoteVideoTrack } from 'livekit-client';
import { Loader2, MicOff, VideoOff, WifiOff } from 'lucide-react';
import type { useLiveKitCall } from '@/hooks/useLiveKitCall';
import {
  CALL_VIDEO_ORIENTATION_CORRECTION_MODE,
  CALL_VIDEO_STYLE,
  isCallOrientationDebugEnabled,
  logCallVideoOrientation,
} from './videoOrientation';
import { applyVideoOrientationClass } from './videoOrientation';
import { cn } from '@/lib/utils';
import { useTranslation } from '@/i18n';
import { OperatorSilhouette } from '@/components/ui/avatar-glyphs';
import { useDeviceOff } from './remoteDevices';

type Remote = ReturnType<typeof useLiveKitCall>['remote'];

interface VideoStageProps {
  remote: Remote;
  /** Visual size variant. Floating window uses `large`. */
  size?: 'small' | 'large';
  debugOrientation?: boolean;
  /** Whose picture it is, while their camera is off (a colleague's photo); the person silhouette without one. */
  face?: ReactNode;
}

/** The other side's microphone is off: they are not lost, only muted. `quiet` is drawn while it is on. */
function RemoteMuted({ entry, className, quiet = null }: { entry?: Remote[number]; className?: string; quiet?: ReactNode }) {
  const { t } = useTranslation();
  if (!useDeviceOff(entry?.devices?.mic ?? 'unknown')) return <>{quiet}</>;
  return (
    <span role="status" data-remote-muted className={cn('inline-flex items-center gap-1.5 rounded-full bg-call-stage/80 px-2.5 py-1 text-[11px] font-medium text-call-stage-foreground', className)}>
      <MicOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {t('inbox.callSurface.remoteMuted' as never)}
    </span>
  );
}

/** What covers the picture when there is none: the camera that is off, or a line that is not there yet. */
function NoPicture({ entry, face, pausedLabel }: { entry: Remote[number]; face?: ReactNode; pausedLabel: string }) {
  const { t } = useTranslation();
  const cam = entry.devices?.cam ?? 'unknown';
  const off = useDeviceOff(cam);
  // Still opening: whoever has a face to show shows it meanwhile.
  if (off || (face && cam === 'none')) {
    return (
      <div data-remote-camera={off ? 'off' : 'opening'} className="absolute inset-0 z-[2] flex flex-col items-center justify-center gap-2 bg-call-stage text-call-stage-foreground/80">
        {face ?? (
          <span className="flex h-16 w-16 items-center justify-center rounded-full bg-call-stage-foreground/10 text-call-stage-foreground/70">
            <OperatorSilhouette />
          </span>
        )}
        {off && (
          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium">
            <VideoOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
            {t('inbox.callSurface.remoteCameraOff' as never)}
          </span>
        )}
      </div>
    );
  }
  if (entry.videoTrack) return null;
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1.5 bg-call-stage/70 text-call-stage-foreground/80">
      <WifiOff className="w-5 h-5" aria-hidden="true" />
      <span className="text-[11px] font-medium">{pausedLabel}</span>
    </div>
  );
}

function OrientationDebugOverlay({ role, videoRef }: { role: string; videoRef: RefObject<HTMLVideoElement> }) {
  if (!isCallOrientationDebugEnabled()) return null;
  const computed = videoRef.current ? window.getComputedStyle(videoRef.current).transform : 'pending';
  return (
    <div className="pointer-events-none absolute inset-0 z-30 text-call-stage-foreground">
      <div className="absolute left-2 top-1/2 -translate-y-1/2 rounded bg-call-stage/70 px-2 py-1 text-[10px] font-bold">LEFT</div>
      <div className="absolute right-2 top-1/2 -translate-y-1/2 rounded bg-call-stage/70 px-2 py-1 text-[10px] font-bold">RIGHT</div>
      <div className="absolute left-2 top-2 max-w-[calc(100%-16px)] rounded bg-call-stage/80 px-2 py-1 text-[10px] leading-tight">
        <div className="font-bold">REAL ORIENTATION TEST</div>
        <div>{role} · {CALL_VIDEO_ORIENTATION_CORRECTION_MODE}</div>
        <div className="truncate">computed: {computed}</div>
      </div>
    </div>
  );
}

export function VideoCallStage({ remote, size = 'small', face }: VideoStageProps) {
  const { t } = useTranslation();
  // The locale files store this under `inbox` as a flat dotted key; a miss
  // falls back to English rather than printing the key path.
  const videoPausedKey = 'inbox.callSurface.videoPaused';
  const videoPausedRaw = (t as unknown as (k: string) => string)(videoPausedKey);
  const videoPausedLabel = videoPausedRaw === videoPausedKey
    ? 'Video paused / reconnecting…'
    : videoPausedRaw;
  const videoRefs = useRef<Record<string, HTMLVideoElement | null>>({});
  const attachedTrackRef = useRef<Record<string, RemoteVideoTrack | null>>({});
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const attachedAudioRef = useRef<Record<string, RemoteAudioTrack | null>>({});
  const blurBgRefs = useRef<Record<string, HTMLVideoElement | null>>({});

  // Video attach / detach.
  useLayoutEffect(() => {
    for (const r of remote) {
      const el = videoRefs.current[r.participantSid];
      if (!el) continue;
      const prev = attachedTrackRef.current[r.participantSid] || null;
      const next = r.videoTrack || null;
      if (prev === next) continue;
      if (prev) {
        try { prev.detach(el); } catch { /* ignore */ }
        try { el.srcObject = null; } catch { /* ignore */ }
      }
      if (next) {
        try { next.attach(el); } catch { /* ignore */ }
        logCallVideoOrientation('operator-remote', el);
        applyVideoOrientationClass(el, 'operator-remote', 'call-video');
        const bg = blurBgRefs.current[r.participantSid];
        if (bg) { try { next.attach(bg); } catch { /* ignore */ } }
        const p = el.play();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => {});
        }
      }
      attachedTrackRef.current[r.participantSid] = next;
    }
    const liveSids = new Set(remote.map((r) => r.participantSid));
    for (const sid of Object.keys(attachedTrackRef.current)) {
      if (liveSids.has(sid)) continue;
      const tr = attachedTrackRef.current[sid];
      const el = videoRefs.current[sid];
      if (tr && el) {
        try { tr.detach(el); } catch { /* ignore */ }
        try { el.srcObject = null; } catch { /* ignore */ }
      }
      const bg = blurBgRefs.current[sid];
      if (tr && bg) { try { tr.detach(bg); } catch { /* ignore */ } }
      attachedTrackRef.current[sid] = null;
      delete attachedTrackRef.current[sid];
    }
  }, [remote]);

  // Freeze watchdog — SDK-level reattach without disconnecting the room.
  useEffect(() => {
    if (remote.length === 0) return;
    const lastTimes: Record<string, { t: number; at: number }> = {};
    const id = setInterval(() => {
      for (const r of remote) {
        const el = videoRefs.current[r.participantSid];
        const tr = r.videoTrack;
        // A camera that is off sends nothing: there is nothing to attach again.
        if (!el || !tr || r.devices?.cam === 'off') { delete lastTimes[r.participantSid]; continue; }
        const ms = (tr as unknown as { mediaStreamTrack?: MediaStreamTrack }).mediaStreamTrack;
        if (!ms || ms.readyState !== 'live') continue;
        const now = Date.now();
        const prev = lastTimes[r.participantSid];
        const ct = el.currentTime;
        if (!prev) { lastTimes[r.participantSid] = { t: ct, at: now }; continue; }
        if (ct > prev.t + 0.05) {
          lastTimes[r.participantSid] = { t: ct, at: now };
          continue;
        }
        if (now - prev.at >= 3000) {
          // eslint-disable-next-line no-console
          console.warn('[livekit] remote video watchdog reattach', r.participantSid);
          try { tr.detach(el); } catch { /* ignore */ }
          try { el.srcObject = null; } catch { /* ignore */ }
          try { tr.attach(el); } catch { /* ignore */ }
          logCallVideoOrientation('operator-remote', el);
          const p = el.play();
          if (p && typeof (p as Promise<void>).catch === 'function') {
            (p as Promise<void>).catch(() => {});
          }
          lastTimes[r.participantSid] = { t: el.currentTime, at: now };
        }
      }
    }, 1000);
    return () => clearInterval(id);
  }, [remote]);

  // Audio attach / detach (separate <audio>).
  useLayoutEffect(() => {
    for (const r of remote) {
      const el = audioRefs.current[r.participantSid];
      if (!el) continue;
      const prev = attachedAudioRef.current[r.participantSid] || null;
      const next = r.audioTrack || null;
      if (prev === next) continue;
      if (prev) {
        try { prev.detach(el); } catch { /* ignore */ }
        try { el.srcObject = null; } catch { /* ignore */ }
      }
      if (next) {
        try { next.attach(el); } catch { /* ignore */ }
        const p = el.play();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => {});
        }
      }
      attachedAudioRef.current[r.participantSid] = next;
    }
  }, [remote]);

  useEffect(() => {
    const vRefs = videoRefs.current;
    const vTracks = attachedTrackRef.current;
    const aRefs = audioRefs.current;
    const aTracks = attachedAudioRef.current;
    return () => {
      for (const sid of Object.keys(vTracks)) {
        const tr = vTracks[sid]; const el = vRefs[sid];
        if (tr && el) { try { tr.detach(el); } catch { /* ignore */ } }
      }
      for (const sid of Object.keys(aTracks)) {
        const tr = aTracks[sid]; const el = aRefs[sid];
        if (tr && el) { try { tr.detach(el); } catch { /* ignore */ } }
      }
    };
  }, []);

  if (remote.length === 0) {
    return (
      <div className={size === 'large'
        ? 'h-full w-full bg-call-stage flex items-center justify-center'
        : 'aspect-video w-full rounded-xl border border-border bg-call-stage flex items-center justify-center'}>
        <Loader2 className="w-6 h-6 animate-spin text-call-stage-foreground/60" aria-hidden="true" />
      </div>
    );
  }

  return (
    <div className={size === 'large' ? 'h-full w-full' : 'grid gap-2'}>
      {remote.map((r) => (
        <div
          key={r.participantSid}
          className={size === 'large'
            ? 'relative h-full w-full overflow-hidden bg-call-stage call-video-stage'
            : 'relative aspect-video w-full rounded-xl overflow-hidden border border-border bg-call-stage call-video-stage'}
          data-call-video-stage
        >
          {/* Blurred backdrop fill — visible behind portrait remote video
              on a landscape stage. Same media, scaled + blurred. */}
          <video
            ref={(el) => { blurBgRefs.current[r.participantSid] = el; }}
            autoPlay
            playsInline
            muted
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 h-full w-full object-cover scale-110 blur-2xl opacity-50"
            style={{ transform: 'scale(1.1) scaleX(-1)' }}
          />
          <video
            ref={(el) => {
              videoRefs.current[r.participantSid] = el;
              if (el) {
                logCallVideoOrientation('operator-remote', el);
                applyVideoOrientationClass(el, 'operator-remote', 'call-video');
              }
            }}
            autoPlay
            playsInline
            muted={false}
            className="call-video call-video-remote relative z-[1] w-full h-full object-contain bg-transparent"
            data-call-video
            data-remote-video
            data-call-video-role="operator-remote"
            data-orientation-correction={CALL_VIDEO_ORIENTATION_CORRECTION_MODE}
            style={CALL_VIDEO_STYLE}
            onLoadedMetadata={(e) => applyVideoOrientationClass(e.currentTarget, 'operator-remote', 'call-video')}
            onResize={(e) => applyVideoOrientationClass(e.currentTarget, 'operator-remote', 'call-video')}
          />
          <OrientationDebugOverlay role="operator-remote" videoRef={{ current: videoRefs.current[r.participantSid] }} />
          <NoPicture entry={r} face={face} pausedLabel={videoPausedLabel} />
          <RemoteMuted entry={r} className={cn('absolute start-3 z-[3]', size === 'large' ? 'top-16' : 'top-3')} />
          <audio
            ref={(el) => { audioRefs.current[r.participantSid] = el; }}
            autoPlay
            playsInline
            className="sr-only"
          />
        </div>
      ))}
    </div>
  );
}

export function LocalVideoPiP({
  track,
  cameraEnabled,
  className,
  offLabel = 'Camera off',
}: {
  track: LocalVideoTrack | null | undefined;
  cameraEnabled: boolean;
  className?: string;
  /** The words shown while the camera is off (the visitor call keeps its own). */
  offLabel?: string;
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const attachedRef = useRef<LocalVideoTrack | null>(null);

  useLayoutEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const prev = attachedRef.current;
    const next = track || null;
    if (prev === next) return;
    if (prev) {
      try { prev.detach(el); } catch { /* ignore */ }
      try { el.srcObject = null; } catch { /* ignore */ }
    }
    if (next) {
      try { next.attach(el); } catch { /* ignore */ }
      logCallVideoOrientation('operator-local', el);
      applyVideoOrientationClass(el, 'operator-local', 'call-video');
      const p = el.play();
      if (p && typeof (p as Promise<void>).catch === 'function') {
        (p as Promise<void>).catch(() => {});
      }
    }
    attachedRef.current = next;
  }, [track]);

  useEffect(() => {
    const el = videoRef.current;
    const tr = attachedRef.current;
    return () => {
      if (tr && el) {
        try { tr.detach(el); } catch { /* ignore */ }
        try { el.srcObject = null; } catch { /* ignore */ }
      }
    };
  }, []);

  return (
    <div className={className}>
      <video
        ref={videoRef}
        autoPlay
        playsInline
        muted
        className="call-video call-video-local h-full w-full object-cover bg-call-stage"
        data-call-video
        data-local-video
        data-call-video-role="operator-local"
        data-orientation-correction={CALL_VIDEO_ORIENTATION_CORRECTION_MODE}
        style={CALL_VIDEO_STYLE}
        onLoadedMetadata={(e) => applyVideoOrientationClass(e.currentTarget, 'operator-local', 'call-video')}
        onResize={(e) => applyVideoOrientationClass(e.currentTarget, 'operator-local', 'call-video')}
      />
      <OrientationDebugOverlay role="operator-local" videoRef={videoRef} />
      {(!track || !cameraEnabled) && (
        <div className="absolute inset-0 flex items-center justify-center bg-call-stage text-call-stage-foreground/70 text-[11px] font-medium">
          {offLabel}
        </div>
      )}
    </div>
  );
}

/**
 * Simple audio-only stage — stable orb + dedicated <audio> per remote.
 * `face` replaces the orb's dot (a colleague call shows the colleague's
 * photo or the person silhouette there). `small`: beside a shared screen.
 */
export function AudioCallStage({ remote, face, small = false }: { remote: Remote; face?: ReactNode; small?: boolean }) {
  const audioRefs = useRef<Record<string, HTMLAudioElement | null>>({});
  const boundRef = useRef<Record<string, string>>({});
  useLayoutEffect(() => {
    for (const r of remote) {
      const el = audioRefs.current[r.participantSid];
      if (!el) continue;
      const prevSid = boundRef.current[r.participantSid] || '';
      if (r.audioTrack) {
        const sid = (r.audioTrack as unknown as { sid?: string }).sid || r.audio?.id || '';
        if (prevSid !== sid) {
          try { r.audioTrack.attach(el); } catch { /* ignore */ }
          boundRef.current[r.participantSid] = sid;
        }
        const p = el.play();
        if (p && typeof (p as Promise<void>).catch === 'function') {
          (p as Promise<void>).catch(() => {});
        }
      } else if (prevSid) {
        try { el.srcObject = null; } catch { /* ignore */ }
        boundRef.current[r.participantSid] = '';
      }
    }
  }, [remote]);
  return (
    <div className={cn('relative w-full overflow-hidden bg-gradient-to-br from-call-stage via-call-stage to-primary/20 flex flex-col items-center justify-center', small ? 'gap-2 rounded-xl border border-call-stage-foreground/20 p-3' : 'h-full gap-6 px-6')}>
      <div className={cn('relative flex items-center justify-center rounded-full bg-primary/15 ring-1 ring-primary/30', small ? 'h-10 w-10' : 'h-32 w-32')}>
        <div className="absolute inset-0 rounded-full bg-primary/20 animate-ping" aria-hidden="true" />
        {face ?? (
          <div className={cn('relative rounded-full bg-gradient-to-br from-primary/70 to-primary flex items-center justify-center font-bold text-primary-foreground shadow-elevated', small ? 'h-6 w-6 text-xs' : 'h-20 w-20 text-2xl')}>
            ●
          </div>
        )}
      </div>
      <RemoteMuted entry={remote[0]} quiet={small ? null : <div className="flex items-end gap-1 h-8" aria-hidden="true">
        {[0, 1, 2, 3, 4, 5, 6].map((i) => (
          <span
            key={i}
            className="w-1.5 rounded-full bg-primary/60"
            style={{
              animation: `gs-eq 1.1s ease-in-out ${i * 0.08}s infinite alternate`,
              height: '40%',
            }}
          />
        ))}
      </div>} />
      <style>{`@keyframes gs-eq { 0% { height: 20%; opacity: .55 } 100% { height: 100%; opacity: 1 } }`}</style>
      {remote.map((r) => (
        <audio
          key={r.participantSid}
          ref={(el) => { audioRefs.current[r.participantSid] = el; }}
          autoPlay
          playsInline
        />
      ))}
    </div>
  );
}
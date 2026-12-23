import { useEffect, useRef, useState } from 'react'
import { AlertTriangle, Mic, MicOff, Minimize2, PhoneOff, Video, VideoOff, X } from 'lucide-react'
import { ConnectionState, LogLevel, Room, RoomEvent, setLogExtension, setLogLevel, Track, type RemoteTrack, type LocalTrack } from 'livekit-client'
import { toast } from 'sonner'
import { api, ApiError } from '@/api/client'
import type { CallChannel, CallInvitation, CallToken } from '@/api/types'
import { useApp, type ActiveCall } from '@/store/app'
import { useT } from '@/hooks/useT'
import { translate } from '@/i18n'
import { duration } from '@/lib/format'
import { Avatar } from '@/components/Avatar'
import { cx } from '@/lib/cx'

// LiveKit's own account of a call (signalling, ICE, negotiation) goes to the
// log file through the `[call]` prefix, so a call that fails on someone's
// machine can be diagnosed after the fact.
setLogLevel(LogLevel.info)
setLogExtension((level, msg, context) => {
  if (level >= LogLevel.info) console.warn('[call] lk', LogLevel[level], msg, context ? JSON.stringify(context).slice(0, 600) : '')
})

type Phase =
  | { kind: 'waiting' }
  | { kind: 'connecting' }
  | { kind: 'connected'; since: number }
  | { kind: 'ended'; outcome: 'hungUp' | 'visitorLeft' | 'declined' | 'expired' | 'failed'; detail?: string }

/**
 * One call window is one attempt. `over` is set the moment it ends, for
 * whatever reason: anything it was still waiting for (a poll, the token, the
 * handshake, a device) then changes nothing and lets go of what it opened.
 */
interface Attempt {
  over: boolean
  /** "End" while the invitation waits: the server is being asked to withdraw it. */
  withdrawing: boolean
}

/** Leaves the room and stops every local track, a device that opened late included. */
async function leave(r: Room): Promise<void> {
  r.removeAllListeners()
  for (const p of r.localParticipant.trackPublications.values()) p.track?.stop()
  await r.disconnect().catch(() => undefined)
}

/**
 * The operator has left but the withdrawal did not get through. Asked again a
 * few times, so the visitor is not left with an offer nobody answers; a call
 * they joined meanwhile is ended.
 */
async function withdrawLater(invitationId: string): Promise<void> {
  for (let i = 0; i < 5; i++) {
    await new Promise((r) => setTimeout(r, 3000))
    try {
      const inv = await api.cancelInvitation(invitationId)
      if (inv?.status === 'joined' && inv.call_session_id) await api.hangUp(inv.call_session_id)
      return
    } catch (e) {
      if (!isPassing(e)) return
    }
  }
}

/** A failure another try may get past: no connection, or the server's own trouble. */
const isPassing = (e: unknown) => e instanceof ApiError && (e.kind === 'transport' || (e.kind === 'server' && (e.status ?? 0) >= 500))

/**
 * An operator never dials a visitor directly: the invitation is the offer, the
 * widget accepts it, and only then does a room exist. So this waits on the
 * invitation, then joins the room with the token the console would get.
 */
function useCallSession(call: ActiveCall | null) {
  const [phase, setPhase] = useState<Phase>({ kind: 'waiting' })
  const [muted, setMuted] = useState(false)
  const [cameraOn, setCameraOn] = useState(false)
  const [relayWarning, setRelayWarning] = useState(false)
  const [degraded, setDegraded] = useState<'noMicrophone' | 'noCamera' | null>(null)
  const [remoteVideo, setRemoteVideo] = useState<RemoteTrack | null>(null)
  const [localVideo, setLocalVideo] = useState<LocalTrack | null>(null)
  const room = useRef<Room | null>(null)
  const sessionId = useRef<string | null>(null)
  const audioEls = useRef<HTMLMediaElement[]>([])
  const attempt = useRef<Attempt>({ over: true, withdrawing: false })

  const channel: CallChannel = call?.invitation.channel === 'video' ? 'video' : 'audio'

  useEffect(() => {
    if (!call) return
    const at: Attempt = { over: false, withdrawing: false }
    attempt.current = at
    setPhase({ kind: 'waiting' })
    setMuted(false)
    setCameraOn(channel === 'video')
    setDegraded(null)
    setRemoteVideo(null)
    setLocalVideo(null)
    sessionId.current = null

    const poll = async () => {
      // Two seconds for as long as the invitation lives — cheaper than a realtime channel for one wait.
      while (!at.over && !sessionId.current) {
        try {
          const inv = await api.invitation(call.invitation.id)
          if (at.over) return
          if (inv.call_session_id && inv.status === 'joined') {
            await join(at, inv.call_session_id)
            return
          }
          // The answer to a withdrawal under way is the withdrawal's own (hangUp below).
          if (!at.withdrawing && (inv.status === 'expired' || inv.status === 'cancelled' || inv.status === 'declined')) {
            at.over = true
            setPhase({ kind: 'ended', outcome: inv.status === 'declined' ? 'declined' : 'expired' })
            return
          }
        } catch {
          // A single failed poll is a blip, not an answer.
        }
        await new Promise((r) => setTimeout(r, 2000))
      }
    }
    void poll()
    return () => {
      at.over = true
      void teardown()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [call?.invitation.id])

  function iceServers(token: CallToken): RTCIceServer[] {
    const urls = token.turn?.urls
    if (!urls?.length) return []
    return [{ urls, username: token.turn?.username ?? '', credential: token.turn?.credential ?? '' }]
  }

  async function join(at: Attempt, callSessionId: string) {
    // The poll and a withdrawal can both bring the news that the visitor joined.
    if (at.over || sessionId.current) return
    sessionId.current = callSessionId
    setPhase({ kind: 'connecting' })
    try {
      const token = await api.callToken(callSessionId, null)
      if (at.over) return
      setRelayWarning(token.warnings?.includes('turn_missing') === true)
      const url = token.ws_url || token.rtc_url
      if (!url) {
        await finish(at, 'failed', 'no_server_url')
        return
      }
      const r = new Room({
        adaptiveStream: true,
        dynacast: true,
        videoCaptureDefaults: { resolution: { width: 1280, height: 720 } },
      })
      room.current = r

      const sync = () => {
        const remote = [...r.remoteParticipants.values()].flatMap((p) => [...p.videoTrackPublications.values()])
        setRemoteVideo((remote.find((p) => p.isSubscribed && !p.isMuted)?.track as RemoteTrack | undefined) ?? null)
        const local = [...r.localParticipant.videoTrackPublications.values()]
        setLocalVideo((local.find((p) => !p.isMuted)?.track as LocalTrack | undefined) ?? null)
      }
      r.on(RoomEvent.TrackSubscribed, (track) => {
        if (track.kind === Track.Kind.Audio) {
          const el = track.attach()
          el.style.display = 'none'
          document.body.appendChild(el)
          audioEls.current.push(el)
        }
        sync()
      })
      r.on(RoomEvent.TrackUnsubscribed, (track) => {
        track.detach().forEach((el) => el.remove())
        sync()
      })
      r.on(RoomEvent.LocalTrackPublished, sync)
      r.on(RoomEvent.LocalTrackUnpublished, sync)
      r.on(RoomEvent.TrackMuted, sync)
      r.on(RoomEvent.TrackUnmuted, sync)
      // A LiveKit reconnect drops and re-adds every remote participant, so an
      // empty room is only "the visitor left" if it is still empty once the
      // room is connected again. Checked after a grace period, like the web
      // console does, instead of on the first event.
      let leftTimer: ReturnType<typeof setTimeout> | null = null
      const checkVisitorLeft = () => {
        if (leftTimer) clearTimeout(leftTimer)
        leftTimer = setTimeout(() => {
          leftTimer = null
          if (room.current === r && r.state === ConnectionState.Connected && r.remoteParticipants.size === 0) {
            console.warn('[call] visitor left', callSessionId)
            void finish(at, 'visitorLeft')
          }
        }, 4000)
      }
      r.on(RoomEvent.ParticipantDisconnected, checkVisitorLeft)
      r.on(RoomEvent.Reconnecting, () => console.warn('[call] reconnecting', callSessionId))
      r.on(RoomEvent.Reconnected, () => {
        console.warn('[call] reconnected', callSessionId)
        checkVisitorLeft()
      })
      r.on(RoomEvent.Disconnected, (reason) => {
        console.warn('[call] room disconnected', JSON.stringify({ callSessionId, reason }))
        void finish(at, 'visitorLeft')
      })

      // Only hand LiveKit an rtcConfig when there is a TURN relay to add. The
      // SDK uses the ICE servers from the room's join response only when
      // `rtcConfig.iceServers` is absent, and an empty array counts as present,
      // so passing `[]` threw away the server's STUN and TURN and left the
      // media path to host candidates. Negotiation then timed out every ~13s.
      const ice = iceServers(token)
      await r.connect(
        url,
        token.token,
        ice.length ? { rtcConfig: { iceServers: ice, iceTransportPolicy: token.ice_policy === 'relay' ? 'relay' : 'all' } } : {},
      )
      if (at.over) return void (await leave(r))
      try {
        await r.localParticipant.setMicrophoneEnabled(true)
      } catch {
        setMuted(true)
        setDegraded('noMicrophone')
      }
      if (at.over) return void (await leave(r))
      if (channel === 'video') {
        try {
          await r.localParticipant.setCameraEnabled(true)
        } catch {
          setCameraOn(false)
          setDegraded((d) => d ?? 'noCamera')
        }
        if (at.over) return void (await leave(r))
      }
      setPhase({ kind: 'connected', since: Date.now() })
      console.warn('[call] connected', JSON.stringify({ callSessionId, url }))
      sync()
    } catch (e) {
      if (at.over) return
      const detail = e instanceof Error ? e.message : String(e)
      console.error('[call] join failed', JSON.stringify({ callSessionId, detail }))
      await finish(at, 'failed', detail)
    }
  }

  async function teardown() {
    const r = room.current
    room.current = null
    audioEls.current.forEach((el) => el.remove())
    audioEls.current = []
    if (r) await leave(r)
  }

  async function finish(at: Attempt, outcome: Extract<Phase, { kind: 'ended' }>['outcome'], detail?: string) {
    if (at.over) return
    at.over = true
    setPhase({ kind: 'ended', outcome, detail })
    // The microphone closes at once, whatever the server takes to answer. Ending is
    // idempotent server-side, so a race with the visitor's own hang-up is harmless.
    const ended = sessionId.current ? api.hangUp(sessionId.current).catch(() => undefined) : undefined
    await Promise.all([teardown(), ended])
  }

  async function hangUp() {
    const at = attempt.current
    if (at.over || at.withdrawing) return
    if (sessionId.current || !call) return finish(at, 'hungUp')
    // Nobody has joined as far as this window knows, so the invitation is withdrawn. The visitor
    // may have accepted a moment before: that call is live, so the window goes on to it instead.
    const invitationId = call.invitation.id
    at.withdrawing = true
    let inv: CallInvitation | null = null
    try {
      inv = await api.cancelInvitation(invitationId)
    } catch (e) {
      if (!at.over && !sessionId.current && isPassing(e)) void withdrawLater(invitationId)
    }
    at.withdrawing = false
    // Over, or the poll brought the news first and the window is already joining.
    if (at.over || sessionId.current) return
    if (inv?.status !== 'joined' || !inv.call_session_id) return finish(at, 'hungUp')
    toast.info(translate(useApp.getState().language, 'callAlreadyJoined'))
    await join(at, inv.call_session_id)
  }

  return {
    channel,
    phase,
    muted,
    cameraOn,
    relayWarning,
    degraded,
    remoteVideo,
    localVideo,
    hangUp,
    toggleMute() {
      const next = !muted
      setMuted(next)
      void room.current?.localParticipant.setMicrophoneEnabled(!next)
    },
    toggleCamera() {
      if (channel !== 'video') return
      const next = !cameraOn
      setCameraOn(next)
      void room.current?.localParticipant.setCameraEnabled(next)
    },
  }
}

function VideoTile({ track, mirror, className }: { track: RemoteTrack | LocalTrack | null; mirror?: boolean; className?: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !track) return
    track.attach(el)
    return () => {
      track.detach(el)
    }
  }, [track])
  if (!track) return null
  return <video ref={ref} autoPlay playsInline muted={mirror} className={cx('bg-black object-cover', mirror && '-scale-x-100', className)} />
}

export function CallOverlay() {
  const call = useApp((s) => s.call)
  const startCall = useApp((s) => s.startCall)
  const t = useT()
  const language = useApp((s) => s.language)
  const session = useCallSession(call)
  const [now, setNow] = useState(Date.now())
  const [compact, setCompact] = useState(false)

  useEffect(() => {
    if (session.phase.kind !== 'connected') return
    const id = setInterval(() => setNow(Date.now()), 500)
    return () => clearInterval(id)
  }, [session.phase.kind])

  // An ended call says why for a moment, then gets out of the way.
  useEffect(() => {
    if (session.phase.kind !== 'ended') return
    const id = setTimeout(() => startCall(null), session.phase.outcome === 'failed' ? 6000 : 2500)
    return () => clearTimeout(id)
  }, [session.phase, startCall])

  if (!call) return null
  const p = session.phase
  const status =
    p.kind === 'waiting' ? t('callWaiting')
    : p.kind === 'connecting' ? t('connectingCall')
    : p.kind === 'connected' ? duration((now - p.since) / 1000, language)
    : p.outcome === 'declined' ? t('callDeclined')
    : p.outcome === 'expired' ? t('callNoAnswer')
    : p.outcome === 'failed' ? t('callFailed')
    : t('callEnded')
  const video = session.channel === 'video'
  const live = p.kind !== 'ended'

  if (compact) {
    return (
      <div className="pop-in no-drag fixed bottom-5 end-5 z-50 flex items-center gap-3 rounded-2xl border border-line bg-surface p-3 shadow-pop">
        <Avatar name={call.contactName} imageURL={call.contactAvatarURL} size={40} />
        <div className="min-w-[120px]">
          <div className="text-[13.5px] font-semibold">{call.contactName}</div>
          <div className={cx('text-[12px] tabular-nums', p.kind === 'connected' ? 'text-success' : 'text-fg-2')}>{status}</div>
        </div>
        <button onClick={() => setCompact(false)} className="rounded-lg px-2 py-1 text-[12px] text-brand hover:bg-brand-soft">
          {t('details')}
        </button>
        {live && (
          <button onClick={() => void session.hangUp()} className="flex size-9 items-center justify-center rounded-full bg-danger text-white" title={t('hangUpCall')}>
            <PhoneOff className="size-4" />
          </button>
        )}
      </div>
    )
  }

  return (
    <div className="fade-in no-drag fixed inset-0 z-50 flex flex-col bg-[#0b1220] text-white">
      <div className="flex h-11 items-center gap-2 px-4 pr-[160px]" dir="ltr">
        <span className="text-[12.5px] text-white/60">{video ? t('videoCall') : t('voiceCall')}</span>
        <span className="flex-1" />
        <button onClick={() => setCompact(true)} className="flex size-8 items-center justify-center rounded-lg text-white/70 hover:bg-white/10" title={t('close')}>
          <Minimize2 className="size-4" />
        </button>
        {!live && (
          <button onClick={() => startCall(null)} className="flex size-8 items-center justify-center rounded-lg text-white/70 hover:bg-white/10" title={t('closeCall')}>
            <X className="size-4" />
          </button>
        )}
      </div>

      <div className="relative flex min-h-0 flex-1 items-center justify-center">
        {video && session.remoteVideo ? (
          <VideoTile track={session.remoteVideo} className="absolute inset-0 size-full" />
        ) : (
          <div className="flex flex-col items-center gap-5">
            <div className={cx('rounded-full', p.kind === 'waiting' && 'ring')}>
              <Avatar name={call.contactName} imageURL={call.contactAvatarURL} size={128} />
            </div>
            <div className="text-center">
              <div className="text-[24px] font-semibold">{call.contactName}</div>
              <div className={cx('mt-1 text-[15px] tabular-nums', p.kind === 'connected' ? 'text-emerald-300' : 'text-white/70')}>{status}</div>
              {p.kind === 'waiting' && <div className="mt-3 max-w-[340px] text-[12.5px] text-white/50">{t('inviteExpires')}</div>}
            </div>
          </div>
        )}
        {video && session.remoteVideo && (
          <div className="absolute top-4 start-4 rounded-xl bg-black/40 px-3 py-2 backdrop-blur">
            <div className="text-[14px] font-semibold">{call.contactName}</div>
            <div className="text-[12px] tabular-nums text-emerald-300">{status}</div>
          </div>
        )}
        {video && session.localVideo && (
          <VideoTile track={session.localVideo} mirror className="absolute end-5 bottom-5 h-[150px] w-[220px] rounded-xl shadow-2xl ring-1 ring-white/20" />
        )}
      </div>

      {(session.relayWarning || session.degraded) && live && (
        <div className="mx-auto mb-3 flex items-center gap-2 rounded-xl bg-amber-500/15 px-3 py-2 text-[12.5px] text-amber-200">
          <AlertTriangle className="size-4" />
          {session.degraded === 'noMicrophone' ? t('callNoMicrophone') : session.degraded === 'noCamera' ? t('callNoCamera') : t('callRelayWarning')}
        </div>
      )}
      {p.kind === 'ended' && p.outcome === 'failed' && p.detail && <div className="mb-3 text-center text-[12px] text-white/40" dir="ltr">{p.detail}</div>}

      <div className="flex items-center justify-center gap-5 pb-10">
        {live && (
          <>
            <CallButton icon={session.muted ? MicOff : Mic} label={session.muted ? t('unmute') : t('mute')} active={session.muted} onClick={session.toggleMute} disabled={p.kind !== 'connected'} />
            {video && <CallButton icon={session.cameraOn ? Video : VideoOff} label={session.cameraOn ? t('camera') : t('cameraOff')} active={!session.cameraOn} onClick={session.toggleCamera} disabled={p.kind !== 'connected'} />}
            <button onClick={() => void session.hangUp()} className="flex flex-col items-center gap-2">
              <span className="flex size-16 items-center justify-center rounded-full bg-[#e5484d] shadow-lg transition-transform hover:scale-105">
                <PhoneOff className="size-7" />
              </span>
              <span className="text-[12px] text-white/70">{t('hangUpCall')}</span>
            </button>
          </>
        )}
      </div>
    </div>
  )
}

function CallButton({ icon: Icon, label, active, onClick, disabled }: { icon: typeof Mic; label: string; active: boolean; onClick: () => void; disabled?: boolean }) {
  return (
    <button onClick={onClick} disabled={disabled} className="flex flex-col items-center gap-2 disabled:opacity-40">
      <span className={cx('flex size-14 items-center justify-center rounded-full transition-colors', active ? 'bg-white text-[#0b1220]' : 'bg-white/12 hover:bg-white/20')}>
        <Icon className="size-6" />
      </span>
      <span className="text-[12px] text-white/70">{label}</span>
    </button>
  )
}

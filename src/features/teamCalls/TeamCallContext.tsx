/**
 * Colleague calls in the web panel (docs/operations/TEAM_CALLS.md, "Web
 * panel"): voice and video calls between two members of a workspace, from
 * the team chat, under the same plan rule and the same API as the phones
 * (server/routes/teamCalls.ts).
 *
 * Mounted ONCE, by the app shell (AppLayout, both frames), so every open
 * panel tab of the callee rings wherever the member is in the panel, and a
 * call stays on screen across navigation. It owns:
 *  - the listener: the member's own realtime channel
 *    `ws:<workspace>:user:<uid>` on the tab's shared realtime connection (no
 *    socket of its own), joined while the workspace's plan has `team_calls`
 *    (no call can ring otherwise), whose `team_call` events are confirmed with
 *    GET /api/team-calls/:id before anything rings or stops; while a call
 *    rings it is also read every 2 s (as the iPhone does), and every 10 s
 *    while it is on, so a lost event never leaves a tab ringing; its
 *    `team_message` events (a message, or the line a call leaves in the
 *    team chat when it ends: TEAM_CALLS.md, "The call in the chat") make the
 *    team chat's list and open thread read again at once, not at their poll;
 *  - the session: placing, ringing, answering, the call, its end;
 *  - the sounds (the ringtone and the caller's ringback, Web Audio, no
 *    files) and the system notification while the tab is hidden; the
 *    caller's ringback plays only once a phone or tab of the callee said it
 *    rang (`rang_at`), and this tab says so for its own ring (`rang`) once
 *    the ring can be perceived here: the card visible, the ringtone
 *    sounding or the system notification shown;
 *  - this tab's device id (deviceId.ts), sent on accept. The first answer
 *    wins on every surface; a tab whose own answer did not win stops.
 *
 * Its screens (the ringing card, the call window with LiveKit) are a
 * separate file loaded the first time a call rings or is placed, never on
 * page load (TeamCallOverlay.tsx).
 *
 * Ending follows the apps' rule: the caller hangs up (`/hangup`; before the
 * answer the server makes it a cancel); the callee declines while it rings
 * and hangs up once its own answer went through; while that answer is in
 * flight it waits for the verdict and hangs up only if this tab won.
 */
import {
  Component,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { keepSubscribed } from '@/realtime/keepSubscribed';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { colleaguesQueueVisible } from '@/lib/planAccess';
import { TEAM_MESSAGE_EVENT } from '@/features/notifications/teamChatAlert';
import { toast } from '@/lib/toast';
import { useTranslation } from '@/i18n';
import { beforeSignOut } from '@/features/auth/beforeSignOut';
import {
  teamCallsApi,
  TeamCallApiError,
  type TeamCall,
  type TeamCallChannel,
  type TeamCallPeer,
} from '@/lib/team-calls-api';
// The colleague call's own ringback switch: a visitor call's surface never
// stops it, and this call never stops the visitor's (callSound.ts).
import {
  isRingtonePlaying,
  onRingtonePlaying,
  primeCallAudio,
  startRingtone,
  startTeamRingback,
  stopRingtone,
  stopTeamRingback,
} from '@/features/calls/callSound';
import { teamCallDeviceId } from './deviceId';
import {
  peerDisplayName,
  TeamCallContext,
  type TeamCallContextValue,
  type TeamCallSession,
} from './teamCallState';
import { teamCallErrorKey } from './teamCallErrors';
import { askNotificationPermissionOnce, watchRingNotification } from './teamCallNotify';
import { createMissedCallOnce, type MissedCallOnce } from './missedCallOnce';

/** How often a ringing call is read again, and a call that is on. */
export const TEAM_CALL_RING_POLL_MS = 2_000;
export const TEAM_CALL_LIVE_POLL_MS = 10_000;
/** A ring's confirming read that failed is tried again this many times, this far apart. */
const TEAM_CALL_CONFIRM_RETRIES = 2;
const TEAM_CALL_CONFIRM_RETRY_MS = 1_500;
/**
 * `rang` (this tab shows the ring) is sent once per call; a failed one is
 * tried again this many times, this far apart, then dropped.
 */
export const TEAM_CALL_RANG_RETRIES = 2;
export const TEAM_CALL_RANG_RETRY_MS = 3_000;
/** How long the "call ended" line stays before the window closes. */
const ENDED_LINGER_MS = 2_500;

export type { TeamCallContextValue, TeamCallPhase, TeamCallSession } from './teamCallState';

// The call screens, downloaded the first time a call rings or is placed.
// A failed download is tried again once; React.lazy remembers a rejection,
// so the boundary below makes a fresh one for the next call.
const loadOverlay = () =>
  import('./TeamCallOverlay').catch(
    () => new Promise<typeof import('./TeamCallOverlay')>((resolve, reject) => {
      setTimeout(() => { import('./TeamCallOverlay').then(resolve, reject); }, 800);
    }),
  );
let LazyOverlay = lazy(loadOverlay);

class OverlayBoundary extends Component<{ children: ReactNode; onFail: () => void }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  componentDidCatch() {
    LazyOverlay = lazy(loadOverlay);
    this.props.onFail();
  }
  render() {
    return this.state.failed ? null : this.props.children;
  }
}

let sessionCounter = 0;
const nextKey = () => `tc-${Date.now().toString(36)}-${(sessionCounter += 1)}`;

interface TeamCallEvent {
  kind?: unknown;
  workspace_id?: unknown;
  call_id?: unknown;
  state?: unknown;
  rang_at?: unknown;
}

export function TeamCallProvider({
  workspaceId,
  userId,
  children,
}: {
  workspaceId: string | null | undefined;
  userId: string | null | undefined;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  // Read without useQueryClient: a shell without a query client still rings.
  const queryClient = useContext(QueryClientContext);
  // The member's own channel carries the calls and the team chat: a tab of a
  // workspace whose plan has neither does not listen (a call already on is
  // followed by its own reads, whatever the plan says now).
  const plan = usePlanAccess(workspaceId);
  const listen = plan.feature('team_calls') || colleaguesQueueVisible(plan);
  const [session, setSessionState] = useState<TeamCallSession | null>(null);
  const sessionRef = useRef<TeamCallSession | null>(null);
  /** Calls this tab has finished with (declined, hung up, another tab's own call): their events change nothing. */
  const doneRef = useRef<Set<string>>(new Set());
  /** Missed calls already told, so two events never make two toasts. */
  const toldRef = useRef<Set<string>>(new Set());
  /**
   * `rang_at` heard on the channel for a call this tab is still placing (its
   * id not known yet): kept for the placement's answer, so "Ringing…" does
   * not wait for the next read.
   */
  const earlyRangRef = useRef<Map<string, string>>(new Map());
  /** A colleague's ring heard while this tab was placing a call: rung if the placement is refused. */
  const heldRingRef = useRef<string | null>(null);
  /** One missed-call toast per call across this member's tabs (missedCallOnce.ts). */
  const missedOnceRef = useRef<MissedCallOnce | null>(null);
  /** Calls this tab has said `rang` for (once per call per tab). */
  const rangSentRef = useRef<Set<string>>(new Set());
  /** The call whose ringing card is on screen in this tab. */
  const cardShownRef = useRef<string | null>(null);
  /** Calls whose system notification this tab showed. */
  const notifiedRef = useRef<Set<string>>(new Set());
  /** A call whose `rang` waits for the ring to become perceivable here. */
  const [rangPending, setRangPending] = useState<string | null>(null);
  /** A hang-up asked for while this tab's answer was in flight. */
  const hangUpAfterAnswerRef = useRef(false);
  /** This tab's placement or answer still on its way to the server. */
  const inFlightRef = useRef<Promise<void> | null>(null);
  const tRef = useRef(t);
  tRef.current = t;

  const setSession = useCallback((next: TeamCallSession | null) => {
    sessionRef.current = next;
    setSessionState(next);
  }, []);

  /** Changes the session only while it is still the one [key] names. */
  const patch = useCallback((key: string, change: Partial<TeamCallSession>) => {
    const current = sessionRef.current;
    if (!current || current.key !== key) return;
    setSession({ ...current, ...change });
  }, [setSession]);

  const silence = useCallback((reason: string) => {
    stopRingtone(reason);
    stopTeamRingback(reason);
  }, []);

  const fallbackName = useCallback(() => tRef.current('teamCall.colleague'), []);

  const tellMissed = useCallback((call: TeamCall, peer?: TeamCallPeer) => {
    if (toldRef.current.has(call.id)) return;
    toldRef.current.add(call.id);
    const name = peerDisplayName(peer ?? call.peer, fallbackName());
    const show = () => {
      toast.info(tRef.current(call.channel === 'video' ? 'teamCall.missedVideo' : 'teamCall.missedVoice'), {
        description: tRef.current('teamCall.missedFrom', { name }),
      });
    };
    if (missedOnceRef.current) missedOnceRef.current.tell(call.id, show);
    else show();
  }, [fallbackName]);

  useEffect(() => {
    if (!userId) return;
    const once = createMissedCallOnce(`team-call-missed:${userId}`);
    missedOnceRef.current = once;
    return () => {
      if (missedOnceRef.current === once) missedOnceRef.current = null;
      once.close();
    };
  }, [userId]);

  /** Ends the session's call on screen (the window says why), or closes it at once. */
  const finish = useCallback((s: TeamCallSession, call: TeamCall | null, notice: TeamCallSession['notice']) => {
    silence('finished');
    if (call) doneRef.current.add(call.id);
    if (!notice) {
      setSession(null);
      return;
    }
    setSession({ ...s, call: call ?? s.call, phase: 'ended', notice });
  }, [silence, setSession]);

  /**
   * The server's word on the session's call: follow it. A ringing tab stops
   * when the call moved past ringing and its own answer is not the one that
   * moved it; the caller's side joins once it is answered.
   */
  const apply = useCallback((call: TeamCall) => {
    const s = sessionRef.current;
    if (!s || !s.call || s.call.id !== call.id || s.phase === 'ended') return;
    const peer = call.peer?.name || call.peer?.avatar_url ? call.peer : s.peer;
    if (call.state === 'ringing') {
      // `rang_at` only ever goes from null to a time: a read that left
      // before the stamp and answers after a newer one must not undo it.
      setSession({ ...s, call: { ...call, rang_at: call.rang_at ?? s.call.rang_at ?? null }, peer });
      return;
    }
    if (call.state === 'connecting' || call.state === 'active') {
      if (s.role === 'caller') {
        if (s.phase === 'outgoing') {
          stopTeamRingback('answered');
          setSession({ ...s, call, peer, phase: 'connecting' });
        } else {
          setSession({ ...s, call, peer });
        }
        return;
      }
      // The callee: an answer this tab did not give was given elsewhere.
      if (s.phase === 'incoming') {
        finish(s, call, null);
        return;
      }
      // While this tab's own answer is in flight, its verdict decides.
      if (s.phase === 'answering') return;
      setSession({ ...s, call, peer });
      return;
    }
    // Over.
    if (s.phase === 'answering') return; // the accept's answer says what happened
    const name = peerDisplayName(peer, fallbackName());
    if (s.role === 'callee') {
      if (s.phase === 'incoming') {
        if (call.outcome === 'missed' || call.outcome === 'cancelled') tellMissed(call, peer);
        finish(s, call, null);
        return;
      }
      finish(s, call, { key: 'teamCall.ended' });
      return;
    }
    // The caller.
    if (s.phase === 'outgoing' || s.phase === 'placing') {
      if (call.outcome === 'declined') finish(s, call, { key: 'teamCall.declined', params: { name } });
      else if (call.outcome === 'missed') finish(s, call, { key: 'teamCall.noAnswer' });
      else if (call.outcome === 'failed') finish(s, call, { key: 'teamCall.errors.connectFailed' });
      else finish(s, call, null);
      return;
    }
    finish(s, call, { key: call.outcome === 'failed' ? 'teamCall.errors.connectFailed' : 'teamCall.ended' });
  }, [finish, setSession, fallbackName, tellMissed]);

  const refresh = useCallback(async (callId: string) => {
    try {
      apply(await teamCallsApi.get(callId));
    } catch (err) {
      // 404: the call is not this member's (or gone). Anything else: the
      // next read tries again.
      if (err instanceof TeamCallApiError && err.status === 404) {
        const s = sessionRef.current;
        if (s?.call?.id === callId && s.phase !== 'ended') finish(s, s.call, null);
      }
    }
  }, [apply, finish]);

  /** A ring announced on the member's channel: confirmed before anything rings. */
  const consider = useCallback(async (callId: string, state: string) => {
    const isBusy = () => {
      const s = sessionRef.current;
      if (s?.phase === 'placing') heldRingRef.current = callId;
      return !!s && s.phase !== 'ended';
    };
    // The event comes once: a read that fails (a blip, a deploy's 503) is
    // tried again a little later, or this tab would never ring for it. A
    // 404 is final: not this member's call.
    let call: TeamCall | null = null;
    for (let attempt = 0; !call; attempt += 1) {
      if (isBusy() || doneRef.current.has(callId)) return;
      try {
        call = await teamCallsApi.get(callId);
      } catch (err) {
        const final = err instanceof TeamCallApiError && err.status === 404;
        if (final || attempt >= TEAM_CALL_CONFIRM_RETRIES) return;
        await new Promise((resolve) => setTimeout(resolve, TEAM_CALL_CONFIRM_RETRY_MS));
      }
    }
    if (call.role !== 'callee') {
      // The member's own call, placed in another tab or on a phone: not rung here.
      doneRef.current.add(call.id);
      return;
    }
    if (call.state === 'ringing') {
      // The server's word on whether it still rings (a read past its end
      // marks it missed), never this computer's clock.
      if (isBusy()) return;
      setSession({
        key: nextKey(),
        call,
        role: 'callee',
        channel: call.channel,
        peer: call.peer,
        workspaceId: call.workspace_id,
        phase: 'incoming',
        withCamera: call.channel === 'video',
        notice: null,
      });
      return;
    }
    // A ring that ended before this tab saw it ringing: still a missed call.
    if (state !== 'ringing' && (call.outcome === 'missed' || call.outcome === 'cancelled')) {
      doneRef.current.add(call.id);
      tellMissed(call);
    }
  }, [setSession, tellMissed]);

  const onEvent = useCallback((payload: TeamCallEvent) => {
    if (payload?.kind === 'team_message') {
      // The team chat changed for this member (a call's line included): its
      // list and threads (useTeamChat.ts) read again now.
      if (!workspaceId || payload.workspace_id !== workspaceId) return;
      void queryClient?.invalidateQueries({ queryKey: ['team-chat', 'colleagues', workspaceId] });
      void queryClient?.invalidateQueries({ queryKey: ['team-chat', 'thread', workspaceId] });
      // Who wrote is told on every page (features/notifications/teamChatAlert.ts).
      window.dispatchEvent(new CustomEvent(TEAM_MESSAGE_EVENT, { detail: payload }));
      return;
    }
    if (!payload || payload.kind !== 'team_call') return;
    const callId = typeof payload.call_id === 'string' ? payload.call_id : '';
    const state = typeof payload.state === 'string' ? payload.state : '';
    if (!callId) return;
    if (workspaceId && typeof payload.workspace_id === 'string' && payload.workspace_id !== workspaceId) return;
    const s = sessionRef.current;
    if (s?.call?.id === callId) {
      // The event's own `rang_at` turns "Calling…" into "Ringing…" at once;
      // the read that follows confirms the rest.
      if (s.call && !s.call.rang_at && s.phase !== 'ended' && typeof payload.rang_at === 'string' && payload.rang_at) {
        setSession({ ...s, call: { ...s.call, rang_at: payload.rang_at } });
      }
      if (s.phase !== 'ended') void refresh(callId);
      return;
    }
    if (s?.phase === 'placing' && !s.call && typeof payload.rang_at === 'string' && payload.rang_at) {
      // Possibly the call this tab is placing, before its id is known: its
      // placement's answer picks the stamp up (placeCall).
      const early = earlyRangRef.current;
      if (!early.has(callId)) early.set(callId, payload.rang_at);
      if (early.size > 20) early.delete(early.keys().next().value as string);
    }
    if (doneRef.current.has(callId)) return;
    if (state === 'ringing' || state === 'missed' || state === 'cancelled') void consider(callId, state);
  }, [workspaceId, refresh, consider, queryClient, setSession]);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  // ─── The listener: the member's own channel, on the shared connection ───
  useEffect(() => {
    if (!workspaceId || !userId || !listen) return;
    const channel = `ws:${workspaceId}:user:${userId}`;
    // Polling / disabled: nothing to listen to; a call this member places is
    // still followed by its own reads.
    let wasDown = false;
    return keepSubscribed(workspaceId, channel, {
      onEvent: (payload) => onEventRef.current(payload as unknown as TeamCallEvent),
      onStatus: (status) => {
        if (status === 'closed' || status === 'error') {
          wasDown = true;
        } else if (status === 'open' && wasDown) {
          // What colleagues wrote while the connection was down.
          wasDown = false;
          void queryClient?.invalidateQueries({ queryKey: ['team-chat', 'colleagues', workspaceId] });
        }
      },
    }, { vendors: ['centrifugo', 'supabase'] });
  }, [workspaceId, userId, listen, queryClient]);

  // ─── Reads while a call rings or is on ───
  const phase = session?.phase;
  const callId = session?.call?.id ?? null;
  useEffect(() => {
    if (!callId) return;
    const ringing = phase === 'incoming' || phase === 'outgoing';
    const live = phase === 'connecting' || phase === 'active';
    if (!ringing && !live) return;
    const id = setInterval(() => { void refresh(callId); }, ringing ? TEAM_CALL_RING_POLL_MS : TEAM_CALL_LIVE_POLL_MS);
    return () => clearInterval(id);
  }, [callId, phase, refresh]);

  // ─── A ring never outlasts its end, whatever the network does ───
  // The reads above stop it when the server says so. When none gets
  // through, this tab stops on its own a little after the ring's length
  // (the server's own two times, so this computer's clock does not matter).
  const ringMs = session?.call
    ? Date.parse(session.call.expires_at) - Date.parse(session.call.created_at)
    : NaN;
  useEffect(() => {
    if (!callId || (phase !== 'incoming' && phase !== 'outgoing')) return;
    const length = Number.isFinite(ringMs) ? Math.min(Math.max(ringMs, 10_000), 90_000) : 45_000;
    const stop = setTimeout(() => {
      const s = sessionRef.current;
      if (!s || s.call?.id !== callId || (s.phase !== 'incoming' && s.phase !== 'outgoing')) return;
      if (s.role === 'callee') {
        if (s.call) tellMissed(s.call, s.peer);
        finish(s, s.call, null);
      } else {
        void teamCallsApi.hangup(callId).catch(() => { /* the ticker marks it missed */ });
        finish(s, s.call, { key: 'teamCall.noAnswer' });
      }
    }, length + 6_000);
    return () => clearTimeout(stop);
    // ringMs is fixed for a call; the timer starts when it starts ringing here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId, phase, finish, tellMissed]);

  // ─── `rang`: this tab says the call rang here, once it really did ───
  // Sent once per call per tab, and only once the ring is perceivable here:
  // the ringtone is sounding (the page's audio unlocked), the system
  // notification was shown, or the tab is visible with the ringing card on
  // screen. Until then it waits for the first of those while the call still
  // rings, and is never sent after (owner, 2026-11-04: no "Ringing…" for the
  // caller while nothing rang). A failure is tried again
  // TEAM_CALL_RANG_RETRIES times, then dropped; a refusal is final.
  const sendRang = useCallback((rangCallId: string) => {
    if (rangSentRef.current.has(rangCallId)) return;
    rangSentRef.current.add(rangCallId);
    const deviceId = teamCallDeviceId();
    void (async () => {
      for (let attempt = 0; ; attempt += 1) {
        try {
          await teamCallsApi.rang(rangCallId, deviceId);
          return;
        } catch (err) {
          const final = err instanceof TeamCallApiError && [400, 401, 403, 404, 409].includes(err.status);
          if (final || attempt >= TEAM_CALL_RANG_RETRIES) return;
          await new Promise((resolve) => setTimeout(resolve, TEAM_CALL_RANG_RETRY_MS));
          const s = sessionRef.current;
          if (!s || s.call?.id !== rangCallId || s.phase !== 'incoming') return;
        }
      }
    })();
  }, []);

  const tryRang = useCallback((rangCallId: string) => {
    const s = sessionRef.current;
    if (!s || s.call?.id !== rangCallId || s.phase !== 'incoming') return;
    if (rangSentRef.current.has(rangCallId)) return;
    const visibleCard = cardShownRef.current === rangCallId
      && typeof document !== 'undefined' && document.visibilityState === 'visible';
    if (visibleCard || isRingtonePlaying() || notifiedRef.current.has(rangCallId)) {
      setRangPending((pending) => (pending === rangCallId ? null : pending));
      sendRang(rangCallId);
      return;
    }
    setRangPending(rangCallId);
  }, [sendRang]);

  /** The ringing card is on screen for [rangCallId]. */
  const ringShown = useCallback((rangCallId: string) => {
    cardShownRef.current = rangCallId;
    tryRang(rangCallId);
  }, [tryRang]);

  useEffect(() => {
    if (!rangPending || rangPending !== callId || phase !== 'incoming') return;
    const check = () => tryRang(rangPending);
    document.addEventListener('visibilitychange', check);
    const off = onRingtonePlaying(check);
    // Whatever changed between the decision to wait and these listeners
    // (a ringtone that started at once, from the ring effect below, fires
    // no listener that was not there yet) counts now.
    check();
    return () => {
      document.removeEventListener('visibilitychange', check);
      off();
    };
  }, [rangPending, callId, phase, tryRang]);

  // ─── The ringtone and the system notification of a ring here ───
  const ringingHere = phase === 'incoming';
  const ringPeerName = session?.peer?.name ?? null;
  const ringPeerAvatar = session?.peer?.avatar_url ?? null;
  const ringChannel = session?.channel ?? 'audio';
  useEffect(() => {
    if (!ringingHere || !callId) return;
    startRingtone();
    // A ringtone that sounds before the card is on screen (its module still
    // loading) is a ring perceived here.
    tryRang(callId);
    const stopNotice = watchRingNotification({
      title: ringPeerName?.trim() || tRef.current('teamCall.colleague'),
      body: tRef.current(ringChannel === 'video' ? 'teamCall.incomingVideo' : 'teamCall.incomingVoice'),
      tag: `team-call-${callId}`,
      icon: ringPeerAvatar,
      onShown: () => {
        notifiedRef.current.add(callId);
        tryRang(callId);
      },
    });
    return () => {
      stopRingtone('ring_over');
      stopNotice();
    };
  }, [ringingHere, callId, ringPeerName, ringPeerAvatar, ringChannel, tryRang]);

  // ─── An ended window closes on its own ───
  const sessionKey = session?.key ?? null;
  useEffect(() => {
    if (phase !== 'ended' || !sessionKey) return;
    const id = setTimeout(() => {
      if (sessionRef.current?.key === sessionKey) setSession(null);
    }, ENDED_LINGER_MS);
    return () => clearTimeout(id);
  }, [phase, sessionKey, setSession]);

  // ─── The browser asks before the page of a call placed or on is left ───
  const leavingEndsIt = !!phase && phase !== 'incoming' && phase !== 'ended';
  useEffect(() => {
    if (!leavingEndsIt) return;
    const ask = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ''; };
    window.addEventListener('beforeunload', ask);
    return () => window.removeEventListener('beforeunload', ask);
  }, [leavingEndsIt]);

  // ─── Leaving the page ends this tab's call (the webhook would, later) ───
  useEffect(() => {
    if (!callId) return;
    const mine = phase === 'outgoing' || phase === 'connecting' || phase === 'active';
    if (!mine) return;
    const onExit = () => teamCallsApi.hangupOnExit(callId);
    window.addEventListener('pagehide', onExit);
    return () => window.removeEventListener('pagehide', onExit);
  }, [callId, phase]);

  // ─── The caller's ringback: only once the callee's phone or tab rang ───
  // Until a phone or a tab of the callee says it rang (`rang_at`), the
  // caller's window says "Calling…" and plays nothing (owner, 2026-11-04).
  const callerRinging = session?.role === 'caller' && phase === 'outgoing' && !!session.call?.rang_at;
  useEffect(() => {
    if (!callerRinging) return;
    startTeamRingback();
    return () => stopTeamRingback('ring_over');
  }, [callerRinging]);

  // ─── Actions ───
  const place = useCallback(async (input: { workspaceId: string; peer: TeamCallPeer; channel: TeamCallChannel }) => {
    const current = sessionRef.current;
    if (current && current.phase !== 'ended') return;
    askNotificationPermissionOnce();
    const key = nextKey();
    heldRingRef.current = null;
    setSession({
      key,
      call: null,
      role: 'caller',
      channel: input.channel,
      peer: input.peer,
      workspaceId: input.workspaceId,
      phase: 'placing',
      withCamera: input.channel === 'video',
      notice: null,
    });
    // In the click's own turn, so the browser lets the page play the
    // ringback later, once the callee's phone or tab rang (rang_at).
    primeCallAudio();
    try {
      const call = await teamCallsApi.place({
        workspace_id: input.workspaceId,
        callee_id: input.peer.user_id,
        channel: input.channel,
      });
      const s = sessionRef.current;
      if (!s || s.key !== key) {
        // Hung up while it was being placed.
        doneRef.current.add(call.id);
        await teamCallsApi.hangup(call.id).catch(() => { /* the ring times out */ });
        return;
      }
      const peer = call.peer?.name || call.peer?.avatar_url ? call.peer : input.peer;
      const earlyRang = earlyRangRef.current.get(call.id) ?? null;
      earlyRangRef.current.clear();
      setSession({ ...s, call: { ...call, rang_at: call.rang_at ?? earlyRang }, peer, phase: 'outgoing' });
      if (call.state !== 'ringing') apply(call);
    } catch (err) {
      stopTeamRingback('place_failed');
      const s = sessionRef.current;
      if (s && s.key === key) setSession(null);
      // The ring heard meanwhile rings now. A refusal because of that very
      // ring needs no words; any other reason is still said.
      const held = heldRingRef.current;
      heldRingRef.current = null;
      if (held) await consider(held, 'ringing');
      const now = sessionRef.current;
      if (err instanceof TeamCallApiError && err.code === 'caller_busy'
        && held && now?.call?.id === held && now.phase === 'incoming') return;
      const name = peerDisplayName(input.peer, fallbackName());
      toast.error(tRef.current(teamCallErrorKey(err), { name }));
    }
  }, [apply, consider, setSession, fallbackName]);

  const accept = useCallback(async (withCamera: boolean) => {
    const s = sessionRef.current;
    if (!s || s.phase !== 'incoming' || !s.call) return;
    const callId = s.call.id;
    const deviceId = teamCallDeviceId();
    hangUpAfterAnswerRef.current = false;
    stopRingtone('answering');
    setSession({ ...s, phase: 'answering', withCamera: s.channel === 'video' && withCamera });
    let call: TeamCall | null = null;
    let lost = false;
    try {
      call = await teamCallsApi.accept(callId, deviceId);
    } catch (err) {
      if (err instanceof TeamCallApiError && err.code === 'not_ringing') {
        const now = err.call;
        if (now && (now.state === 'connecting' || now.state === 'active') && now.answered_device_id === deviceId) {
          call = now; // a retried answer of this tab's own
        } else {
          lost = true;
          call = now;
        }
      } else {
        // The answer may have gone through even though its reply did not
        // arrive (a network drop): the call says whether this tab won.
        let now: TeamCall | null = null;
        try { now = await teamCallsApi.get(callId); } catch { now = null; }
        if (now && (now.state === 'connecting' || now.state === 'active') && now.answered_device_id === deviceId) {
          call = now;
        } else {
          const current = sessionRef.current;
          if (current?.key === s.key) {
            doneRef.current.add(callId);
            setSession(null);
            toast.error(tRef.current(teamCallErrorKey(err), { name: peerDisplayName(s.peer, fallbackName()) }));
          }
          return;
        }
      }
    }
    const current = sessionRef.current;
    if (!current || current.key !== s.key) return;
    if (!lost && call && call.answered_device_id && call.answered_device_id !== deviceId) lost = true;
    if (lost || !call) {
      // Answered on another tab or phone, declined there, or over.
      if (call && (call.outcome === 'missed' || call.outcome === 'cancelled')) tellMissed(call, s.peer);
      finish(current, call, null);
      return;
    }
    if (hangUpAfterAnswerRef.current) {
      // The member hung up while the answer was in flight, and this tab won.
      hangUpAfterAnswerRef.current = false;
      finish(current, call, null);
      await teamCallsApi.hangup(callId).catch(() => { /* the room check ends it */ });
      return;
    }
    setSession({ ...current, call, phase: 'connecting' });
  }, [setSession, finish, fallbackName, tellMissed]);

  const decline = useCallback(async () => {
    const s = sessionRef.current;
    if (!s || s.phase !== 'incoming' || !s.call) return;
    const id = s.call.id;
    finish(s, s.call, null);
    try {
      await teamCallsApi.decline(id);
    } catch { /* idempotent; the ring times out otherwise */ }
  }, [finish]);

  const hangUp = useCallback(async () => {
    const s = sessionRef.current;
    if (!s) return;
    if (s.phase === 'ended') { setSession(null); return; }
    if (s.phase === 'incoming') { await decline(); return; }
    if (s.phase === 'answering') {
      // Wait for the verdict: hang up only if this tab's answer won.
      hangUpAfterAnswerRef.current = true;
      return;
    }
    if (s.phase === 'placing' || !s.call) {
      // The placement's answer hangs the call up (placeCall).
      silence('cancelled');
      setSession(null);
      return;
    }
    const id = s.call.id;
    const talking = s.phase === 'connecting' || s.phase === 'active';
    finish(s, s.call, talking ? { key: 'teamCall.ended' } : null);
    try {
      await teamCallsApi.hangup(id);
    } catch { /* idempotent; the webhook or the room check ends it */ }
  }, [decline, finish, setSession, silence]);

  const placeCall = useCallback((input: Parameters<typeof place>[0]) => {
    const placing = place(input);
    inFlightRef.current = placing;
    return placing;
  }, [place]);

  const answer = useCallback((withCamera: boolean) => {
    const answering = accept(withCamera);
    inFlightRef.current = answering;
    return answering;
  }, [accept]);

  // ─── Leaving the panel (signing out, or a page outside it) ───
  // The page itself stays, so no pagehide comes: this tab's call is hung up
  // here, one still being placed or answered as soon as the server says it
  // is. A ring here is left to the member's other tabs and phones. A sign-out
  // waits for it, because the hang-up needs the session (beforeSignOut.ts).
  const leaveRef = useRef<() => Promise<void>>(async () => undefined);
  leaveRef.current = async () => {
    const s = sessionRef.current;
    if (s && s.phase !== 'incoming' && s.phase !== 'ended') await hangUp();
    // Also one the member hung up while it was being placed.
    await inFlightRef.current;
  };
  useEffect(() => {
    const off = beforeSignOut(() => leaveRef.current());
    return () => {
      off();
      stopRingtone('unmount');
      stopTeamRingback('unmount');
      void leaveRef.current();
    };
  }, []);

  const markJoined = useCallback(() => {
    const s = sessionRef.current;
    if (s && s.phase === 'connecting') patch(s.key, { phase: 'active' });
  }, [patch]);

  const failJoin = useCallback(async (err: unknown) => {
    const s = sessionRef.current;
    if (!s || !s.call || (s.phase !== 'connecting' && s.phase !== 'active')) return;
    const id = s.call.id;
    const key = teamCallErrorKey(err);
    finish(s, s.call, { key: key === 'teamCall.errors.generic' ? 'teamCall.errors.connectFailed' : key });
    try {
      await teamCallsApi.hangup(id);
    } catch { /* the room check ends it */ }
  }, [finish]);

  const removedFromRoom = useCallback(() => {
    // Their place in the workspace may be gone with it, and the realtime
    // channel too: the room is the first to say so.
    const s = sessionRef.current;
    if (s?.phase === 'connecting' || s?.phase === 'active') finish(s, s.call, { key: 'teamCall.ended' });
  }, [finish]);

  const dismiss = useCallback(() => {
    const s = sessionRef.current;
    if (s?.phase === 'ended') setSession(null);
  }, [setSession]);

  const onOverlayFail = useCallback(() => {
    // The call screens could not be downloaded: do not leave a ring nobody
    // can answer here (the member's other tabs and phones go on ringing).
    const s = sessionRef.current;
    if (!s) return;
    if (s.phase === 'incoming') {
      finish(s, s.call, null);
    } else if (s.phase !== 'ended') {
      void hangUp();
    }
    toast.error(tRef.current('teamCall.errors.connectFailed'));
  }, [finish, hangUp]);

  const value = useMemo<TeamCallContextValue>(() => ({
    session,
    placeCall,
    answer,
    decline,
    hangUp,
    markJoined,
    failJoin,
    removedFromRoom,
    dismiss,
    ringShown,
  }), [session, placeCall, answer, decline, hangUp, markJoined, failJoin, removedFromRoom, dismiss, ringShown]);

  return (
    <TeamCallContext.Provider value={value}>
      {children}
      {session && (
        <OverlayBoundary key={session.key} onFail={onOverlayFail}>
          <Suspense fallback={null}>
            <LazyOverlay />
          </Suspense>
        </OverlayBoundary>
      )}
    </TeamCallContext.Provider>
  );
}

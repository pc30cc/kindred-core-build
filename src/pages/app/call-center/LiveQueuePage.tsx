/**
 * Call Center — operator Live Desk.
 *
 * Three columns with fixed roles, never rearranged: the queue on one side,
 * the call being handled in the middle, the visitor's context on the other.
 * An operator learns where to look once and then stops looking.
 *
 * Everything done during a call (mute, camera, devices, record, transfer,
 * hang up) lives in ONE toolbar inside the media console. There is no second
 * place to look and no decorative control that does nothing.
 *
 * Every colour comes from the semantic tokens via
 * `@/features/calls/callCenterUi` — `success`, `warning`, `destructive`,
 * `info` — so the desk sits in the same light surface as the rest of the
 * product and follows the theme instead of hardcoding a palette.
 *
 * All backend vocabulary (call state, end reason, timeline event type,
 * recording state) goes through `@/features/calls/callLabels`, so the desk
 * reads in the operator's own language instead of leaking raw codes.
 */
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { VisitorNetworkCard, VisitorNetworkInline } from '@/features/visitors/VisitorNetworkCard';
import { useVisitorNetworkBatchBySession } from '@/hooks/useVisitorNetwork';
import { useGeoEnrichmentRealtime } from '@/hooks/useGeoEnrichmentRealtime';
import {
  useCallCenterQueue, useCallCenterCall, useCallCenterOverview,
  useCallCenterSettings, useCallCenterCalls, useCallCenterCapabilities,
} from '@/hooks/useCallCenter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Separator } from '@/components/ui/separator';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { callCenterApi, waitingSince } from '@/lib/call-center-api';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import { toast } from '@/hooks/use-toast';
import {
  Phone, Video, Globe, Headphones, RadioTower, Inbox, PhoneOff,
  PhoneCall, AlertTriangle, Loader2, Search, Clock, User, Mail, Smartphone,
  Copy, Check, ChevronRight, Activity, FileText, History, ArrowUp, ArrowDown,
  Disc, Timer,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { copyText } from '@/lib/clipboard';
import { Link, useParams } from 'react-router-dom';
import { callsPutAway, handOverOffer, keepCallsPutAway } from '@/features/calls/deskCallMemory';
import { DeskCallConsole } from '@/features/calls/DeskCallConsole';
import { CallGoesOnWith, handOverOf } from '@/features/calls/handOver';
import { DeskCallSlot, useDeskCall } from '@/features/calls/DeskCallContext';
import { useAuth } from '@/features/auth/AuthContext';
import { isWorkspaceAdmin, useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useTranslation } from '@/i18n';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { contactDisplayName } from '@/lib/contact-display';
import { formatTime, formatTimeOrDay } from '@/lib/date';
import { toLatinDigits } from '@/lib/persian-digits';
import {
  callActionErrorMessage, callEventLabel, callStateLabel, endReasonLabel,
  recordingReasonLabel, recordingStateLabel,
} from '@/features/calls/callLabels';
import { TransferCallDialog } from '@/features/calls/TransferCallDialog';
import { CallNotesPanel } from '@/features/calls/CallNotesPanel';
import {
  EmptyState, LiveDot, Panel, PanelSkeleton, SectionHeading, StatusChip, ToneBar,
  TONE_DOT, TONE_TEXT, type Tone,
} from '@/features/calls/callCenterUi';
import { pageLinkLabel, visitorPageUrl } from '../../../../shared/callCenter/visitorPageUrl';

/** SLA threshold, in seconds, after which a waiting call counts as breached. */
const SLA_BREACH_SECONDS = 180;
const SLA_WARN_SECONDS = 60;

/**
 * Compact recording chip for the call header.
 *
 * Reads the per-call `metadata.recording.state` when there is one, and falls
 * back to the workspace capability so an operator still sees *why* recording
 * is unavailable before a call has any recording metadata at all.
 */
function RecordingBadge({
  capability,
  meta,
}: {
  capability?: { effective_enabled?: boolean; reason?: string } | null;
  meta?: { state?: string } | null;
}) {
  const { t } = useTranslation();
  const state = meta?.state;
  const effective = !!capability?.effective_enabled;

  let label: string;
  let tone: Tone = 'neutral';
  if (!effective) {
    label = t('callCenter.rec.offBecause', { reason: recordingReasonLabel(t, capability?.reason) });
  } else if (state === 'consent_pending') {
    label = recordingStateLabel(t, 'consent_pending'); tone = 'warning';
  } else if (state === 'recording') {
    label = recordingStateLabel(t, 'recording'); tone = 'danger';
  } else if (state === 'failed') {
    label = recordingStateLabel(t, 'failed'); tone = 'danger';
  } else if (state === 'available') {
    label = recordingStateLabel(t, 'available'); tone = 'success';
  } else if (state === 'pending' || state === 'finalizing') {
    label = recordingStateLabel(t, state); tone = 'warning';
  } else {
    label = recordingStateLabel(t, 'ready'); tone = 'success';
  }

  return (
    // The reason may be a whole sentence: it goes on in a second line.
    <StatusChip tone={tone} icon={Disc} pulse={state === 'recording'} className="max-w-full whitespace-normal rounded-2xl text-start">
      {label}
    </StatusChip>
  );
}

function urgencyTone(iso: string): Tone {
  const sec = (Date.now() - new Date(iso).getTime()) / 1000;
  if (sec > SLA_BREACH_SECONDS) return 'danger';
  if (sec > SLA_WARN_SECONDS) return 'warning';
  return 'success';
}

/**
 * A desk counter.
 *
 * In the cockpit these sit on the top rail and are read at a glance, so the
 * figure is large and monospaced-by-numerals and the caption sits under it.
 */
function DeskStat({
  label, value, icon: Icon, tone = 'neutral',
}: {
  label: string;
  value: React.ReactNode;
  icon?: React.ComponentType<{ className?: string }>;
  tone?: Tone;
}) {
  return (
    <div className="flex min-w-[92px] items-center gap-2.5 rounded-lg bg-muted/40 px-3 py-2 ring-1 ring-border/60">
      {Icon && <Icon className={cn('h-4 w-4 shrink-0 opacity-80', TONE_TEXT[tone])} />}
      <div className="leading-tight">
        <div className="text-[9px] font-medium uppercase tracking-wider text-muted-foreground">{label}</div>
        <div className={cn('text-base font-semibold tabular-nums', TONE_TEXT[tone])}>{value}</div>
      </div>
    </div>
  );
}

/** `m:ss` elapsed clock — locale-neutral by design so column widths stay stable. */
function clock(totalSeconds: number) {
  const s = Math.max(0, Math.floor(totalSeconds));
  const m = Math.floor(s / 60);
  return `${m}:${(s % 60).toString().padStart(2, '0')}`;
}
function elapsedSince(iso: string) {
  return Math.floor((Date.now() - new Date(iso).getTime()) / 1000);
}

function CopyButton({ text }: { text: string }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={async (e) => {
        e.stopPropagation();
        if (!(await copyText(text))) {
          toast({ title: t('common.copyFailed'), variant: 'destructive' });
          return;
        }
        setCopied(true);
        setTimeout(() => setCopied(false), 1200);
      }}
      className="opacity-60 transition-opacity hover:opacity-100"
      title={copied ? t('callCenter.desk.copied') : t('callCenter.desk.copy')}
      aria-label={t('callCenter.desk.copy')}
    >
      {copied ? <Check className="h-3 w-3 text-success" /> : <Copy className="h-3 w-3" />}
    </button>
  );
}

/** Earlier calls from the same visitor — the context an operator opens with. */
function VisitorCallHistory({
  workspaceId,
  currentCallId,
  sessionId,
  email,
  phone,
  logHref,
}: {
  workspaceId: string | undefined;
  currentCallId: string;
  sessionId: string | null;
  email: string | null;
  phone: string | null;
  logHref: string;
}) {
  const { t } = useTranslation();
  // The server looks through every call, not the newest page of the log.
  const earlier = useCallCenterCalls(workspaceId, { sameVisitorAs: currentCallId, limit: 50 });
  const { data } = earlier;

  const history = useMemo(() => {
    const all = data?.calls || [];
    return all
      .filter((c) => {
        if (c.id === currentCallId) return false;
        if (sessionId && c.visitor_session_id === sessionId) return true;
        if (email && c.visitor_email === email) return true;
        if (phone && c.visitor_phone === phone) return true;
        return false;
      })
      .slice(0, 8);
  }, [data, currentCallId, sessionId, email, phone]);

  if (!data) {
    return (
      <ReadPending
        query={earlier}
        skeleton={<p className="text-xs text-muted-foreground">{t('callCenter.history.loading')}</p>}
      />
    );
  }
  if (history.length === 0) {
    return <p className="text-xs text-muted-foreground">{t('callCenter.history.empty')}</p>;
  }

  return (
    <div className="space-y-1.5">
      <ul className="space-y-1">
        {history.map((c) => (
          <li key={c.id} className="flex items-center gap-2 text-xs">
            {c.call_type === 'video'
              ? <Video className="h-3 w-3 shrink-0 text-muted-foreground" />
              : <Phone className="h-3 w-3 shrink-0 text-muted-foreground" />}
            <span className="truncate">{callStateLabel(t, c.state)}</span>
            <span className="ms-auto shrink-0 tabular-nums text-muted-foreground">
              {c.duration_seconds ? clock(c.duration_seconds) : t('callCenter.history.noDuration')}
            </span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{formatTimeOrDay(c.created_at)}</span>
          </li>
        ))}
      </ul>
      <Button asChild size="sm" variant="ghost" className="h-6 px-1 text-[11px]">
        <Link to={logHref}>{t('callCenter.history.viewAll')}</Link>
      </Button>
    </div>
  );
}

export default function LiveQueuePage() {
  const { t, locale } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const { slug } = useParams();
  const base = `/${slug}/call-center`;
  const line = useCallCenterQueue(workspace?.id);
  const { data } = line;
  // Calls are answered by the second here: rows that could not be read again
  // stay on the screen, and the page says that it is not live.
  const lineRead = pollState(line);
  const { data: overview } = useCallCenterOverview(workspace?.id);
  const { data: settingsBundle } = useCallCenterSettings(workspace?.id);
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [selectedCallId, setSelectedCallId] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const [channelFilter, setChannelFilter] = useState<'all' | 'voice' | 'video'>('all');
  const [sortMode, setSortMode] = useState<'wait_desc' | 'wait_asc'>('wait_desc');
  const [contextTab, setContextTab] = useState<'contact' | 'timeline' | 'notes'>('contact');
  // The call this operator is on goes on above the page (DeskCallContext):
  // the desk only shows it, whatever is selected, opened or left here.
  const { user } = useAuth();
  // What this member's role may do with a call (the server's own rules); an
  // older backend says nothing, and refuses what it must.
  const { data: caps } = useCallCenterCapabilities(workspace?.id);
  const mayOperate = caps?.viewer_may_operate !== false;
  const { data: role } = useWorkspaceRole(workspace?.id);
  const mayDeclineForAll = caps?.viewer_may_decline_for_all !== false;
  const { call: deskCall, wrapUp, start: startCall, closeWrapUp, leaveWrapUp } = useDeskCall();
  const accepted = deskCall?.workspaceId === workspace?.id ? deskCall : null;
  const wrapUpCallId = wrapUp && wrapUp.workspaceId === workspace?.id ? wrapUp.callId : null;
  useEffect(() => leaveWrapUp, [leaveWrapUp]);
  /** The call the desk is about: the one that is on, then its wrap-up, else the selected row. */
  const pinnedCallId = accepted?.callId ?? wrapUpCallId;
  const shownCallId = pinnedCallId ?? selectedCallId;
  const shownCall = useCallCenterCall(workspace?.id, shownCallId);
  const { data: detail } = shownCall;
  const [, force] = useState(0);
  useEffect(() => { const timer = setInterval(() => force((n) => n + 1), 1000); return () => clearInterval(timer); }, []);

  const transferEnabled = (settingsBundle as { platform?: { call_transfer_enabled?: boolean } } | undefined)
    ?.platform?.call_transfer_enabled !== false;

  /**
   * Every call this operator may answer: the calls in progress a colleague
   * handed to them first, then the line. A row with `accepted_at` is a call
   * in progress: it is answered (the operator joins its room); only one
   * handed to them by name is declined, which gives it to the others.
   */
  const wholeQueue = useMemo(() => [...(data?.handed_over || []), ...(data?.queue || [])], [data]);
  // Waiting calls this operator declined, where a Decline is theirs alone
  // (`mayDeclineForAll`), and hand-overs they refused: off this desk, still
  // ringing for the others. A call handed over later is news of its own.
  const [putAway, setPutAway] = useState(callsPutAway);
  const rawQueue = useMemo(
    () => wholeQueue.filter((q) => !putAway.includes(
      q.accepted_at ? handOverOffer(q.call_session_id, q.last_routing_at) : q.call_session_id,
    )),
    [wholeQueue, putAway],
  );
  const awayCount = wholeQueue.length - rawQueue.length;
  const putCallsAway = (ids: string[]) => { keepCallsPutAway(ids); setPutAway(ids); };

  /** A call in progress a colleague handed to this operator by name: answered or refused, by them alone. */
  const offeredToMe = (callId: string) => !!data?.handed_over?.some((q) => q.call_session_id === callId);

  // Operator-side new-call notification sound. Plays a short chime whenever
  // a fresh entry appears in the queue, a call handed over included
  // (governed by platform setting).
  const knownCallIdsRef = useRef<{ set: Set<string>; primed: boolean }>({ set: new Set(), primed: false });
  useEffect(() => {
    const enabled = (settingsBundle as { platform?: { operator_new_call_sound_enabled?: boolean } } | undefined)
      ?.platform?.operator_new_call_sound_enabled !== false;
    if (!enabled) return;
    // A call handed over is news again, though it was in the line before.
    const ids = rawQueue.filter((q) => q.call_session_id)
      .map((q) => (q.accepted_at ? `${q.call_session_id}@${q.last_routing_at}` : q.call_session_id));
    const r = knownCallIdsRef.current;
    if (!r.primed) {
      r.primed = true;
      ids.forEach((id) => r.set.add(id));
      return;
    }
    const fresh = ids.filter((id) => !r.set.has(id));
    ids.forEach((id) => r.set.add(id));
    if (fresh.length === 0) return;
    // Play a soft two-tone chime via Web Audio.
    try {
      const C = (window as unknown as { AudioContext?: typeof AudioContext; webkitAudioContext?: typeof AudioContext })
        .AudioContext
        || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!C) return;
      const ctx = new C();
      if (ctx.state === 'suspended' && ctx.resume) { try { void ctx.resume(); } catch { /* */ } }
      const t0 = ctx.currentTime;
      [{ f: 880, at: 0 }, { f: 1175, at: 0.18 }].forEach((n) => {
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(n.f, t0 + n.at);
        g.gain.setValueAtTime(0.0001, t0 + n.at);
        g.gain.exponentialRampToValueAtTime(0.15, t0 + n.at + 0.03);
        g.gain.exponentialRampToValueAtTime(0.0001, t0 + n.at + 0.32);
        osc.connect(g).connect(ctx.destination);
        osc.start(t0 + n.at);
        osc.stop(t0 + n.at + 0.4);
      });
      setTimeout(() => { try { void ctx.close(); } catch { /* */ } }, 1200);
    } catch { /* swallow */ }
  }, [rawQueue, settingsBundle]);

  /**
   * A call in progress that is this operator's, or that they handed over and
   * no colleague has taken yet, and is not open here (the page was reloaded,
   * or they answered on another device): answering it again joins its room.
   */
  const { data: activeCalls } = useCallCenterCalls(
    workspace?.id, { status: 'active', limit: 200 }, { refetchInterval: 10_000 },
  );
  const handedOverByMe = (data?.still_on ?? []).flatMap((q) => q.call_session ?? []);
  const callToReturnTo = deskCall || !user?.id ? null : [
    ...(activeCalls?.calls ?? []).filter((c) => c.assigned_agent_id === user.id), ...handedOverByMe,
  ].find(
    (c) => c.state === 'active'
      && !rawQueue.some((q) => q.call_session_id === c.id)
      // The list is read less often than the call on screen, which may be over.
      && !(detail?.call.id === c.id && detail.call.state !== 'active'),
  ) ?? null;

  const queue = useMemo(() => {
    const q = rawQueue.filter((entry) => {
      const c = entry.call_session ?? null;
      if (channelFilter !== 'all') {
        const ch = entry.channel || (c?.call_type === 'video' ? 'video' : 'voice');
        if (channelFilter === 'video' && ch !== 'video') return false;
        if (channelFilter === 'voice' && ch === 'video') return false;
      }
      if (search.trim()) {
        const needle = search.trim().toLowerCase();
        const hay = [
          c?.visitor_name, c?.visitor_email, c?.visitor_phone, c?.subject, c?.page_title, c?.page_url,
        ].filter(Boolean).join(' ').toLowerCase();
        if (!hay.includes(needle)) return false;
      }
      return true;
    });
    q.sort((a, b) => {
      const ta = new Date(waitingSince(a)).getTime();
      const tb = new Date(waitingSince(b)).getTime();
      return sortMode === 'wait_desc' ? ta - tb : tb - ta;
    });
    return q;
  }, [rawQueue, channelFilter, search, sortMode]);

  // ONE batched network read for the whole page (queue rows + the selected
  // call's detail panel) — never one request per row.
  const queueSessionIds = useMemo(
    () =>
      rawQueue.map(
        (q) =>
          q.call_session?.visitor_session_id
          || (q as { visitor_session_id?: string | null }).visitor_session_id
          || null,
      ),
    [rawQueue],
  );
  const { data: networkBySession } = useVisitorNetworkBatchBySession(workspace?.id, queueSessionIds);
  // Refresh IP/geo once async enrichment lands (reuses the visitors channel).
  useGeoEnrichmentRealtime(workspace?.id);
  const selectedSessionId =
    (detail?.call as { visitor_session_id?: string | null } | undefined)?.visitor_session_id
    || rawQueue.find((q) => q.call_session_id === shownCallId)?.call_session?.visitor_session_id
    || null;
  const selectedProfile = selectedSessionId ? networkBySession?.[selectedSessionId] ?? null : null;
  // The caller's page, linked only on the site the call came from
  // (shared/callCenter/visitorPageUrl.ts): the request body is theirs to write.
  const selectedPage = detail ? visitorPageUrl(detail.call.page_url, detail.call.origin) : null;

  // Queue analytics, read against the clock on every tick: a caller waiting
  // alone changes no row, and still waits longer.
  const queueStats = (() => {
    if (rawQueue.length === 0) return { count: 0, longest: 0, avg: 0, voice: 0, video: 0, breached: 0 };
    const waits = rawQueue.map((q) => elapsedSince(waitingSince(q)));
    const longest = Math.max(...waits);
    const avg = Math.round(waits.reduce((a, b) => a + b, 0) / waits.length);
    const voice = rawQueue.filter((q) => (q.channel || 'voice') !== 'video').length;
    const video = rawQueue.length - voice;
    const breached = waits.filter((w) => w > SLA_BREACH_SECONDS).length;
    return { count: rawQueue.length, longest, avg, voice, video, breached };
  })();

  // Auto-select first queue item — done in effect, not during render
  useEffect(() => {
    if (queue.length === 0) {
      if (selectedCallId) setSelectedCallId(null);
      return;
    }
    const stillThere = selectedCallId && queue.some((q) => q.call_session_id === selectedCallId);
    if (!stillThere) {
      setSelectedCallId(queue[0]?.call_session_id ?? null);
    }
  }, [queue, selectedCallId]);

  // One call at a time: a second answer would leave the first visitor alone.
  const answeringRef = useRef(false);
  const cannotAnswer = !!deskCall || busy !== null;
  /** `back`: into a call that is theirs already, never one a colleague has by now. */
  async function accept(callId: string, back = false) {
    if (!workspace || deskCall || answeringRef.current) return;
    answeringRef.current = true;
    setBusy(callId);
    try {
      const r = await callCenterApi.acceptCall(workspace.id, callId, back);
      const connect = r.connect;
      // The row that was answered is the authoritative source for the call
      // type: `detail` may be of another selection.
      const row = rawQueue.find((q) => q.call_session_id === callId)?.call_session
        ?? (callToReturnTo?.id === callId ? callToReturnTo : detail?.call.id === callId ? detail.call : null);
      if (connect && r.token) {
        startCall({
          workspaceId: workspace.id,
          slug: slug ?? '',
          callId,
          callType: row?.call_type || 'voice',
          visitorName: row?.visitor_name || row?.visitor_email || row?.visitor_phone || null,
          token: r.token,
          connect,
        }, DeskCallConsole);
        if (!connect.supported) {
          toast({
            title: t('callCenter.desk.acceptedNoMedia'),
            description: connect.reason || t('callCenter.desk.acceptedNoMediaHint'),
            variant: 'destructive',
          });
        }
      }
      qc.invalidateQueries({ queryKey: ['call-center'] });
    } catch (e: unknown) {
      toast({
        title: t('callCenter.desk.acceptFailed'),
        description: callActionErrorMessage(t, e),
        variant: 'destructive',
      });
    } finally { answeringRef.current = false; setBusy(null); }
  }

  async function reject(callId: string) {
    if (!workspace) return;
    // A call a colleague hands to this operator is theirs to refuse, whatever
    // their role: it goes to the others.
    if (!mayDeclineForAll && !offeredToMe(callId)) {
      putCallsAway([...putAway, callId]);
      toast({ title: t('callCenter.desk.putAway'), description: t('callCenter.desk.putAwayHint') });
      return;
    }
    setBusy(callId);
    const refused = data?.handed_over?.find((q) => q.call_session_id === callId);
    try {
      const { offered_since: since } = await callCenterApi.rejectCall(workspace.id, callId);
      // The offer they refused, and the one the others have from now on.
      if (refused) putCallsAway([...putAway, ...[refused.last_routing_at, since].filter(Boolean).map((at) => handOverOffer(callId, at))]);
      qc.invalidateQueries({ queryKey: ['call-center'] });
    } catch (e: unknown) {
      toast({
        title: t('callCenter.desk.rejectFailed'),
        description: callActionErrorMessage(t, e),
        variant: 'destructive',
      });
    } finally { setBusy(null); }
  }

  async function endActive(callId: string) {
    if (!workspace) return;
    try {
      await callCenterApi.endCall(workspace.id, callId);
      qc.invalidateQueries({ queryKey: ['call-center'] });
    } catch (e: unknown) {
      toast({
        title: t('callCenter.desk.endFailed'),
        description: callActionErrorMessage(t, e),
        variant: 'destructive',
      });
    }
  }

  const callMeta = (detail?.call as { metadata?: Record<string, unknown> } | undefined)?.metadata || {};
  const preCall = (callMeta.pre_call_form || callMeta.preCallForm) as Record<string, unknown> | null;
  const recordingMeta = callMeta.recording as { state?: string } | undefined;
  const isActive = !!detail && ['active', 'ringing', 'connecting'].includes(detail.call.state);

  /** The selected call is in progress and was handed over: this operator may take it. */
  const handedOverToMe = isActive && accepted?.callId !== detail.call.id
    && rawQueue.some((q) => q.call_session_id === detail.call.id && !!q.accepted_at);
  // It goes on without this operator: they handed it over, or a colleague has
  // it. Nothing here moves or ends it (a lead may end it from the call log).
  const goesOnElsewhere = isActive && ((!!detail.call.assigned_agent_id && detail.call.assigned_agent_id !== user?.id)
    || !!handOverOf(detail.call, detail.events, user?.id));
  const canAnswer = !!detail && mayOperate && (detail.call.state === 'pending' || handedOverToMe);

  const visitorLabel = detail
    ? detail.call.visitor_name
      || detail.call.visitor_email
      || detail.call.visitor_phone
      || t('callCenter.common.anonymousVisitor')
    : '';
  return (
    <TooltipProvider delayDuration={200}>
    {/* Three columns share one screen's height from `lg` up; below it they lie
        under each other, as tall as they are, and the page scrolls. */}
    <div data-page="call-center-live" className="flex flex-col gap-3 lg:h-full">
      {/* ── Top rail ───────────────────────────────────────────────────
          Identity of the room on the left, the numbers that decide what an
          operator does next on the right. Everything else on this page is
          about ONE call; this strip is about the whole floor. */}
      <Panel
        flush
        // On a phone the calls come first: the numbers follow them.
        className={cn('relative overflow-hidden border-border/60', (rawQueue.length > 0 || callToReturnTo || pinnedCallId) && 'max-md:order-last')}
      >
        <div className="pointer-events-none absolute -top-16 -end-10 h-40 w-40 rounded-full bg-primary/15 blur-3xl" />
        <div className="relative flex flex-wrap items-center gap-x-4 gap-y-2 p-3">
          <div className="flex items-center gap-2.5">
            <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-primary/15 text-primary ring-1 ring-primary/25">
              <Headphones className="h-4 w-4" />
            </span>
            <div className="leading-tight">
              <div className="text-sm font-semibold">{t('callCenter.queue.liveDesk')}</div>
              <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-muted-foreground">
                <LiveDot tone={lineRead.isError ? 'warning' : data ? 'success' : 'neutral'} pulse={!!data && !lineRead.isError} />
                <RadioTower className="h-3 w-3" />
                {lineRead.isError
                  ? <span role="status" className="text-warning">{t('callCenter.queue.notLive')}</span>
                  : t('callCenter.queue.livePolling')}
              </div>
            </div>
          </div>

          <div className="ms-auto flex flex-wrap gap-1.5">
            <DeskStat
              label={t('callCenter.queue.chips.waiting')} icon={Inbox}
              value={overview?.waiting_calls ?? (data ? rawQueue.length : '—')}
              tone={(overview?.waiting_calls ?? 0) > 0 ? 'warning' : 'neutral'}
            />
            <DeskStat
              label={t('callCenter.queue.chips.active')} icon={Activity}
              value={overview ? overview.active_calls ?? 0 : '—'}
              tone={(overview?.active_calls ?? 0) > 0 ? 'success' : 'neutral'}
            />
            <DeskStat
              label={t('callCenter.queue.chips.longestWait')} icon={Timer}
              value={queueStats.count > 0 ? clock(queueStats.longest) : '—'}
              tone={queueStats.longest > SLA_BREACH_SECONDS ? 'danger'
                : queueStats.longest > SLA_WARN_SECONDS ? 'warning' : 'neutral'}
            />
            <DeskStat
              label={t('callCenter.queue.chips.slaBreached')} icon={AlertTriangle}
              value={data ? queueStats.breached : '—'}
              tone={queueStats.breached > 0 ? 'danger' : 'neutral'}
            />
            <DeskStat
              label={t('callCenter.queue.chips.missedToday')} icon={PhoneOff}
              value={overview ? overview.missed_today ?? 0 : '—'}
              tone={(overview?.missed_today ?? 0) > 0 ? 'danger' : 'neutral'}
            />
            <DeskStat
              label={t('callCenter.queue.chips.today')} icon={PhoneCall}
              value={overview ? overview.today_calls ?? 0 : '—'} tone="primary"
            />
            <DeskStat
              label={t('callCenter.queue.chips.callsService')} icon={RadioTower}
              value={!overview ? '—' : overview.provider?.ready ? t('callCenter.queue.chips.ready') : t('callCenter.queue.chips.down')}
              tone={!overview ? 'neutral' : overview.provider?.ready ? 'success' : 'danger'}
            />
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-1 gap-3 lg:min-h-0 lg:flex-1 lg:grid-cols-[340px_minmax(0,1fr)_340px]">
        {/* ── Queue ──────────────────────────────────────────────────── */}
        <Panel flush className="flex min-h-0 flex-col overflow-hidden">
          <div className="border-b border-border/60 bg-muted/20 px-3 pb-2 pt-3">
            <SectionHeading
              icon={Inbox}
              title={t('callCenter.queue.queueTitle')}
              count={
                queue.length !== rawQueue.length
                  ? `${queue.length}/${rawQueue.length}`
                  : queue.length || undefined
              }
              action={
                <Tooltip>
                  <TooltipTrigger asChild>
                    <Button
                      size="icon" variant="ghost" className="h-7 w-7"
                      onClick={() => setSortMode((m) => (m === 'wait_desc' ? 'wait_asc' : 'wait_desc'))}
                      aria-label={sortMode === 'wait_desc'
                        ? t('callCenter.queue.sortLongestFirst')
                        : t('callCenter.queue.sortNewestFirst')}
                    >
                      {sortMode === 'wait_desc' ? <ArrowDown className="h-3.5 w-3.5" /> : <ArrowUp className="h-3.5 w-3.5" />}
                    </Button>
                  </TooltipTrigger>
                  <TooltipContent side="left">
                    {sortMode === 'wait_desc' ? t('callCenter.queue.sortLongestFirst') : t('callCenter.queue.sortNewestFirst')}
                  </TooltipContent>
                </Tooltip>
              }
            />
            <div className="relative mt-2.5">
              <Search className="absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder={t('callCenter.queue.searchPlaceholder')}
                className="h-8 ps-8 text-xs"
              />
            </div>
            {/* Channel filter as a segmented track rather than three loose
                buttons — it is one choice, so it reads as one control. */}
            <div className="mt-2 flex rounded-lg bg-muted/60 p-0.5 ring-1 ring-border/60">
              {([
                { k: 'all', label: t('callCenter.queue.filterAll'), count: rawQueue.length },
                { k: 'voice', label: t('callCenter.queue.filterVoice'), count: queueStats.voice, icon: Phone },
                { k: 'video', label: t('callCenter.queue.filterVideo'), count: queueStats.video, icon: Video },
              ] as const).map((opt) => {
                const OptIcon = (opt as { icon?: React.ComponentType<{ className?: string }> }).icon;
                const on = channelFilter === opt.k;
                return (
                  <button
                    key={opt.k}
                    onClick={() => setChannelFilter(opt.k)}
                    className={cn(
                      'inline-flex flex-1 items-center justify-center gap-1.5 rounded-md py-1 text-[11px] transition-all',
                      on
                        ? 'bg-card font-semibold text-foreground shadow-[var(--shadow-card)]'
                        : 'text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {OptIcon ? <OptIcon className="h-3 w-3" /> : null}
                    {opt.label}
                    <span className="tabular-nums opacity-60">{data ? opt.count : '—'}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex-1 space-y-2 overflow-y-auto p-2">
            {callToReturnTo && (
              <div role="status" data-return-to-call className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3">
                <div className="text-xs font-semibold">{t('callCenter.desk.callStillOn')}</div>
                <div dir="auto" className="truncate text-sm font-medium">
                  {callToReturnTo.visitor_name || callToReturnTo.visitor_email || callToReturnTo.visitor_phone
                    || t('callCenter.common.anonymousVisitor')}
                </div>
                <p className="text-[11px] text-muted-foreground">{t('callCenter.desk.callStillOnHint')}</p>
                <Button size="sm" className="h-7 w-full text-xs max-md:h-11" onClick={() => accept(callToReturnTo.id, true)} disabled={cannotAnswer}>
                  {busy === callToReturnTo.id
                    ? <Loader2 className="h-3 w-3 animate-spin" />
                    : <><PhoneCall className="me-1 h-3 w-3" />{t('callCenter.desk.returnToCall')}</>}
                </Button>
              </div>
            )}
            {awayCount > 0 && (
              <button
                type="button"
                onClick={() => putCallsAway([])}
                className="w-full rounded-lg border border-dashed border-border px-3 py-1.5 text-center text-[11px] text-muted-foreground hover:text-foreground max-md:min-h-11"
              >
                {t('callCenter.desk.showPutAway', { n: awayCount })}
              </button>
            )}
            {!data && <ReadPending query={lineRead} skeleton={<PanelSkeleton rows={3} />} />}

            {data && rawQueue.length === 0 && (
              <EmptyState
                icon={Headphones}
                title={t('callCenter.queue.noCallsWaiting')}
                hint={t('callCenter.queue.noCallsHint')}
                action={isWorkspaceAdmin(role) ? (
                  <>
                    <Button asChild size="sm" variant="outline">
                      <Link to={`${base}/install`}>{t('callCenter.queue.installWidget')}</Link>
                    </Button>
                    <Button asChild size="sm" variant="ghost">
                      <Link to={`${base}/settings`}>{t('callCenter.queue.openSettings')}</Link>
                    </Button>
                  </>
                ) : undefined}
              />
            )}
            {queue.length === 0 && rawQueue.length > 0 && (
              <p className="p-6 text-center text-xs text-muted-foreground">
                {t('callCenter.queue.noMatches')}
              </p>
            )}

            {queue.map((q, idx) => {
              const c = q.call_session ?? null;
              const since = waitingSince(q);
              const tone = urgencyTone(since);
              const isSel = shownCallId === q.call_session_id;
              const isAccepted = accepted?.callId === q.call_session_id;
              const waitSec = elapsedSince(since);
              const slaPct = Math.min(100, (waitSec / SLA_BREACH_SECONDS) * 100);
              const isVideo = q.channel === 'video' || c?.call_type === 'video';
              const net = c?.visitor_session_id ? networkBySession?.[c.visitor_session_id] ?? null : null;
              // Same identity rule as the rest of the app: stable, geo-aware label.
              const name =
                c?.visitor_name ||
                c?.visitor_email ||
                c?.visitor_phone ||
                contactDisplayName(
                  null,
                  c?.contact_id ?? c?.visitor_session_id ?? q.call_session_id,
                  t,
                  net?.geo,
                  locale,
                );
              return (
                <div
                  key={q.id}
                  onClick={() => { if (!pinnedCallId) setSelectedCallId(q.call_session_id); }}
                  className={cn(
                    'group relative overflow-hidden rounded-xl border bg-card transition-all',
                    isSel
                      ? 'border-primary/60 shadow-[var(--shadow-glow)]'
                      : 'border-border/70',
                    !pinnedCallId && 'cursor-pointer',
                    !pinnedCallId && !isSel && 'hover:border-primary/40 hover:bg-muted/30',
                  )}
                >
                  {/* Urgency edge */}
                  <span className={cn('absolute inset-y-0 start-0 w-[3px]', TONE_DOT[tone])} />

                  <div className="p-3 ps-3.5">
                    <div className="flex items-start gap-2.5">
                      <div className="relative">
                        <ContactAvatar
                          name={name}
                          email={c?.visitor_email}
                          os={net?.device?.os}
                          device={net?.device?.device}
                          countryCode={net?.geo?.country_code}
                          size="sm"
                        />
                        <span
                          className={cn(
                            'absolute -bottom-0.5 -end-0.5 flex h-4 w-4 items-center justify-center rounded-full ring-2 ring-card',
                            isVideo ? 'bg-info text-info-foreground' : 'bg-success text-success-foreground',
                          )}
                        >
                          {isVideo ? <Video className="h-2.5 w-2.5" /> : <Phone className="h-2.5 w-2.5" />}
                        </span>
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <div dir="auto" className="truncate text-sm font-medium">{name}</div>
                          <span className="ms-auto rounded bg-muted px-1.5 py-0.5 text-[10px] tabular-nums text-muted-foreground">
                            #{idx + 1}
                          </span>
                        </div>
                        <div className="mt-0.5 flex items-center gap-2">
                          <span
                            className={cn(
                              'flex items-center gap-1 text-[11px] font-medium tabular-nums',
                              TONE_TEXT[tone],
                            )}
                          >
                            <Clock className="h-3 w-3" />
                            {clock(waitSec)}
                          </span>
                          {q.priority > 0 && (
                            <StatusChip tone="info" className="h-4 px-1.5 text-[9px]">P{q.priority}</StatusChip>
                          )}
                          {q.accepted_at && !isAccepted && (
                            <StatusChip tone="info" className="h-4 px-1.5 text-[9px]">
                              {callEventLabel(t, 'call_transferred')}
                            </StatusChip>
                          )}
                          {isAccepted && (
                            <StatusChip tone="success" dot pulse className="h-4 px-1.5 text-[9px]">
                              {t('callCenter.queue.onCallBadge')}
                            </StatusChip>
                          )}
                        </div>
                        {c?.subject && (
                          <div dir="auto" className="mt-1 truncate text-[11px] text-muted-foreground">{c.subject}</div>
                        )}
                        {c?.page_title && (
                          <div className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-muted-foreground">
                            <Globe className="h-2.5 w-2.5 shrink-0" />
                            <span dir="auto" className="truncate">{c.page_title}</span>
                          </div>
                        )}
                        <div className="mt-0.5 truncate">
                          <VisitorNetworkInline
                            profile={c?.visitor_session_id ? networkBySession?.[c.visitor_session_id] ?? null : null}
                            t={t}
                            locale={locale}
                          />
                        </div>
                      </div>
                    </div>

                    <ToneBar className="mt-2.5" tone={tone} value={slaPct} />

                    {mayOperate && <div className="mt-2.5 flex gap-1.5">
                      {(!q.accepted_at || offeredToMe(q.call_session_id)) && (
                        <Button
                          variant="outline" size="sm" className="h-7 flex-1 text-xs max-md:h-11"
                          onClick={(e) => { e.stopPropagation(); reject(q.call_session_id); }}
                          disabled={busy === q.call_session_id || isAccepted}
                        >
                          {t('callCenter.desk.decline')}
                        </Button>
                      )}
                      <Button
                        size="sm" className="h-7 flex-1 text-xs max-md:h-11"
                        onClick={(e) => { e.stopPropagation(); accept(q.call_session_id); }}
                        disabled={cannotAnswer}
                        title={deskCall && !isAccepted ? t('callCenter.desk.finishCallFirst') : undefined}
                      >
                        {busy === q.call_session_id
                          ? <Loader2 className="h-3 w-3 animate-spin" />
                          : isAccepted
                            ? t('callCenter.queue.onCall')
                            : (<><PhoneCall className="me-1 h-3 w-3" />{t('callCenter.desk.answer')}</>)}
                      </Button>
                    </div>}
                  </div>
                </div>
              );
            })}
          </div>
        </Panel>

        {/* ── The call ───────────────────────────────────────────────── */}
        <div className={cn('min-h-0 min-w-0 space-y-3 lg:overflow-y-auto', pinnedCallId && 'max-lg:order-first')}>
          {!detail ? !accepted && (shownCallId ? (
            <Panel flush>
              <ReadPending query={pollState(shownCall)} skeleton={<PanelSkeleton rows={3} className="p-4" />} />
            </Panel>
          ) : (
            <Panel flush className="border-dashed">
              <EmptyState
                className="py-20"
                icon={PhoneCall}
                title={t('callCenter.queue.noCallSelected')}
                hint={t('callCenter.queue.noCallSelectedHint')}
              />
            </Panel>
          )) : (
            <>
              <Panel
                flush
                glow={isActive}
                className="relative overflow-hidden"
              >
                {detail.call.state === 'ringing' && (
                  <span className="absolute inset-x-0 top-0 h-0.5 animate-pulse bg-warning" />
                )}
                <div className="flex flex-wrap items-start gap-4 p-4">
                  <div className="relative shrink-0">
                    <ContactAvatar
                      name={visitorLabel}
                      email={detail.call.visitor_email}
                      os={selectedProfile?.device?.os}
                      device={selectedProfile?.device?.device}
                      countryCode={selectedProfile?.geo?.country_code}
                      size="lg"
                    />
                    <span
                      className={cn(
                        'absolute -bottom-0.5 -end-0.5 flex h-5 w-5 items-center justify-center rounded-full ring-2 ring-card',
                        detail.call.call_type === 'video'
                          ? 'bg-info text-info-foreground'
                          : 'bg-success text-success-foreground',
                      )}
                    >
                      {detail.call.call_type === 'video' ? <Video className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
                    </span>
                  </div>
                  {/* The buttons go below when they would leave the caller's name no room. */}
                  <div className="min-w-[min(100%,14rem)] flex-1">
                    <div className="line-clamp-2 break-words text-xl font-semibold leading-tight">{visitorLabel}</div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                      {detail.call.visitor_email && (
                        <span className="inline-flex min-w-0 max-w-full items-center gap-1"><Mail className="h-3 w-3 shrink-0" /><span dir="ltr" className="truncate" title={detail.call.visitor_email}>{detail.call.visitor_email}</span></span>
                      )}
                      {detail.call.visitor_phone && (
                        <span className="inline-flex items-center gap-1"><Smartphone className="h-3 w-3" />{detail.call.visitor_phone}</span>
                      )}
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3 w-3" />
                        {t('callCenter.desk.startedAt')} {formatTime(detail.call.created_at)}
                      </span>
                    </div>
                    <div className="mt-2.5 flex flex-wrap gap-1.5">
                      <StatusChip tone="neutral" icon={detail.call.call_type === 'video' ? Video : Phone}>
                        {detail.call.call_type === 'video'
                          ? t('callCenter.queue.videoLabel')
                          : t('callCenter.queue.voiceLabel')}
                      </StatusChip>
                      <StatusChip
                        tone={
                          detail.call.state === 'active' ? 'success'
                            : detail.call.state === 'ringing' ? 'warning'
                            : detail.call.state === 'missed' || detail.call.state === 'failed' ? 'danger'
                            : 'neutral'
                        }
                        dot
                        pulse={detail.call.state === 'active' || detail.call.state === 'ringing'}
                      >
                        {callStateLabel(t, detail.call.state)}
                      </StatusChip>
                      {overview && <RecordingBadge capability={overview.recording} meta={recordingMeta} />}
                      {detail.call.end_reason && (
                        <StatusChip tone="neutral">{endReasonLabel(t, detail.call.end_reason)}</StatusChip>
                      )}
                    </div>
                  </div>
                  <div className="ms-auto flex flex-wrap gap-2">
                    {canAnswer && (
                      <>
                        {(!handedOverToMe || offeredToMe(detail.call.id)) && (
                          <Button variant="outline" className="max-md:h-11" onClick={() => reject(detail.call.id)}>
                            {t('callCenter.desk.decline')}
                          </Button>
                        )}
                        <Button className="max-md:h-11" onClick={() => accept(detail.call.id)} disabled={cannotAnswer}>
                          {busy === detail.call.id
                            ? <Loader2 className="me-1.5 h-4 w-4 animate-spin" />
                            : <PhoneCall className="me-1.5 h-4 w-4" />}
                          {busy === detail.call.id ? t('callCenter.desk.answering') : t('callCenter.desk.answer')}
                        </Button>
                      </>
                    )}
                    {mayOperate && !goesOnElsewhere && isActive && !handedOverToMe && !(accepted && accepted.callId === detail.call.id) && (
                      <>
                        <TransferCallDialog
                          workspaceId={workspace?.id}
                          callId={detail.call.id}
                          enabled={transferEnabled}
                        />
                        <Button variant="destructive" onClick={() => endActive(detail.call.id)}>
                          <PhoneOff className="me-1.5 h-4 w-4" /> {t('callCenter.queue.end')}
                        </Button>
                      </>
                    )}
                  </div>
                </div>
              </Panel>

              {accepted ? null : wrapUpCallId === detail.call.id ? (
                /* Wrap-up — the few seconds after hang-up when an operator
                   records what the call was about. */
                <Panel glow className="space-y-3">
                  <SectionHeading
                    icon={FileText}
                    title={t('callCenter.desk.wrapUp')}
                    hint={goesOnElsewhere
                      ? <CallGoesOnWith workspaceId={workspace?.id} call={detail.call} events={detail.events} me={user?.id} />
                      // Still theirs, open on another device: nothing is over.
                      : isActive ? undefined : t('callCenter.desk.wrapUpHint')}
                    action={
                      <Button size="sm" variant="ghost" onClick={closeWrapUp}>
                        {t('callCenter.desk.closeWrapUp')}
                      </Button>
                    }
                  />
                  <CallNotesPanel workspaceId={workspace?.id} callId={detail.call.id} compact />
                </Panel>
              ) : (
                <Panel className="border-dashed bg-muted/20">
                  {!mayOperate ? (
                    <SectionHeading icon={Headphones} tone="neutral" title={t('callCenter.queue.colleagueAnswers')} />
                  ) : <SectionHeading
                    icon={AlertTriangle}
                    tone="warning"
                    title={t('callCenter.queue.mediaIdle')}
                    hint={t('callCenter.queue.mediaIdleHint')}
                    action={
                      canAnswer ? (
                        <Button size="sm" className="max-md:h-11" onClick={() => accept(detail.call.id)} disabled={cannotAnswer}>
                          <PhoneCall className="me-1.5 h-3.5 w-3.5" /> {t('callCenter.queue.acceptNow')}
                        </Button>
                      ) : undefined
                    }
                  />}
                </Panel>
              )}
            </>
          )}
          {/* Media console — every live control lives in its toolbar. Its place
              does not depend on the panels above. */}
          {accepted && <DeskCallSlot />}
        </div>

        {/* ── Context ────────────────────────────────────────────────── */}
        <Panel flush className="flex min-h-0 flex-col overflow-hidden">
          {detail ? (
            <Tabs value={contextTab} onValueChange={(v) => setContextTab(v as typeof contextTab)} className="flex h-full flex-col">
              <TabsList className="m-2 mb-0 grid grid-cols-3">
                <TabsTrigger value="contact" className="gap-1.5 text-xs"><User className="h-3.5 w-3.5" />{t('callCenter.queue.contact')}</TabsTrigger>
                <TabsTrigger value="timeline" className="gap-1.5 text-xs"><History className="h-3.5 w-3.5" />{t('callCenter.queue.timeline')}</TabsTrigger>
                <TabsTrigger value="notes" className="gap-1.5 text-xs"><FileText className="h-3.5 w-3.5" />{t('callCenter.queue.notes')}</TabsTrigger>
              </TabsList>
              <div className="flex-1 space-y-3 overflow-y-auto p-3">
                <TabsContent value="contact" className="m-0 space-y-3">
                  <div className="space-y-2.5">
                    <div>
                      <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.queue.name')}</div>
                      <div className="text-sm font-medium">{detail.call.visitor_name || t('callCenter.common.anonymous')}</div>
                    </div>
                    {detail.call.visitor_email && (
                      <div>
                        <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.queue.email')}</div>
                        <div className="group flex items-center gap-1.5 text-sm">
                          <Mail className="h-3.5 w-3.5 text-muted-foreground" />
                          <a href={`mailto:${detail.call.visitor_email}`} dir="ltr" className="truncate hover:underline">{detail.call.visitor_email}</a>
                          <CopyButton text={detail.call.visitor_email} />
                        </div>
                      </div>
                    )}
                    {detail.call.visitor_phone && (
                      <div>
                        <div className="mb-1 text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.queue.phone')}</div>
                        <div className="group flex items-center gap-1.5 text-sm">
                          <Smartphone className="h-3.5 w-3.5 text-muted-foreground" />
                          <a href={`tel:${toLatinDigits(detail.call.visitor_phone)}`} className="hover:underline">{detail.call.visitor_phone}</a>
                          <CopyButton text={detail.call.visitor_phone} />
                        </div>
                      </div>
                    )}
                  </div>
                  {/* Same canonical IP/geo panel as the Inbox — resolved from
                      the call's own visitor session, never from the contact's
                      newest one. */}
                  <VisitorNetworkCard
                    workspaceId={workspace?.id}
                    profile={selectedProfile}
                    showUnknown
                    t={t}
                    locale={locale}
                  />
                  {(selectedPage || detail.call.subject) && (
                    <>
                      <Separator />
                      <div className="space-y-2">
                        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.queue.pageContext')}</div>
                        {detail.call.subject && (
                          <div className="text-sm"><span className="text-muted-foreground">{t('callCenter.queue.subjectLabel')}: </span>{detail.call.subject}</div>
                        )}
                        {/* The title is the visitor's to write: plain text. The
                            link reads where it really goes (visitorPageUrl.ts). */}
                        {selectedPage && detail.call.page_title && (
                          <div dir="auto" className="truncate text-sm">{detail.call.page_title}</div>
                        )}
                        {selectedPage && (
                          <div className="flex items-center gap-1.5 text-sm">
                            <Globe className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                            <a href={selectedPage.href} target="_blank" rel="noreferrer" dir="ltr" title={selectedPage.href} className="truncate underline">
                              {pageLinkLabel(selectedPage)}
                            </a>
                          </div>
                        )}
                      </div>
                    </>
                  )}
                  {preCall && typeof preCall === 'object' && Object.keys(preCall).length > 0 && (
                    <>
                      <Separator />
                      <div className="space-y-1.5">
                        <div className="text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.queue.preCallForm')}</div>
                        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-xs">
                          {Object.entries(preCall).map(([k, v]) => (
                            <div key={k} className="contents">
                              {/* Pre-call fields are workspace-authored, so their
                                  labels are shown exactly as configured — only the
                                  empty-value placeholder is ours to localize. */}
                              <dt className="text-muted-foreground">{k}</dt>
                              <dd className="truncate font-medium">
                                {v === null || v === undefined || v === '' ? '—' : String(v)}
                              </dd>
                            </div>
                          ))}
                        </dl>
                      </div>
                    </>
                  )}
                  <Separator />
                  <div>
                    <div className="mb-1.5 text-[10px] uppercase tracking-wider text-muted-foreground">{t('callCenter.history.title')}</div>
                    <VisitorCallHistory
                      workspaceId={workspace?.id}
                      currentCallId={detail.call.id}
                      sessionId={selectedSessionId}
                      email={detail.call.visitor_email}
                      phone={detail.call.visitor_phone}
                      logHref={`${base}/calls`}
                    />
                  </div>
                </TabsContent>

                <TabsContent value="timeline" className="m-0">
                  {detail.events.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">{t('callCenter.queue.noEvents')}</p>
                  ) : (
                    <ol className="relative space-y-3 ps-4 before:absolute before:start-1 before:top-1.5 before:bottom-1.5 before:w-px before:bg-border">
                      {detail.events.map((e) => (
                        <li key={e.id} className="relative">
                          <span className="absolute -start-[14px] top-1.5 h-2 w-2 rounded-full bg-primary ring-2 ring-card" />
                          <div className="text-[10px] tabular-nums text-muted-foreground">{formatTime(e.created_at)}</div>
                          <div className="text-xs font-medium">{callEventLabel(t, e.event_type)}</div>
                        </li>
                      ))}
                    </ol>
                  )}
                </TabsContent>

                <TabsContent value="notes" className="m-0">
                  <CallNotesPanel workspaceId={workspace?.id} callId={detail.call.id} readOnly={!mayOperate} />
                </TabsContent>
              </div>
            </Tabs>
          ) : (
            <EmptyState
              className="h-full"
              icon={ChevronRight}
              title={t('callCenter.queue.selectCallToView')}
            />
          )}
        </Panel>
      </div>
    </div>
    </TooltipProvider>
  );
}

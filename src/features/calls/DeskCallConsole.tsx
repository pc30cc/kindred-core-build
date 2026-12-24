/**
 * The Live Desk's console for the call the operator answered
 * (DeskCallContext): the media console with its recording and transfer, and
 * what the server says of the call. It reads its own call, never the row the
 * desk has selected, and works the same away from the desk.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Hourglass } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/features/auth/AuthContext';
import OperatorMediaConsole, { type OperatorConnectInfo } from '@/components/call-center/OperatorMediaConsole';
import { useCallCenterCall, useCallCenterSettings } from '@/hooks/useCallCenter';
import { callCenterApi, type CallEvent } from '@/lib/call-center-api';
import { beforeSignOut } from '@/features/auth/beforeSignOut';
import {
  RecordingStatusStrip, RecordingToolbarButton, useOperatorRecording,
} from '@/features/calls/OperatorRecordingControls';
import { TransferCallDialog } from '@/features/calls/TransferCallDialog';
import type { DeskCallConsoleProps } from '@/features/calls/DeskCallContext';

type EndedReason = 'ended_by_visitor' | 'ended_by_operator' | 'cancelled' | 'failed' | 'handed_over';

/**
 * Where a call this operator answered is after it was handed over (by them, or
 * by a lead): `waiting` for a colleague, or `taken` by the one who answered
 * it. Null while it is theirs, and when somebody took it over from them
 * without a hand-over: only the hand-over asks the operator to leave.
 */
function handOverOf(
  call: { assigned_agent_id?: string | null } | undefined, events: CallEvent[] | undefined, me: string | undefined,
): 'waiting' | 'taken' | null {
  if (!call || !events || !me || call.assigned_agent_id === me) return null;
  const last = (is: (e: CallEvent) => boolean) => events.reduce((at, e, i) => (is(e) ? i : at), -1);
  const accepted = (by: string) => last((e) => e.event_type === 'call_accepted' && e.actor_id === by);
  const handed = last((e) => e.event_type === 'call_transferred' || e.event_type === 'call_assigned');
  if (handed < 0 || handed < accepted(me)) return null;
  return call.assigned_agent_id && accepted(call.assigned_agent_id) > handed ? 'taken' : 'waiting';
}

/** What a call the server has over reads as here; null while it is on. */
function endedReasonOf(call: { state: string; end_reason?: string | null } | undefined): EndedReason | null {
  switch (call?.state) {
    case 'ended': return call.end_reason === 'operator_ended' ? 'ended_by_operator' : 'ended_by_visitor';
    case 'cancelled': return 'cancelled';
    case 'missed':
    case 'failed': return 'failed';
    default: return null;
  }
}

export function DeskCallConsole({ call, onToken, onOver, onAttention }: DeskCallConsoleProps) {
  const { workspaceId, callId } = call;
  const qc = useQueryClient();
  const { data: detail, dataUpdatedAt } = useCallCenterCall(workspaceId, callId);
  const { data: settings } = useCallCenterSettings(workspaceId);
  const row = detail?.call;
  const isOn = !!row && ['active', 'ringing', 'connecting'].includes(row.state);
  const recording = useOperatorRecording(workspaceId, callId, isOn);
  const transferEnabled = (settings as { platform?: { call_transfer_enabled?: boolean } } | undefined)
    ?.platform?.call_transfer_enabled !== false;
  const { t } = useTranslation();
  const { user } = useAuth();
  const handOver = isOn ? handOverOf(row, detail?.events, user?.id) : null;
  const endedReason = endedReasonOf(row) ?? (handOver === 'taken' ? 'handed_over' : null);
  // Nobody took it: the server gave it back to the operator who stayed.
  const waited = useRef(false);
  const mine = isOn && !!user?.id && row?.assigned_agent_id === user.id;
  useEffect(() => {
    if (handOver === 'waiting') { waited.current = true; return; }
    if (!mine || !waited.current) return;
    waited.current = false;
    toast({ title: t('callCenter.transfer.notTaken'), description: t('callCenter.transfer.notTakenHint') });
    onAttention();
  }, [handOver, mine, onAttention, t]);
  // The server's time of it, on this computer's clock (which may be off).
  const ahead = detail?.server_time && dataUpdatedAt ? dataUpdatedAt - Date.parse(detail.server_time) : 0;
  const connectedAt = row?.connected_at ? Date.parse(row.connected_at) + ahead : null;

  // Faster status sync while on a call.
  useEffect(() => {
    const timer = setInterval(() => { void qc.invalidateQueries({ queryKey: ['call-center'] }); }, 5000);
    return () => clearInterval(timer);
  }, [qc]);

  // A call handed to the whole team may still be ended until someone takes
  // it; one a colleague has is only left, whatever this operator's role.
  const free = !!row && !row.assigned_agent_id;
  const end = useCallback(async () => {
    try {
      // Backend first; a failure is thrown, so the console offers Retry.
      await callCenterApi.endCall(workspaceId, callId, !free);
    } catch (e) {
      // A colleague has it, or it is over already: nothing is left to end.
      if (!['call_not_yours', 'call_not_active'].includes((e as { code?: string } | null)?.code ?? '')) throw e;
    }
    void qc.invalidateQueries({ queryKey: ['call-center'] });
    // The console says the call is over for a moment, then calls `onOver`.
  }, [workspaceId, callId, free, qc]);

  // Signing out ends this operator's own call first, while the session still
  // may (beforeSignOut.ts). One a colleague has, or handed to the team, goes
  // on; one the operator opened somewhere else is not this console's to end.
  const [elsewhere, setElsewhere] = useState(false);
  const onElsewhere = useCallback(() => setElsewhere(true), []);
  useEffect(() => {
    if (elsewhere) return;
    return beforeSignOut(async () => { await callCenterApi.endCall(workspaceId, callId, true); });
  }, [workspaceId, callId, elsewhere]);

  const reconnect = useCallback(async () => {
    // Back into this operator's own call, never out of a colleague's hands.
    const r = await callCenterApi.acceptCall(workspaceId, callId, true);
    const connect: OperatorConnectInfo | undefined = r.connect;
    if (!connect || !r.token) return null;
    onToken(r.token, connect);
    return { token: r.token, connect };
  }, [workspaceId, callId, onToken]);

  return (
    <OperatorMediaConsole
      callId={callId}
      callType={call.callType}
      connect={call.connect}
      token={call.token}
      visitorName={row ? row.visitor_name || row.visitor_email || row.visitor_phone || null : call.visitorName}
      connectedAt={connectedAt}
      onEnd={end}
      onReconnect={reconnect}
      externalEndedReason={endedReason}
      onEndedConfirmed={onOver}
      onElsewhere={onElsewhere}
      onAttention={onAttention}
      toolbarSlot={({ isLive }) => (
        <>
          <RecordingToolbarButton rec={recording} />
          {isLive && (
            <TransferCallDialog
              workspaceId={workspaceId}
              callId={callId}
              enabled={transferEnabled}
              variant="console"
            />
          )}
        </>
      )}
      statusSlot={handOver === 'waiting' ? (
        <p role="status" className="flex items-start gap-1.5 text-xs text-warning">
          <Hourglass className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          {t('callCenter.transfer.waiting')}
        </p>
      ) :
        // Only take a row of the operator's screen when recording is actually
        // in play: available for this call, already captured, or failed and
        // needing attention. A workspace with recording switched off gets no
        // strip at all.
        recording.effective || recording.hasArtifact || recording.state === 'failed'
          ? <RecordingStatusStrip rec={recording} recordingsHref={`/${call.slug}/call-center/recordings`} />
          : null
      }
    />
  );
}

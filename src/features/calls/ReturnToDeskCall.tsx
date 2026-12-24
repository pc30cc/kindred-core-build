/**
 * The way back to a call the operator is still in, on every page of the
 * panel: after a reload the visitor is alone in it until the operator is back.
 * Drawn by DeskCallProvider for the call this browser was in (deskCallMemory),
 * and shown only while the server says it is on and theirs (or handed over by
 * them and not taken by a colleague yet), and no tab has it open. On its
 * workspace's Live Desk the desk leads back itself.
 */
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { callCenterApi, type CallSession } from '@/lib/call-center-api';
import { callActionErrorMessage } from '@/features/calls/callLabels';
import { handOverOf } from '@/features/calls/handOver';
import { deskCallIsHeld, type LeftDeskCall } from '@/features/calls/deskCallMemory';
import { ReturnToCallCard } from '@/features/calls/ReturnToCallCard';
import type { DeskCallStart } from '@/features/calls/DeskCallContext';

const ASK_EVERY_MS = 5_000;
const codeOf = (e: unknown) => (e as { code?: string | null } | null)?.code ?? null;

export default function ReturnToDeskCall({ left, start, onDone }: {
  left: LeftDeskCall;
  start: DeskCallStart;
  /** Nothing to go back to: it is over, not theirs, or put away. */
  onDone: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const { pathname } = useLocation();
  const qc = useQueryClient();
  const [row, setRow] = useState<CallSession | null>(null);
  const [busy, setBusy] = useState(false);
  const { workspaceId, slug, callId } = left;
  const userId = user?.id;

  const look = useCallback(async (isCurrent: () => boolean) => {
    if (await deskCallIsHeld(callId)) { if (isCurrent()) setRow(null); return; }
    try {
      const { call, events } = await callCenterApi.getCall(workspaceId, callId);
      if (!isCurrent()) return;
      const waits = call.transfer_from_agent_id === userId && handOverOf(call, events, userId) === 'waiting';
      if (call.state === 'active' && (call.assigned_agent_id === userId || waits)) setRow(call);
      else onDone();
    } catch (e) {
      // Gone, or not to be seen by this account; anything else is asked again.
      if (isCurrent() && [403, 404].includes((e as { status?: number } | null)?.status ?? 0)) onDone();
    }
  }, [workspaceId, callId, userId, onDone]);
  useEffect(() => {
    if (!userId) return;
    let current = true;
    const ask = () => { void look(() => current); };
    ask();
    const timer = setInterval(ask, ASK_EVERY_MS);
    return () => { current = false; clearInterval(timer); };
  }, [look, userId]);

  if (!row || pathname.replace(/\/+$/, '') === `/${slug}/call-center/queue`) return null;

  const back = async () => {
    setBusy(true);
    try {
      const [{ DeskCallConsole }, r] = await Promise.all([
        import('@/features/calls/DeskCallConsole'),
        // Their own call only, never one a colleague has by now.
        callCenterApi.acceptCall(workspaceId, callId, true),
      ]);
      if (!r.connect || !r.token) throw new Error('no_media');
      start({
        workspaceId, slug, callId,
        callType: row.call_type || 'voice',
        visitorName: row.visitor_name || row.visitor_email || row.visitor_phone || null,
        token: r.token,
        connect: r.connect,
      }, DeskCallConsole);
      void qc.invalidateQueries({ queryKey: ['call-center'] });
    } catch (e) {
      setBusy(false);
      toast({ title: t('callCenter.desk.acceptFailed'), description: callActionErrorMessage(t, e), variant: 'destructive' });
      if (['call_already_accepted', 'call_not_active'].includes(codeOf(e) ?? '')) onDone();
    }
  };

  return (
    <ReturnToCallCard
      name={row.visitor_name || row.visitor_email || row.visitor_phone || null}
      busy={busy}
      onReturn={() => { void back(); }}
      onClose={onDone}
    />
  );
}

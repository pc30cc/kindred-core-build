/**
 * The way back to a call the operator is still in, on every page of the
 * panel: after a reload the visitor is alone in it until the operator is back.
 * Drawn by DeskCallProvider for the call this browser was in (deskCallMemory),
 * and shown only while the server says it is on and theirs, and no tab has it
 * open. On its workspace's Live Desk the desk leads back itself.
 */
import { useCallback, useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { Loader2, PhoneCall, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { callCenterApi, type CallSession } from '@/lib/call-center-api';
import { callActionErrorMessage } from '@/features/calls/callLabels';
import { deskCallIsHeld, type LeftDeskCall } from '@/features/calls/deskCallMemory';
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
      const { call } = await callCenterApi.getCall(workspaceId, callId);
      if (!isCurrent()) return;
      if (call.state === 'active' && call.assigned_agent_id === userId) setRow(call);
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
    <section
      role="status"
      data-call-surface=""
      data-return-to-call=""
      // Where the call's own window stands (DeskCallContext).
      className="fixed bottom-24 end-4 z-[45] w-[min(92vw,320px)] space-y-2 rounded-xl border border-warning/40 bg-card p-3 text-card-foreground shadow-elevated"
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="text-sm font-semibold">{t('callCenter.desk.callStillOn')}</div>
          <div className="truncate text-sm">
            {row.visitor_name || row.visitor_email || row.visitor_phone || t('callCenter.common.anonymousVisitor')}
          </div>
        </div>
        <Button size="icon" variant="ghost" className="-me-1 -mt-1 h-8 w-8 shrink-0" onClick={onDone} aria-label={t('inbox.callSurface.close' as never)}>
          <X className="h-4 w-4" />
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">{t('callCenter.desk.callStillOnHint')}</p>
      <Button className="h-11 w-full" onClick={() => { void back(); }} disabled={busy}>
        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <><PhoneCall className="me-1.5 h-4 w-4" />{t('callCenter.desk.returnToCall')}</>}
      </Button>
    </section>
  );
}

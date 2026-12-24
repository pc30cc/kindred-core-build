/**
 * The way back to a chat's call this tab was in before a reload: the visitor
 * is alone in it until the operator is back. Drawn by OperatorCallProvider
 * for the call it kept, and shown only while the server says it is on and no
 * tab has it open.
 */
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/features/auth/AuthContext';
import { callInvitationsApi, type CallInvitation } from '@/lib/call-invitations-api';
import { callsApi } from '@/lib/calls-api';
import { deskCallIsHeld } from '@/features/calls/deskCallMemory';
import { ReturnToCallCard } from '@/features/calls/ReturnToCallCard';

const ASK_EVERY_MS = 5_000;
const OVER = ['ended', 'failed', 'cancelled', 'missed'];

export default function ReturnToChatCall({ invitationId, contactName, onReturn, onDone }: {
  invitationId: string;
  contactName: string | null;
  /** `connectedAt`: the server's time of it on this computer's clock (which may be off); null when it has none. */
  onReturn: (invitation: CallInvitation, connectedAt: number | null) => void;
  /** Nothing to go back to: it is over, not theirs, or put away. */
  onDone: () => void;
}) {
  const { user } = useAuth();
  const userId = user?.id;
  const [invitation, setInvitation] = useState<CallInvitation | null>(null);
  const connectedAtRef = useRef<number | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (!userId) return;
    let current = true;
    const ask = async () => {
      try {
        const { invitation: inv } = await callInvitationsApi.get(invitationId);
        const callId = inv.call_session_id;
        const now = callId && inv.created_by_user_id === userId ? await callsApi.state(callId) : null;
        if (!current) return;
        if (!callId || !now || OVER.includes(now.session.state)) { doneRef.current(); return; }
        const at = Date.parse(now.session.connected_at ?? '');
        const ahead = now.server_time ? Date.now() - Date.parse(now.server_time) : 0;
        connectedAtRef.current = Number.isNaN(at) ? null : at + ahead;
        const elsewhere = await deskCallIsHeld(callId);
        if (current) setInvitation(elsewhere ? null : inv);
      } catch (e) {
        // Gone, or not to be seen by this account; anything else is asked again.
        if (current && [403, 404].includes((e as { status?: number } | null)?.status ?? 0)) doneRef.current();
      }
    };
    void ask();
    const timer = setInterval(() => { void ask(); }, ASK_EVERY_MS);
    return () => { current = false; clearInterval(timer); };
  }, [invitationId, userId]);

  if (!invitation) return null;
  return <ReturnToCallCard name={contactName} onReturn={() => onReturn(invitation, connectedAtRef.current)} onClose={onDone} />;
}

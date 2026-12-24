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
  onReturn: (invitation: CallInvitation) => void;
  /** Nothing to go back to: it is over, not theirs, or put away. */
  onDone: () => void;
}) {
  const { user } = useAuth();
  const userId = user?.id;
  const [invitation, setInvitation] = useState<CallInvitation | null>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;

  useEffect(() => {
    if (!userId) return;
    let current = true;
    const ask = async () => {
      try {
        const { invitation: inv } = await callInvitationsApi.get(invitationId);
        const callId = inv.call_session_id;
        const on = !!callId && inv.created_by_user_id === userId
          && !OVER.includes((await callsApi.state(callId)).session.state);
        if (!current) return;
        if (!on) { doneRef.current(); return; }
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
  return <ReturnToCallCard name={contactName} onReturn={() => onReturn(invitation)} onClose={onDone} />;
}

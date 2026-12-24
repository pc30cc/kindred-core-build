/**
 * Where a call this operator answered is once it left their hands, and in
 * whose it is.
 */
import { useTranslation } from '@/i18n';
import { useCallCenterAgentPresence } from '@/hooks/useCallCenter';
import type { CallCenterAgentPresence, CallEvent } from '@/lib/call-center-api';

type HeldCall = { assigned_agent_id?: string | null };

/** How a desk names a member. */
// eslint-disable-next-line react-refresh/only-export-components
export function agentLabel(p: CallCenterAgentPresence): string {
  return p.full_name?.trim() || p.email?.trim() || p.user_id.slice(0, 8);
}

const lastEvent = (events: CallEvent[], is: (e: CallEvent) => boolean) => events.reduce((at, e, i) => (is(e) ? i : at), -1);
const isHandOver = (e: CallEvent) => e.event_type === 'call_transferred' || e.event_type === 'call_assigned';

/**
 * Where a call this operator answered is after it was handed over (by them, or
 * by a lead): `waiting` for a colleague, or `taken` by the one who answered
 * it. Null while it is theirs, and when somebody took it over from them
 * without a hand-over: only the hand-over asks the operator to leave.
 */
// eslint-disable-next-line react-refresh/only-export-components
export function handOverOf(
  call: HeldCall | undefined, events: CallEvent[] | undefined, me: string | undefined,
): 'waiting' | 'taken' | null {
  if (!call || !events || !me || call.assigned_agent_id === me) return null;
  const accepted = (by: string) => lastEvent(events, (e) => e.event_type === 'call_accepted' && e.actor_id === by);
  const handed = lastEvent(events, isHandOver);
  if (handed < 0 || handed < accepted(me)) return null;
  return call.assigned_agent_id && accepted(call.assigned_agent_id) > handed ? 'taken' : 'waiting';
}

/** A colleague's name, read from the same list the hand-over picks from. */
// eslint-disable-next-line react-refresh/only-export-components
export function useColleagueName(workspaceId: string | undefined, userId: string): string {
  const { t } = useTranslation();
  const { data } = useCallCenterAgentPresence(workspaceId);
  const agent = (data?.presence as CallCenterAgentPresence[] | undefined)?.find((p) => p.user_id === userId);
  return agent ? agentLabel(agent) : t('callCenter.desk.aColleague');
}

/** The wrap-up of a call that goes on without this operator: who has it, and that a note may still be left. */
export function CallGoesOnWith({ workspaceId, call, events, me }: {
  workspaceId: string | undefined;
  call: HeldCall;
  events: CallEvent[];
  me: string | undefined;
}) {
  const { t } = useTranslation();
  const colleague = useColleagueName(workspaceId, call.assigned_agent_id ?? '');
  const name = call.assigned_agent_id ? colleague : t('callCenter.desk.theTeam');
  const byMe = !!handOverOf(call, events, me) && events[lastEvent(events, isHandOver)].actor_id === me;
  return <span className="break-words">{t(byMe ? 'callCenter.desk.handedOverTo' : 'callCenter.desk.nowWith', { name })}</span>;
}

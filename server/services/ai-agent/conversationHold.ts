/**
 * AI Agent — who holds the chat.
 *
 * The one rule, read by the engine, the handoffs and Say Now:
 *
 *   person   — somebody of the team has the chat: it was taken over
 *              (`human_active`, `human_assigned`, `human_takeover_at`), or it
 *              is assigned to a person who has written in it. While a person
 *              holds it the AI writes nothing to the visitor (no
 *              acknowledgement either), changes no state and hands nothing
 *              off. What only the operator sees (suggestions) stays allowed.
 *   waiting  — a handoff is under way and nobody has taken it yet
 *              (`needs_human`, `ai_handoff_requested`, or the operator hunt
 *              waiting for the pre-chat form). It is not announced or made a
 *              second time.
 *   null     — neither: the AI may answer as its settings say.
 *
 * The owner's switch "pause after a human reply" (off, in a mode that goes on
 * answering beside the team) keeps its meaning: a plain reply that neither
 * took the chat over nor left it assigned does not hold it. A takeover or an
 * assignment always holds.
 *
 * `holderOfState` judges what the turn read at its start;
 * `readConversationHold` reads the row again, for every write to the thread
 * or to the state (a turn takes seconds, and people step in meanwhile).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { ConversationState } from './conversationState.js';
import { isHumanOperatorMessage } from './messageAuthor.js';

export type ChatHolder = 'person' | 'waiting';

/** Why the AI stood back, in the words the run log and the policy use. */
export function heldReason(holder: ChatHolder): 'human_already_joined' | 'pending_handoff' {
  return holder === 'person' ? 'human_already_joined' : 'pending_handoff';
}

/** The owner's settings the rule reads. Without them it is the strict one. */
export interface HoldSwitches {
  mode?: string | null;
  pause_auto_reply_after_human_reply?: boolean | null;
}

type Metadata = Record<string, unknown>;

function takenByPerson(assignedTo: string | null, metadata: Metadata, settings?: HoldSwitches | null): boolean {
  const state = metadata.ai_state;
  if (state !== 'human_active' && state !== 'human_assigned' && !metadata.human_takeover_at) return false;
  const plainReply = metadata.human_takeover_reason === 'operator_replied' && state !== 'human_assigned' && !assignedTo;
  const answersBesideTheTeam = !!settings
    && settings.pause_auto_reply_after_human_reply === false
    && settings.mode !== 'auto_reply_until_human_joins';
  return !(plainReply && answersBesideTheTeam);
}

function handoffWaits(metadata: Metadata): boolean {
  return metadata.ai_state === 'needs_human'
    || metadata.ai_handoff_requested === true
    || metadata.routing_pending === true;
}

/** Is the chat the AI's own (its `ai_managed` state), as opposed to nobody's? */
export function markedAiManaged(metadata: Metadata): boolean {
  return metadata.ai_state === 'ai_managed' || metadata.managed_by_ai === true || metadata.ai_managed_by_ai === true;
}

/** Who holds a chat, from its row and from whether a person has written in this thread. */
export function chatHolder(
  chat: { assignedTo: string | null; metadata: Metadata; personHasWritten: boolean },
  settings?: HoldSwitches | null,
): ChatHolder | null {
  if (takenByPerson(chat.assignedTo, chat.metadata, settings)) return 'person';
  if (chat.assignedTo && chat.personHasWritten) return 'person';
  return handoffWaits(chat.metadata) ? 'waiting' : null;
}

/**
 * Whether the visitor waits for the team rather than the AI, from the row
 * alone (GET /poll and /history `with_team`): someone has the chat, or it was
 * handed over.
 */
export function chatIsWithTeam(chat: { assigned_to: string | null; metadata?: Metadata | null }): boolean {
  return !!chat.assigned_to
    || chatHolder({ assignedTo: null, metadata: chat.metadata || {}, personHasWritten: false }) !== null;
}

/** The same, for the state a turn read at its start. */
export function holderOfState(state: ConversationState, settings?: HoldSwitches | null): ChatHolder | null {
  return chatHolder({
    assignedTo: state.assignedTo,
    metadata: {
      ...(state._metadata || {}),
      ai_state: state.aiState,
      human_takeover_at: state.humanTakeoverAt,
      ai_handoff_requested: state.pendingHandoffRequested,
    },
    personHasWritten: state.hasHumanAgentReplied,
  }, settings);
}

export interface ConversationHold {
  holder: ChatHolder | null;
  closed: boolean;
  status: string | null;
  assignedTo: string | null;
  metadata: Metadata;
  /** False: no such conversation in this workspace, or it could not be read. */
  found: boolean;
  /** The read failed. The caller decides: a message goes out, a claim does not. */
  checkFailed: boolean;
}

const UNREAD: ConversationHold = {
  holder: null, closed: false, status: null, assignedTo: null, metadata: {}, found: false, checkFailed: true,
};

/** Read the row as it is now and say who holds the chat. Never throws. */
export async function readConversationHold(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; settings?: HoldSwitches | null },
): Promise<ConversationHold> {
  try {
    const { data, error } = await getServiceClient(config)
      .from('conversations')
      .select('id,status,assigned_to,metadata')
      .eq('id', args.conversationId)
      .eq('workspace_id', args.workspaceId)
      .maybeSingle();
    if (error) return UNREAD;
    if (!data) return { ...UNREAD, checkFailed: false };
    const row = data as { status?: string | null; assigned_to?: string | null; metadata?: Metadata | null };
    const metadata = row.metadata || {};
    const assignedTo = row.assigned_to || null;
    // Only an assignee without a takeover on record leaves the question open.
    const personHasWritten = !!assignedTo && !takenByPerson(assignedTo, metadata, args.settings)
      ? await personWroteInThread(config, args.conversationId, metadata)
      : false;
    return {
      holder: chatHolder({ assignedTo, metadata, personHasWritten }, args.settings),
      closed: row.status === 'closed',
      status: row.status || null,
      assignedTo,
      metadata,
      found: true,
      checkFailed: false,
    };
  } catch {
    return UNREAD;
  }
}

/** Has a person written since this thread began (an earlier, ended thread is over)? */
async function personWroteInThread(config: ServerConfig, conversationId: string, metadata: Metadata): Promise<boolean> {
  const { data } = await getServiceClient(config)
    .from('conversation_messages')
    .select('sender_type,sender_id,created_at,metadata')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'agent')
    .order('created_at', { ascending: false })
    .limit(20);
  const resetAt = typeof metadata.ai_thread_reset_at === 'string' ? Date.parse(metadata.ai_thread_reset_at) : NaN;
  type AgentRow = { sender_type?: string | null; sender_id?: string | null; created_at?: string | null; metadata?: Metadata | null };
  return ((data || []) as AgentRow[]).some((m) =>
    isHumanOperatorMessage(m) && !(Number.isFinite(resetAt) && !!m.created_at && Date.parse(m.created_at) < resetAt));
}

/**
 * AI Agent — conversation state inspector.
 *
 * Pure read helpers used by the runtime policy to decide whether the AI
 * Agent is still allowed to auto-reply on a given conversation.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isHumanOperatorMessage, isAiAgentMessage } from './handoffState.js';
import { isMenuTap } from './messageAuthor.js';
import { unverifiedKey } from '../widget/claimedIdentity.js';

export interface ConversationState {
  exists: boolean;
  status: string | null;
  assignedTo: string | null;
  hasHumanAgentReplied: boolean;
  isAssignedToHuman: boolean;
  lastHumanReplyAt: string | null;
  lastVisitorMessageAt: string | null;
  /**
   * The AI's automatic replies in this thread. Its greeting answers nothing,
   * and Say Now is an operator speaking through it: neither is one.
   */
  aiRepliesCountInConversation: number;
  /** Visitor-authored messages in this conversation (incl. the current one). */
  visitorMessagesCountInConversation: number;
  /** The whole workspace's automatic replies of the last hour; 0 when no hourly limit is set (not counted then). */
  aiRepliesInLastHour: number;
  pendingHandoffRequested: boolean;
  aiState: string | null;
  managedByAi: boolean;
  humanTakeoverAt: string | null;
  /** Raw conversation.metadata — read-only consumers (C2 runtime flags). */
  _metadata?: Record<string, unknown> | null;
}

/** Is this message one of the AI's automatic replies, which the owner's per-conversation limit counts? */
function isAutomaticReply(message: { sender_type?: string | null; metadata?: Record<string, unknown> | null }): boolean {
  if (!isAiAgentMessage(message)) return false;
  const meta = message.metadata || {};
  return !String(meta.source || '').startsWith('ai_agent_intro') && meta.mode !== 'operator_say_now';
}

/**
 * The automatic replies the workspace's visitors got in the last hour, over
 * all its conversations ("Replies per hour (whole workspace)"), from the run
 * log: a greeting's run has no visitor message, and Say Now has its own mode.
 * A failed read limits nothing: the visitor gets their answer.
 */
async function workspaceRepliesInLastHour(config: ServerConfig, workspaceId: string): Promise<number> {
  const { count, error } = await getServiceClient(config)
    .from('ai_agent_runs')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .eq('run_type', 'auto_reply')
    .eq('status', 'replied')
    .neq('mode', 'operator_say_now')
    .not('visitor_message_id', 'is', null)
    .gte('created_at', new Date(Date.now() - 3600_000).toISOString());
  if (error) console.warn('[ai-agent] hourly reply count failed:', error.message);
  return count ?? 0;
}

export async function getConversationState(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string,
  settings?: { max_replies_per_hour?: number | null } | null,
): Promise<ConversationState> {
  const sb = getServiceClient(config);
  const empty: ConversationState = {
    exists: false,
    status: null,
    assignedTo: null,
    hasHumanAgentReplied: false,
    isAssignedToHuman: false,
    lastHumanReplyAt: null,
    lastVisitorMessageAt: null,
    aiRepliesCountInConversation: 0,
    visitorMessagesCountInConversation: 0,
    aiRepliesInLastHour: 0,
    pendingHandoffRequested: false,
    aiState: null,
    managedByAi: false,
    humanTakeoverAt: null,
  };

  const { data: conv } = await sb
    .from('conversations')
    .select('id,status,assigned_to,workspace_id,metadata')
    .eq('id', conversationId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!conv) return empty;

  const [{ data: msgs }, aiRepliesInLastHour] = await Promise.all([
    sb
      .from('conversation_messages')
      .select('id,sender_type,sender_id,created_at,metadata')
      .eq('conversation_id', conversationId)
      .order('created_at', { ascending: false })
      .limit(200),
    Number(settings?.max_replies_per_hour) > 0 ? workspaceRepliesInLastHour(config, workspaceId) : 0,
  ]);

  let hasHumanAgentReplied = false;
  let lastHumanReplyAt: string | null = null;
  let lastVisitorMessageAt: string | null = null;
  let aiRepliesCountInConversation = 0;
  let visitorMessagesCountInConversation = 0;
  // A resolved or closed thread ended there (conversationLifecycle.ts
  // threadEndPatch): a person's replies and the AI's own before it belong to
  // the earlier thread, so the AI may answer this one as its settings say.
  const meta = ((conv as { metadata?: Record<string, unknown> | null }).metadata || {}) as Record<string, unknown>;
  const resetAt = typeof meta.ai_thread_reset_at === 'string' ? Date.parse(meta.ai_thread_reset_at) : NaN;
  const earlierThread = (createdAt: string | null | undefined) =>
    Number.isFinite(resetAt) && !!createdAt && Date.parse(createdAt) < resetAt;

  for (const m of msgs || []) {
    if (isHumanOperatorMessage(m)) {
      if (earlierThread(m.created_at)) continue;
      if (!hasHumanAgentReplied) hasHumanAgentReplied = true;
      if (!lastHumanReplyAt) lastHumanReplyAt = m.created_at;
    } else if (isAutomaticReply(m)) {
      if (earlierThread(m.created_at)) continue;
      aiRepliesCountInConversation++;
    } else if (m.sender_type === 'contact') {
      visitorMessagesCountInConversation++;
      if (!lastVisitorMessageAt) lastVisitorMessageAt = m.created_at;
    }
  }

  const pendingHandoffRequested = !!meta.ai_handoff_requested;
  const aiState = (meta.ai_state as string) || null;
  const managedByAi = meta.managed_by_ai === true || meta.ai_managed_by_ai === true;
  const humanTakeoverAt = (meta.human_takeover_at as string) || null;

  // Belt-and-suspenders: if metadata says human took over, treat as human-replied
  // even if message scan didn't catch it (e.g. older message with custom sender_type).
  if (humanTakeoverAt && !hasHumanAgentReplied) {
    hasHumanAgentReplied = true;
    if (!lastHumanReplyAt) lastHumanReplyAt = humanTakeoverAt;
  }

  return {
    exists: true,
    status: conv.status || null,
    assignedTo: conv.assigned_to || null,
    hasHumanAgentReplied,
    isAssignedToHuman: !!conv.assigned_to,
    lastHumanReplyAt,
    lastVisitorMessageAt,
    aiRepliesCountInConversation,
    visitorMessagesCountInConversation,
    aiRepliesInLastHour,
    pendingHandoffRequested,
    aiState,
    managedByAi,
    humanTakeoverAt,
    _metadata: meta || null,
  };
}

/**
 * Is this message the first the visitor's conversation asks anything with? A
 * file without a word, a tap on a channel's menu (inboundProcessing.ts) and a
 * line that stood down for the next one (coalescing.ts) got no turn of their
 * own, so the message after them is still the first. A failed read says no.
 */
export async function isFirstVisitorTurn(
  config: ServerConfig,
  args: { conversationId: string; visitorMessageId: string; stoodDown: readonly string[] },
): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('conversation_messages')
    .select('id,body,metadata')
    .eq('conversation_id', args.conversationId)
    .eq('sender_type', 'contact')
    .order('created_at', { ascending: true })
    .order('id', { ascending: true })
    .limit(50);
  if (error) return false;
  type VisitorRow = { id: string; body?: string | null; metadata?: Record<string, unknown> | null };
  const hadTurn = (m: VisitorRow) => !!(m.body || '').trim()
    && !isMenuTap(m)
    && !args.stoodDown.includes(m.id);
  return ((data || []) as VisitorRow[]).find((m) => m.id === args.visitorMessageId || hadTurn(m))?.id === args.visitorMessageId;
}

/**
 * What a condition on the visitor's e-mail reads: the one on their contact,
 * proven or as they typed it (widget/claimedIdentity.ts keeps an address
 * another contact holds beside the column). Null when it could not be read, so
 * that nobody takes it for "has none".
 */
export async function readVisitorContactEmail(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string },
): Promise<{ email: string | null } | null> {
  const sb = getServiceClient(config);
  const { data: conv, error } = await sb.from('conversations').select('contact_id')
    .eq('id', args.conversationId).eq('workspace_id', args.workspaceId).maybeSingle();
  if (error) return null;
  const contactId = (conv as { contact_id?: string | null } | null)?.contact_id;
  if (!contactId) return { email: null };
  const { data: contact, error: contactError } = await sb.from('contacts').select('email,metadata')
    .eq('id', contactId).eq('workspace_id', args.workspaceId).maybeSingle();
  if (contactError) return null;
  const row = contact as { email?: string | null; metadata?: Record<string, unknown> | null } | null;
  return { email: String(row?.email || row?.metadata?.[unverifiedKey('email')] || '').trim() || null };
}

/**
 * Mark the conversation as having a pending handoff so subsequent visitor
 * messages won't trigger another AI auto-reply.
 */
export async function markHandoffRequested(
  config: ServerConfig,
  conversationId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const patch = {
    ai_handoff_requested: true,
    ai_handoff_at: new Date().toISOString(),
  };
  // Atomic server-side merge (migration 057) — the previous read-modify-write
  // discarded concurrent metadata writes (working memory, routing state).
  const { error } = await sb.rpc('patch_conversation_metadata', {
    p_conversation_id: conversationId,
    p_workspace_id: null,
    p_patch: patch,
  });
  if (!error) return;
  const { data: conv } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', conversationId)
    .maybeSingle();
  const meta = { ...(((conv as { metadata?: Record<string, unknown> | null } | null)?.metadata || {})), ...patch };
  await sb.from('conversations').update({ metadata: meta }).eq('id', conversationId);
}


/**
 * AI Agent — handoff & takeover state.
 *
 * Single source of truth for the lifecycle state of an AI-managed conversation.
 * Stored on `conversations.metadata` so we don't need a side table for v1.
 * A generated column `conversations.ai_state` mirrors metadata.ai_state for
 * fast inbox filtering (see migration 20260429063439).
 *
 *   ai_managed      — AI is currently handling (Automated inbox)
 *   needs_human     — AI bailed out / handoff requested, waiting for operator
 *   human_assigned  — assigned to an operator but no human reply yet
 *   human_active    — a human operator has replied; AI must back off
 *   closed          — conversation closed
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { publishOperatorEvent } from '../realtime/publish.js';
import { routeConversationToOperator } from '../chatRouting.js';
import { shouldDeferRoutingForPrechat, deferRoutingForPrechat } from '../chatRoutingPrechat.js';
import { readConversationHold, type ChatHolder, type ConversationHold, type HoldSwitches } from './conversationHold.js';

export { isHumanOperatorMessage, isAiAgentMessage } from './messageAuthor.js';

export type AiConversationState =
  | 'ai_managed'
  | 'needs_human'
  | 'human_assigned'
  | 'human_active'
  | 'closed';

export type TakeoverReason =
  | 'operator_replied'
  | 'manual_takeover'
  | 'assignment';

export type HandoffReason =
  | 'human_request'
  | 'no_kb_match'
  | 'low_confidence'
  | 'max_replies'
  | 'max_replies_reached'
  | 'rate_limited'
  | 'no_credits'
  | 'plan_limit_reached'
  | 'no_ai_provider'
  | 'fallback'
  | 'manual';

// P0-G — these are the verdicts the canonical visitor-facing gate
// (isAutoAnswerAllowedForWorkspace) can return. Keep the two in sync: the
// widget message route forwards the gate's reason verbatim.
export type PlatformOffReason =
  | 'platform_ai_disabled'
  | 'customer_ai_hidden'
  | 'auto_answer_disabled'
  | 'ai_agent_platform_disabled'
  | 'customer_ai_agent_hidden_by_platform'
  | 'auto_answer_disabled_by_platform'
  | 'ai_assistant_plan_required'
  | 'auto_answer_guard_error';


/**
 * Pass E12-Hardening — Clear AI-management metadata when the platform-wide
 * AI Agent is disabled so the conversation falls back to the Main Inbox.
 *
 * Idempotent. Preserves unrelated metadata. Does NOT mark needs_human,
 * does NOT assign an operator, does NOT close the conversation.
 */
export async function clearAiManagementForPlatformOff(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    reason: PlatformOffReason;
  },
): Promise<{ changed: boolean; previousAiState: string | null }> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', args.conversationId)
    .maybeSingle();
  const meta = ((data as { metadata?: unknown } | null)?.metadata || {}) as Record<string, unknown>;
  const previousAiState = (meta.ai_state as string) || null;

  // Build a new metadata object explicitly omitting `ai_state` so the
  // generated `conversations.ai_state` column becomes NULL and Main Inbox
  // surfaces this conversation again.
  const next: Record<string, unknown> = { ...meta };
  delete next.ai_state;
  next.managed_by_ai = false;
  next.ai_managed_by_ai = false;
  next.ai_handoff_requested = false;
  next.ai_handoff_reason = null;
  next.ai_platform_disabled_at = new Date().toISOString();
  next.ai_platform_disabled_reason = args.reason;

  const wasManaged =
    previousAiState === 'ai_managed' ||
    meta.managed_by_ai === true ||
    meta.ai_managed_by_ai === true ||
    meta.ai_handoff_requested === true;

  // Nothing to clear → no write. The widget calls this on EVERY visitor
  // message while platform AI is off, and rewriting the whole metadata
  // document each time was both a pointless write and a read-modify-write
  // that could revert a metadata change landing in between (handoff,
  // takeover, working memory).
  const hasAiState = previousAiState !== null || meta.ai_handoff_reason != null;
  if (!wasManaged && !hasAiState) {
    return { changed: false, previousAiState };
  }

  await sb
    .from('conversations')
    .update({ metadata: next, updated_at: new Date().toISOString() })
    .eq('id', args.conversationId);

  if (wasManaged) {
    try {
      await publishOperatorEvent(config, {
        kind: 'conversation_updated',
        conversation_id: args.conversationId,
        workspace_id: args.workspaceId,
        actor_id: null,
        reason: 'platform_ai_disabled_main_inbox_restore',
      });
    } catch { /* best-effort */ }
  }

  return { changed: wasManaged, previousAiState };
}

/**
 * Read current AI/human state metadata from a conversation. Tolerant of
 * conversations that pre-date this feature (returns nulls).
 */
export async function readAiConversationMeta(
  config: ServerConfig,
  conversationId: string,
): Promise<{
  state: AiConversationState | null;
  managed_by_ai: boolean;
  human_takeover_at: string | null;
  human_takeover_by: string | null;
  handoff_requested: boolean;
  handoff_reason: string | null;
  metadata: Record<string, unknown>;
}> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', conversationId)
    .maybeSingle();
  const meta = ((data as { metadata?: unknown } | null)?.metadata || {}) as Record<string, unknown>;
  return {
    state: (meta.ai_state as AiConversationState) || null,
    managed_by_ai: meta.ai_managed_by_ai === true || meta.managed_by_ai === true,
    human_takeover_at: (meta.human_takeover_at as string) || null,
    human_takeover_by: (meta.human_takeover_by as string) || null,
    handoff_requested: meta.ai_handoff_requested === true,
    handoff_reason: (meta.ai_handoff_reason as string) || null,
    metadata: meta,
  };
}

/**
 * Atomic shallow patch of `conversations.metadata`.
 *
 * vNext blocker 3 — this used to be SELECT → merge in JS → UPDATE, which
 * silently dropped concurrent writers' keys (handoff state vs working
 * memory vs routing). The merge now happens inside a single server-side
 * statement (migration 057).
 *
 * Returns false when the row could not be updated, so callers that must be
 * truthful about a durable transition can fail closed.
 */
async function patchMeta(
  config: ServerConfig,
  conversationId: string,
  patch: Record<string, unknown>,
  workspaceId?: string | null,
): Promise<boolean> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('patch_conversation_metadata', {
    p_conversation_id: conversationId,
    p_workspace_id: workspaceId || null,
    p_patch: patch,
  });
  if (!error) return !!data;

  // Fallback for deployments that have not applied migration 057 yet. Still
  // best-effort, but never silently reports success when it did nothing.
  const { data: row } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', conversationId)
    .maybeSingle();
  if (!row) return false;
  const meta = ((row as { metadata?: unknown } | null)?.metadata || {}) as Record<string, unknown>;
  const { error: updErr } = await sb
    .from('conversations')
    .update({ metadata: { ...meta, ...patch }, updated_at: new Date().toISOString() })
    .eq('id', conversationId);
  return !updErr;
}

/** What the holder of a chat is read from: a write that depends on it names these. */
const HOLD_KEYS = ['ai_state', 'human_takeover_at', 'human_takeover_reason', 'ai_handoff_requested', 'routing_pending'] as const;

function asText(value: unknown): string | null {
  return value === null || value === undefined ? null : String(value);
}

/**
 * Write a state that depends on who holds the chat: read the row, let
 * `decide` say what to write (or nothing), and write it only while the row
 * still reads the same (migration 377). A row that changed in between is read
 * and judged again, so a person who steps in at that moment keeps the chat.
 *
 * `hold` is the last one read. `written` is true only when the patch was
 * persisted. Before migration 377 the write is the plain patch, right after
 * the read.
 */
async function patchMetaByHold(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; settings?: HoldSwitches | null },
  decide: (hold: ConversationHold) => Record<string, unknown> | null,
): Promise<{ written: boolean; hold: ConversationHold }> {
  for (let attempt = 0; ; attempt++) {
    const hold = await readConversationHold(config, args);
    const patch = decide(hold);
    if (!patch) return { written: false, hold };
    if (!hold.found) {
      return { written: await patchMeta(config, args.conversationId, patch, args.workspaceId), hold };
    }
    const { data, error } = await getServiceClient(config).rpc('patch_conversation_metadata', {
      p_conversation_id: args.conversationId,
      p_workspace_id: args.workspaceId,
      p_patch: patch,
      p_expected: {
        status: hold.status,
        assigned_to: hold.assignedTo,
        ...Object.fromEntries(HOLD_KEYS.map((key) => [key, asText(hold.metadata[key])])),
      },
    });
    if (error) {
      return { written: await patchMeta(config, args.conversationId, patch, args.workspaceId), hold };
    }
    if (data) return { written: true, hold };
    if (attempt >= 4) return { written: false, hold };
  }
}

/**
 * Mark a conversation as managed by AI (placed into the Automated inbox).
 *
 * Only a chat nobody has is taken: not one a person holds or is assigned,
 * not one that waits for the team, not one that has ended. An operator can
 * step in while the AI's reply is being written, and the chat is theirs from
 * then on.
 *
 * Announced when it is a MOVE — the thread was not the AI's a moment ago —
 * so an operator's list and an open chat see it leave the human queue and
 * its composer change. This runs after the AI's reply has already been
 * published, so without the event a client that re-read on that reply could
 * read the old state and keep it. Not announced on every reply to a thread
 * the AI already holds: that is no news, and it is most of the calls.
 */
export async function markAiManaged(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string },
): Promise<void> {
  const { written, hold } = await patchMetaByHold(config, args, (now) => {
    const ended = now.status === 'closed' || now.status === 'resolved';
    if (!now.found || now.holder || now.assignedTo || ended) return null;
    return {
      ai_state: 'ai_managed',
      managed_by_ai: true,
      ai_managed_by_ai: true,
      ai_handoff_requested: false,
      last_ai_reply_at: new Date().toISOString(),
    };
  });
  if (!written || hold.metadata.ai_state === 'ai_managed') return;
  try {
    await publishOperatorEvent(config, {
      kind: 'conversation_updated',
      conversation_id: args.conversationId,
      workspace_id: args.workspaceId,
      actor_id: null,
      reason: 'ai_managed',
    });
  } catch {
    // Advisory: the thread is the AI's either way; the next read shows it.
  }
}

export interface HandoffCommit {
  /** True only when needs_human was durably persisted. */
  ok: boolean;
  /** Routing was deferred until the visitor completes pre-chat. */
  routingDeferred: boolean;
  /**
   * Set when there was nothing to hand off: a person already has the chat, or
   * an earlier handoff already waits for one. Nothing was written, and the
   * caller announces nothing.
   */
  held?: ChatHolder;
}

/**
 * vNext blocker 1 — phase ONE of a handoff: durably persist `needs_human`.
 *
 * Callers must await this BEFORE telling the visitor anything. If it returns
 * `ok: false`, no "I'm connecting you to a human" acknowledgement may be
 * sent: the conversation is not actually in the human queue, or (`held`) it
 * is already with the team.
 */
export async function commitNeedsHuman(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; reason: HandoffReason; settings?: HoldSwitches | null },
): Promise<HandoffCommit> {
  let held: ChatHolder | null = null;
  const written = await patchMetaByHold(config, args, (now) => {
    held = now.holder;
    return held ? null : {
      ai_state: 'needs_human',
      managed_by_ai: false,
      ai_managed_by_ai: false,
      ai_handoff_requested: true,
      ai_handoff_reason: args.reason,
      ai_handoff_at: new Date().toISOString(),
    };
  }).then((r) => r.written, () => false);
  if (!written) return { ok: false, routingDeferred: false, ...(held ? { held } : {}) };

  try {
    await publishOperatorEvent(config, {
      kind: 'ai_handoff_requested',
      conversation_id: args.conversationId,
      workspace_id: args.workspaceId,
      actor_id: null,
      reason: args.reason,
    });
  } catch { /* best-effort */ }

  // Owner asked for operator routing to wait until the visitor has actually
  // identified themselves (pre-chat) instead of connecting/queuing them the
  // instant AI hands off — the inline pre-chat card shouldn't be racing an
  // "operator joined" notice that already fired before they typed anything.
  // widgetIdentity.ts's POST /identity/prechat is the deferred trigger; a
  // form never submitted is routed anyway two minutes later (the routing
  // ticker; chatRoutingPrechat.ts).
  const deferred = await shouldDeferRoutingForPrechat(config, args.workspaceId, args.conversationId);
  if (deferred) {
    await deferRoutingForPrechat(config, args.workspaceId, args.conversationId);
  }
  return { ok: true, routingDeferred: deferred };
}

/**
 * Phase TWO of a handoff: actual operator assignment/queueing.
 *
 * Runs AFTER the visitor-facing acknowledgement so the routing outcome
 * message ("X joined" / "everyone is busy") can never appear before the AI
 * has said anything. Never throws — routing failure leaves the conversation
 * durably in `needs_human`, which is exactly what the acknowledgement
 * promised (queued), so the visitor was never lied to.
 */
export async function routeAfterHandoff(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; commit?: HandoffCommit },
): Promise<void> {
  if (args.commit && (!args.commit.ok || args.commit.routingDeferred)) return;
  try {
    await routeConversationToOperator(config, {
      workspaceId: args.workspaceId,
      conversationId: args.conversationId,
    });
  } catch { /* best-effort — routing failure must never break handoff */ }
}

/**
 * Mark a conversation as needing a human (handoff). AI stops auto-replying.
 *
 * Compatibility wrapper: commit + route in one call, for callers that do not
 * send a visitor-facing acknowledgement of their own. A chat the team already
 * has (`held`) is left as it is.
 */
export async function markNeedsHuman(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    reason: HandoffReason;
    settings?: HoldSwitches | null;
  },
): Promise<HandoffCommit> {
  const commit = await commitNeedsHuman(config, args);
  await routeAfterHandoff(config, { ...args, commit });
  return commit;
}


/**
 * Mark a conversation as human-active: an operator has replied OR taken over.
 * AI must not auto-reply afterwards (subject to mode/policy).
 *
 * The metadata is written every time (the AI's freshness checks compare
 * against `human_takeover_at`), but the event is announced only when it is a
 * MOVE. Every operator reply lands here, and on a thread that is already
 * human-active the event changes nothing a list or counter shows, while every
 * open dashboard of the workspace receives it. Callers pass the `ai_state`
 * they already read with the conversation, so knowing costs no extra read;
 * unknown (undefined) still announces.
 */
export async function markHumanTakeover(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    operatorId: string | null;
    reason: TakeoverReason;
    previousAiState?: string | null;
  },
): Promise<void> {
  const now = new Date().toISOString();
  const ok = await patchMeta(config, args.conversationId, {
    ai_state: 'human_active',
    managed_by_ai: false,
    ai_managed_by_ai: false,
    human_takeover_at: now,
    human_takeover_by: args.operatorId,
    human_takeover_reason: args.reason,
    ai_handoff_requested: false,
    last_human_reply_at: now,
  }, args.workspaceId);
  if (ok && args.previousAiState === 'human_active') return;

  try {
    await publishOperatorEvent(config, {
      kind: 'ai_human_takeover',
      conversation_id: args.conversationId,
      workspace_id: args.workspaceId,
      actor_id: args.operatorId,
      reason: args.reason,
    });
  } catch { /* best-effort */ }
}

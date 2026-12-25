/**
 * AI Agent — generation freshness / supersession guard.
 *
 * A single AI generation is bound to (conversation_id, trigger visitor
 * message_id). Between the moment the run starts and the moment the public
 * reply is written, three things can invalidate it:
 *
 *   1. the visitor WROTE again (burst / topic switch); a file without a word
 *      or a tap on the channel's menu asks nothing the AI could answer, so it
 *      never cancels the answer to the question before it. The greeting a
 *      tap on /start asks for yields to whatever comes after it
 *   2. a human operator publicly replied, took the conversation over or was
 *      given it
 *   3. the conversation left AI management (handoff executed). With the
 *      owner's "stop on handoff" off, a handoff that already waited when the
 *      visitor wrote does not stop the answer; one made since does
 *
 * Who holds the chat is conversationHold.ts's rule. A result only the
 * operator sees (`audience: 'operator'`, a suggestion) is stale only for (1)
 * and for a closed conversation: the operator replying, or having the chat,
 * is who it is for.
 *
 * Delivering an answer generated against a stale state is the single most
 * visible AI-support failure mode, so the engine checks freshness at three
 * points: BEFORE the provider call, AFTER the provider call, and
 * IMMEDIATELY BEFORE public delivery.
 *
 * Pure reads. Never throws — a failed freshness read is reported as
 * `fresh: true` with `checkFailed: true` so a transient DB blip can never
 * silently mute the assistant.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { readConversationHold, type HoldSwitches } from './conversationHold.js';
import { isHumanOperatorMessage, isMenuTap } from './messageAuthor.js';

export type FreshnessCheckpoint = 'pre_generation' | 'post_generation' | 'pre_delivery';

export type StaleReason =
  | 'superseded_by_newer_visitor_message'
  | 'human_public_reply'
  | 'human_takeover'
  | 'handoff_in_progress'
  | 'conversation_closed';


export interface FreshnessVerdict {
  fresh: boolean;
  checkpoint: FreshnessCheckpoint;
  reason: StaleReason | null;
  /** id of the newest visitor message when it differs from the trigger. */
  supersededByMessageId: string | null;
  latestVisitorMessageId: string | null;
  humanTakeoverDetected: boolean;
  /** True when the underlying read failed; callers must fail OPEN. */
  checkFailed: boolean;
}

// Matched against already-fetched rows in JS, so this never reaches SQL and
// never 400s. Behaviour was already correct because 'contact' is a real label;
// 'visitor' and 'user' were simply dead values that can never match
// public.sender_type { agent, contact, system, bot, ai }. They are dropped so
// nobody moves this list into a SQL .in() — which is exactly how replyNow.ts
// and anonymizer.ts ended up returning 400 on every call.
const VISITOR_SENDER_TYPES = ['contact'];

function ok(checkpoint: FreshnessCheckpoint, latest: string | null): FreshnessVerdict {
  return {
    fresh: true,
    checkpoint,
    reason: null,
    supersededByMessageId: null,
    latestVisitorMessageId: latest,
    humanTakeoverDetected: false,
    checkFailed: false,
  };
}

/**
 * Is the run triggered by `visitorMessageId` still the newest thing that
 * happened on this conversation?
 */
export async function checkGenerationFreshness(
  config: ServerConfig,
  args: {
    workspaceId: string;
    conversationId: string;
    visitorMessageId: string;
    checkpoint: FreshnessCheckpoint;
    /** Messages created at/after this instant are the ones that matter. */
    startedAt?: string | null;
    /** Who the result is for: the visitor (default), or the operator (a suggestion). */
    audience?: 'visitor' | 'operator';
    /** The owner's switches (who holds the chat, and whether a waiting handoff stops the AI). */
    settings?: (HoldSwitches & { stop_on_handoff?: boolean | null }) | null;
    /** The assignee when the turn began: a new one since then has the chat. Undefined: not known. */
    assignedTo?: string | null;
  },
): Promise<FreshnessVerdict> {
  const { workspaceId, conversationId, visitorMessageId, checkpoint } = args;
  if (!conversationId || !visitorMessageId) return ok(checkpoint, null);

  const sb = getServiceClient(config);
  try {
    // The trigger message anchors the timeline. Anything created strictly
    // after it that is a visitor message or a public human reply invalidates
    // this generation.
    const { data: trigger, error: triggerError } = await sb
      .from('conversation_messages')
      .select('id,created_at,metadata')
      .eq('id', visitorMessageId)
      .maybeSingle();
    // Fail OPEN per this module's contract, but report it: a failed read must
    // not be silently indistinguishable from "this message has no timestamp".
    if (triggerError) {
      return { ...ok(checkpoint, visitorMessageId), checkFailed: true };
    }
    const answered = trigger as { created_at?: string | null; metadata?: Record<string, unknown> | null } | null;
    const anchor = answered?.created_at || args.startedAt || null;
    if (!anchor) return ok(checkpoint, visitorMessageId);

    const { data: newer, error } = await sb
      .from('conversation_messages')
      .select('id,sender_type,sender_id,created_at,metadata,body')
      .eq('conversation_id', conversationId)
      .gt('created_at', anchor)
      .order('created_at', { ascending: true })
      .limit(50);
    if (error) {
      return { ...ok(checkpoint, visitorMessageId), checkFailed: true };
    }

    let latestVisitor: string | null = visitorMessageId;
    let superseded: string | null = null;
    let humanReply = false;
    const answersTap = !!answered && isMenuTap(answered);

    type NewerRow = {
      id: string; sender_type?: string | null; sender_id?: string | null;
      metadata?: Record<string, unknown> | null; body?: string | null;
    };
    for (const m of (newer || []) as NewerRow[]) {
      if (m.id === visitorMessageId) continue;
      const st = String(m.sender_type || '').toLowerCase();
      if (VISITOR_SENDER_TYPES.includes(st)) {
        latestVisitor = m.id;
        if (String(m.body || '').trim() && (answersTap || !isMenuTap(m))) superseded = superseded || m.id;
        continue;
      }
      if (isHumanOperatorMessage(m)) humanReply = true;
    }

    const stale = (reason: StaleReason, humanTakeoverDetected = false): FreshnessVerdict => ({
      fresh: false,
      checkpoint,
      reason,
      supersededByMessageId: superseded,
      latestVisitorMessageId: latestVisitor,
      humanTakeoverDetected,
      checkFailed: false,
    });
    const forVisitor = args.audience !== 'operator';

    // A public human reply always wins over an in-flight AI generation.
    if (forVisitor && humanReply) return stale('human_public_reply', true);

    const hold = await readConversationHold(config, { workspaceId, conversationId, settings: args.settings });
    if (forVisitor) {
      // Taken over without a message (or given to an operator meanwhile).
      const since = (at: unknown) => typeof at === 'string' && Date.parse(at) > Date.parse(anchor);
      const assignedMeanwhile = args.assignedTo !== undefined && !!hold.assignedTo && hold.assignedTo !== args.assignedTo;
      if (hold.holder === 'person' || since(hold.metadata.human_takeover_at) || assignedMeanwhile) {
        return stale('human_takeover', true);
      }

      // vNext blocker 2 — a handoff that was requested or already committed
      // (by this turn's action pipeline, another concurrent turn, a workflow,
      // or an operator) means the conversation no longer belongs to the AI.
      // Delivering a generated answer on top of it produces the classic
      // "I'm connecting you to a human" followed by the AI answering anyway.
      if (hold.holder === 'waiting') {
        const waitedBefore = args.settings?.stop_on_handoff === false && !since(hold.metadata.ai_handoff_at);
        if (!waitedBefore) return stale('handoff_in_progress');
      }
    }

    if (hold.closed) return stale('conversation_closed');
    if (superseded) return stale('superseded_by_newer_visitor_message');
    if (hold.checkFailed) return { ...ok(checkpoint, latestVisitor), checkFailed: true };

    return ok(checkpoint, latestVisitor);
  } catch {
    // Fail OPEN — never mute the assistant because of a diagnostics read.
    return { ...ok(checkpoint, visitorMessageId), checkFailed: true };
  }
}

/** Bounded, log-safe observability payload for ai_agent_runs.metadata. */
export function freshnessMeta(v: FreshnessVerdict): Record<string, unknown> {
  return {
    checkpoint: v.checkpoint,
    fresh: v.fresh,
    reason: v.reason,
    superseded_by_message_id: v.supersededByMessageId,
    human_takeover_detected_before_delivery: v.humanTakeoverDetected,
    check_failed: v.checkFailed,
  };
}

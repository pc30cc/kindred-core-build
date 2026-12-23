/**
 * SHARED INBOUND CONVERSATION LIFECYCLE — one semantics for every channel.
 *
 * Before this module, the Web Widget and the channel ingest path disagreed
 * about what a new customer message does to a finished thread:
 *   • Widget  — silently flipped BOTH `resolved` and `closed` back to `open`
 *               (no timeline event, no realtime echo).
 *   • Channels — reused only `open`/`pending` and created a brand new
 *               conversation for `resolved` as well as `closed`.
 *
 * The canonical rule, applied everywhere now:
 *
 *   previous status │ new real customer message
 *   ────────────────┼───────────────────────────────────────────
 *   open            │ reuse the same conversation
 *   pending         │ reuse → resumed to `open` (customer_replied)
 *   resolved        │ reuse → reopened to `open`
 *                   │        (customer_replied_after_resolution)
 *   closed          │ NOT reused — a new conversation is created and the
 *                   │ archived one is left untouched
 *
 * `resolved` = handled for now, thread may continue.
 * `closed`   = archived/final, never resurrected — but for a customer message
 *              that raced an inactivity close: within the grace it puts that
 *              conversation back as it was, on every channel (idleCloseRace.ts,
 *              migrations 284 and 286), before this lifecycle runs.
 *
 * Both transitions are compare-and-set on the exact previous status, so two
 * simultaneous customer messages serialize on the row lock and produce exactly
 * one transition, one timeline event and one realtime envelope.
 */

import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { recordConversationEvent } from './conversationEvents.js';
import { publishOperatorEvent } from './realtime/publish.js';
import { resumeConversationIfPending } from './conversationPending.js';
import { patchConversationMetadata } from './conversationMetadata.js';
import {
  isInboundCustomerMessageEligibleForResume,
  type ResumeCandidate,
} from './conversationResumeEligibility.js';

/** Statuses a new inbound customer message may attach to. `closed` is absent on purpose. */
export const INBOUND_REUSABLE_STATUSES = ['open', 'pending', 'resolved'] as const;

export type InboundLifecycleDecision =
  | 'reuse'
  | 'resume_pending'
  | 'reopen_resolved'
  | 'create_new_after_closed';

export function decideInboundConversationLifecycle(
  status: string | null | undefined,
): InboundLifecycleDecision {
  switch (String(status ?? '')) {
    case 'pending':
      return 'resume_pending';
    case 'resolved':
      return 'reopen_resolved';
    case 'closed':
      return 'create_new_after_closed';
    default:
      return 'reuse';
  }
}

/**
 * What a finished thread (resolved or closed) clears for the next one
 * (DECISIONS §4 "Reopened conversation"; R-17): the AI's hold on it — a
 * person's takeover, a handoff waiting — so the AI may answer a later thread
 * as its settings say (getConversationState counts human replies and the
 * AI's own only from `ai_thread_reset_at`), and routing's stamp that the
 * thread ended (`routing_thread_ended_at`), by which the visitor's next
 * message re-examines who has the conversation (chatRouting.ts
 * routeHumanBoundConversation).
 */
export function threadEndPatch(now: string): Record<string, unknown> {
  return {
    ai_state: null,
    managed_by_ai: false,
    ai_managed_by_ai: false,
    ai_handoff_requested: false,
    ai_handoff_reason: null,
    ai_handoff_sent: false,
    // A limit's handoff (ai-agent/limitHandoff.ts) was for this thread too.
    ai_limit_handoff_reason: null,
    ai_limit_handoff_committed: false,
    ai_limit_handoff_sent: false,
    ai_limit_handoff_message_sent: false,
    ai_limit_handoff_at: null,
    human_takeover_at: null,
    human_takeover_by: null,
    human_takeover_reason: null,
    routing_pending: false,
    // A transfer's "this department only" was for this thread.
    routing_department_only: null,
    ai_thread_reset_at: now,
    routing_thread_ended_at: now,
  };
}

/**
 * A conversation was resolved or closed (the inbox's status change, Send &
 * resolve): its thread is over — see threadEndPatch. Routing's skip list for
 * it is forgotten too, so a later thread may go to anyone. Never throws.
 */
export async function endConversationThread(
  config: ServerConfig,
  params: { workspaceId: string; conversationId: string },
): Promise<void> {
  try {
    await patchConversationMetadata(config, params.conversationId, threadEndPatch(new Date().toISOString()), params.workspaceId);
    const { error } = await getServiceClient(config).rpc('chat_routing_skip', {
      p_workspace_id: params.workspaceId,
      p_conversation_id: params.conversationId,
      p_user_id: null,
    });
    if (error && error.code !== '42883') console.warn('[conversationLifecycle] skip list reset failed:', error.message);
  } catch { /* best-effort: the next thread is judged as before */ }
}

/**
 * An operator reopened the conversation, or wrote into it to continue it:
 * it is theirs to continue, so the visitor's next message does not re-examine
 * who has it. Never throws.
 */
export async function continueConversationThread(
  config: ServerConfig,
  params: { workspaceId: string; conversationId: string },
): Promise<void> {
  await patchConversationMetadata(config, params.conversationId, { routing_thread_ended_at: null }, params.workspaceId);
}

export type ReopenResult = { reopened: boolean; reason: string };

/**
 * resolved → open, driven exclusively by a genuine inbound customer message.
 * Same contract as `resumeConversationIfPending`: never throws, CAS-guarded,
 * emits one timeline event + one `conversation_updated` realtime envelope.
 */
export async function reopenConversationIfResolved(
  config: ServerConfig,
  params: {
    workspaceId: string;
    conversationId: string;
    /** widget | telegram | bale | whatsapp | instagram */
    source?: string;
    message: ResumeCandidate;
    messageId?: string | null;
  },
): Promise<ReopenResult> {
  const { workspaceId, conversationId, source } = params;
  if (!workspaceId || !conversationId) return { reopened: false, reason: 'missing_ids' };

  const eligibility = isInboundCustomerMessageEligibleForResume(params.message);
  if (!eligibility.eligible) return { reopened: false, reason: eligibility.reason };

  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('conversations')
      .update({ status: 'open', updated_at: new Date().toISOString() })
      .eq('id', conversationId)
      .eq('workspace_id', workspaceId)
      .eq('status', 'resolved')
      .select('id, status, updated_at, metadata')
      .maybeSingle();
    // No match → not resolved anymore (already reopened by a concurrent
    // message, or never resolved). Exactly one winner emits the event.
    if (error || !data) return { reopened: false, reason: 'not_resolved' };

    // A thread resolved before its end was recorded (threadEndPatch): the
    // AI's hold on it is cleared now, before the AI reads this message.
    const meta = (data as { metadata?: Record<string, unknown> | null }).metadata || {};
    if (typeof meta.ai_thread_reset_at !== 'string') {
      const { routing_thread_ended_at: _ended, ...aiReset } = threadEndPatch(new Date().toISOString());
      await patchConversationMetadata(config, conversationId, aiReset, workspaceId);
    }

    void recordConversationEvent(config, {
      workspaceId,
      conversationId,
      eventType: 'reopened',
      actorType: 'visitor',
      actorId: null,
      payload: {
        from: 'resolved',
        to: 'open',
        reason: 'customer_replied_after_resolution',
        source: source || 'widget',
        message_id: params.messageId ?? null,
      },
    });

    void publishOperatorEvent(config, {
      kind: 'conversation_updated',
      conversation_id: conversationId,
      workspace_id: workspaceId,
      actor_id: null,
      changes: { status: { from: 'resolved', to: 'open' } },
      reason: 'customer_replied_after_resolution',
      updated_at: (data as { updated_at?: string }).updated_at,
    });

    return { reopened: true, reason: 'customer_replied_after_resolution' };
  } catch {
    return { reopened: false, reason: 'error' };
  }
}

/**
 * Single call site for every ingest path, executed AFTER the inbound message
 * row is committed. Both helpers are CAS-guarded on mutually exclusive
 * statuses, so at most one of them can transition the thread.
 *
 * `knownStatus`: the thread's status as a write made after the message was
 * committed returned it (the widget's `updated_at` touch). Only the helper
 * that can match is then run — each helper is a conditional UPDATE, and for
 * the common open thread both used to be sent just to match nothing. Omitted
 * or null: both run, as before.
 */
export async function applyInboundConversationLifecycle(
  config: ServerConfig,
  params: {
    workspaceId: string;
    conversationId: string;
    source?: string;
    message: ResumeCandidate;
    messageId?: string | null;
    knownStatus?: string | null;
  },
): Promise<{ transition: 'resumed_pending' | 'reopened_resolved' | 'none'; reason: string }> {
  const known = params.knownStatus ?? null;
  if (known !== null && known !== 'pending' && known !== 'resolved') {
    return { transition: 'none', reason: 'not_resolved' };
  }

  if (known === null || known === 'pending') {
    const resumed = await resumeConversationIfPending(config, params);
    if (resumed.resumed) return { transition: 'resumed_pending', reason: resumed.reason };
    if (known === 'pending') return { transition: 'none', reason: resumed.reason };
  }

  const reopened = await reopenConversationIfResolved(config, params);
  if (reopened.reopened) return { transition: 'reopened_resolved', reason: reopened.reason };

  return { transition: 'none', reason: reopened.reason };
}

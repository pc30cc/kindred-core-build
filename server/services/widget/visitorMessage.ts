/**
 * What happens once a visitor's message is stored: the steps every one of them
 * takes, whatever wrote it. POST /message (routes/widget.ts) uses the parts;
 * the away thread's message and a form's answers go through
 * deliverVisitorMessage whole.
 */
import type { ServerConfig } from '../../config.js';
import type { ServiceClient } from '../../supabase.js';
import { maybeRunAiAssistantAfterVisitorMessage } from '../ai-agent/engine.js';
import { clearAiManagementForPlatformOff, commitNeedsHuman, type PlatformOffReason } from '../ai-agent/handoffState.js';
import { logRun as logAiRun } from '../ai-agent/logs.js';
import { routeHumanBoundConversation } from '../chatRouting.js';
import { applyInboundConversationLifecycle } from '../conversationLifecycle.js';
import { notifyInboundMessage } from '../push/index.js';
import { buildMessageEnvelope, publishConversationEvent } from '../realtime/publish.js';
import { reopenAfterIdleCloseRace } from './visitorConversations.js';

/**
 * Pass E12-Hardening — the AI-off verdict for a visitor message, computed
 * once. When OFF, no AI side-effect may run and the conversation must leave
 * the Automated inbox for the Main Inbox. P0-G — this delegates to the ONE
 * canonical visitor-facing gate instead of re-reading platform flags
 * locally: the previous local copy ignored the plan module and the
 * per-workspace platform_disabled latch, so the widget could believe AI was
 * live while the engine skipped it, stranding conversations in the Automated
 * inbox with no responder. Fail-closed, matching the canonical gate: an
 * unreadable gate is AI off, so the conversation lands in the Main Inbox
 * where a human will actually see it.
 */
export async function platformAiVerdict(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ off: boolean; reason: PlatformOffReason }> {
  try {
    const { isAutoAnswerAllowedForWorkspace } = await import('../ai-agent/platformGuards.js');
    const gate = await isAutoAnswerAllowedForWorkspace(config, workspaceId);
    if (gate.allowed !== true) return { off: true, reason: (gate.reason || 'platform_ai_disabled') as PlatformOffReason };
    return { off: false, reason: 'platform_ai_disabled' };
  } catch {
    return { off: true, reason: 'auto_answer_guard_error' };
  }
}

/**
 * With platform AI OFF, the conversation is NOT left stuck in Automated:
 * AI-managed metadata is cleared defensively, for new and reused
 * conversations alike (idempotent; no-op if nothing set). Never throws.
 */
export async function restoreMainInboxWhenAiOff(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; reason: PlatformOffReason; logTag: string },
): Promise<void> {
  try {
    const restored = await clearAiManagementForPlatformOff(config, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      reason: input.reason,
    });
    // Logged only when the conversation actually moved back to the main
    // inbox: with platform AI off this runs on every visitor message.
    if (restored.changed) {
      console.log(`[${input.logTag}] platform_ai_disabled_restore`, {
        workspace_id: input.workspaceId,
        conversation_id: input.conversationId,
        reason: input.reason,
        previous_ai_state: restored.previousAiState,
      });
    }
  } catch (e) {
    console.warn(`[${input.logTag}] platform_ai_disabled_restore_failed:`, e?.message || e);
  }
}

/**
 * Phase 3 — AI Agent runtime, after a visitor message was stored.
 *
 * The engine respects ai_agent_settings.mode and runtime policy:
 *   - off / disabled                → no-op
 *   - suggest_only                  → operator-only suggestion
 *   - auto_reply_when_offline       → reply when operators offline
 *   - auto_reply_until_human_joins  → reply until human posts
 *   - auto_reply_always             → reply (capped + safety)
 *
 * Fire-and-forget: must never block the widget's response. Callers skip it
 * on a duplicate replay (the original send already triggered, or correctly
 * skipped, exactly one AI run for the message) and with platform AI off.
 */
export function runAiAfterVisitorMessage(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversationId: string;
    visitorMessageId: string;
    question: string;
    shownLocale?: string | null;
    /** The language the visitor's widget speaks (`ui_language`). */
    uiLanguage?: string | null;
    pageContext?: Parameters<typeof maybeRunAiAssistantAfterVisitorMessage>[1]['pageContext'];
    nudgeContext?: Parameters<typeof maybeRunAiAssistantAfterVisitorMessage>[1]['nudgeContext'];
    logTag: string;
  },
): void {
  void maybeRunAiAssistantAfterVisitorMessage(config, {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    visitorMessageId: input.visitorMessageId,
    question: input.question,
    shownLocale: input.shownLocale,
    uiLanguage: input.uiLanguage,
    pageContext: input.pageContext,
    nudgeContext: input.nudgeContext,
  })
    .then(async (result) => {
      // Observability: several engine outcomes (empty question, agent
      // disabled, duplicate suggestion, internal failure) return without
      // writing an ai_agent_runs row, which makes a silent AI impossible
      // to diagnose from the database. Persist those outcomes here.
      if (!result || result.runId) return;
      try {
        await logAiRun(config, {
          workspaceId: input.workspaceId,
          conversationId: input.conversationId,
          visitorMessageId: input.visitorMessageId,
          runType: 'skip',
          mode: 'unknown',
          status: result.action === 'failed' ? 'failed' : 'skipped',
          inputText: input.question,
          skipReason: result.reason || result.action || 'unlogged_outcome',
          metadata: { engine_outcome: result.action || null, engine_reason: result.reason || null },
        });
      } catch { /* diagnostics must never break the visitor flow */ }
    })
    .catch((e) =>
      console.warn(`[${input.logTag}] AI Agent engine error:`, e?.message || e),
    );
}

/** The row as MESSAGE columns read it back from the insert. */
export type StoredVisitorMessage = Parameters<typeof buildMessageEnvelope>[0] & { id: string };

/**
 * Everything after the insert, in POST /message's order: the conversation's
 * recency and the inactivity close it may have raced, the reopening of a
 * resolved or pending one, the main inbox while the platform's AI is off,
 * routing to a person, the live Inbox, the team's phones, and the AI's turn
 * (none for a message that asks for the team: `toTeam`).
 * Once per message: a retry that finds its message stored does not call it.
 */
export async function deliverVisitorMessage(
  config: ServerConfig,
  supabase: ServiceClient,
  input: {
    workspaceId: string;
    conversationId: string;
    row: StoredVisitorMessage;
    text: string;
    senderName: string | null;
    attachmentCount?: number;
    shownLocale: string | null;
    uiLanguage?: string;
    /** Routing says nothing to the visitor (nobody online, the queue). */
    quiet?: boolean;
    /** The visitor asked for a person: the chat waits for the team, and the AI does not answer. One the team has is left as it is. */
    toTeam?: boolean;
    logTag: string;
  },
): Promise<void> {
  const { workspaceId, conversationId, row, text } = input;
  const attachmentCount = input.attachmentCount ?? 0;
  const { off: platformAiOff, reason: platformAiOffReason } = await platformAiVerdict(config, workspaceId);
  const { data: touched } = await supabase.from('conversations')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', conversationId)
    .select('status')
    .maybeSingle();
  let touchedStatus = typeof touched?.status === 'string' ? touched.status : null;
  // A message that raced the inactivity close puts the conversation back as it
  // was (within the grace), then runs its lifecycle.
  if (touchedStatus === 'closed') {
    const restored = await reopenAfterIdleCloseRace(config, supabase, { workspaceId, conversationId, messageId: row.id });
    if (restored) touchedStatus = restored;
  }
  const lifecycle = await applyInboundConversationLifecycle(config, {
    workspaceId,
    conversationId,
    source: 'widget',
    messageId: row.id,
    knownStatus: touchedStatus,
    message: { senderType: 'contact', direction: 'inbound', text, attachmentCount },
  });
  // Before routing: the restore rewrites the metadata routing reads.
  if (platformAiOff) await restoreMainInboxWhenAiOff(config, { workspaceId, conversationId, reason: platformAiOffReason, logTag: input.logTag });
  if (input.toTeam) await commitNeedsHuman(config, { workspaceId, conversationId, reason: 'human_request' });
  void routeHumanBoundConversation(config, {
    workspaceId,
    conversationId,
    platformAiOff: platformAiOff || input.toTeam === true,
    reopened: lifecycle?.transition === 'reopened_resolved',
    ...(input.quiet ? { quiet: true } : {}),
  });
  publishConversationEvent(config, workspaceId, conversationId, buildMessageEnvelope(row)).catch(() => {});
  void notifyInboundMessage(config, {
    workspaceId,
    conversationId,
    messageId: row.id,
    text,
    senderName: input.senderName,
    channel: 'widget',
    ...(attachmentCount ? { attachmentCount } : {}),
  });
  if (!platformAiOff && !input.toTeam && text.trim()) {
    runAiAfterVisitorMessage(config, {
      workspaceId,
      conversationId,
      visitorMessageId: row.id,
      question: text,
      shownLocale: input.shownLocale,
      uiLanguage: input.uiLanguage,
      logTag: input.logTag,
    });
  }
}

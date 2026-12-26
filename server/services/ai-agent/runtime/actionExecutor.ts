/**
 * AI Agent — C2B central runtime action executor.
 *
 * Single source of truth for safe side-effects:
 *   - reply_template (insert AI message via insertAiMessage)
 *   - handoff (markNeedsHuman + handoff template + flags)
 *   - mark_priority (conversation.priority update)
 *   - tool_executed for handoff_to_operator / mark_priority
 *
 * While a person holds the chat (conversationHold.ts, read again before each
 * action) none of them runs: the action is marked skipped, `human_takeover`.
 *
 * Anything else is left untouched (planned). Engine still owns the high-level
 * decision flow (LLM, retrieval, etc.); this module just executes leaves.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import type { RuntimeAction } from './types.js';
import { insertAiMessage, deriveAgentDisplay } from '../responder.js';
import { commitNeedsHuman, routeAfterHandoff } from '../handoffState.js';
import { readConversationHold } from '../conversationHold.js';
import { updateRuntimeFlags } from './conversationState.js';
import { handoffAckMessage } from './templates.js';
import type { AgentSettings } from '../settings.js';

export interface ExecutorContext {
  config: ServerConfig;
  workspaceId: string;
  conversationId: string;
  responseLanguage: string;
  settings: AgentSettings;
  runId?: string | null;
}

export interface ExecutionResult {
  insertedMessageIds: string[];
  triggerExecutedIds: string[];
  handoffExecuted: boolean;
  priorityUpdated: boolean;
  toolUsedNames: string[];
}

export async function executeRuntimeActions(
  ctx: ExecutorContext,
  actions: RuntimeAction[],
): Promise<ExecutionResult> {
  const result: ExecutionResult = {
    insertedMessageIds: [], triggerExecutedIds: [],
    handoffExecuted: false, priorityUpdated: false, toolUsedNames: [],
  };
  if (!actions || !actions.length) return result;

  for (const a of actions) {
    if (!a.executed) continue;

    const { holder } = await readConversationHold(ctx.config, ctx);
    if (holder === 'person') {
      a.executed = false;
      a.skippedReason = 'human_takeover';
      continue;
    }

    if (a.type === 'reply_template') {
      const body = a.payload?.body as string | undefined;
      if (!body) continue;
      const display = deriveAgentDisplay(ctx.settings);
      try {
        const ins = await insertAiMessage(ctx.config, {
          workspaceId: ctx.workspaceId,
          conversationId: ctx.conversationId,
          body,
          source: 'ai_agent' as const,
          runId: ctx.runId ?? null,
          mode: ctx.settings.mode,
          handoff: false,
          agentName: display.agentName,
          agentLogoUrl: display.agentLogoUrl,
        });
        if (ins.id) {
          result.insertedMessageIds.push(ins.id);
          a.payload.messageId = ins.id;
        }
        if (a.source === 'message_trigger' && a.sourceId) {
          await updateRuntimeFlags(ctx.config, ctx.conversationId, {
            appendTriggerId: a.sourceId,
          }).catch(() => {});
          result.triggerExecutedIds.push(a.sourceId);
        }
      } catch (err: unknown) {
        console.warn('[ai-agent.runtime.executor] reply_template failed:', (err as Error)?.message || err);
      }
      continue;
    }

    if (a.type === 'handoff' || (a.type === 'tool_executed' && a.sourceName === 'handoff_to_operator')) {
      try {
        // Idempotency: a handoff that already waits is not made or announced
        // again. We still mark dedup flag so downstream sees it.
        if (holder === 'waiting') {
          await updateRuntimeFlags(ctx.config, ctx.conversationId, { handoffSent: true }).catch(() => {});
          if (a.source === 'message_trigger' && a.sourceId) {
            await updateRuntimeFlags(ctx.config, ctx.conversationId, {
              appendTriggerId: a.sourceId,
            }).catch(() => {});
            result.triggerExecutedIds.push(a.sourceId);
          }
          if (a.type === 'tool_executed') result.toolUsedNames.push('handoff_to_operator');
          result.handoffExecuted = true;
          console.log('[ai-agent.runtime.executor] handoff skipped — one already waits', { conversationId: ctx.conversationId });
          continue;
        }
        // vNext blocker 1 — commit needs_human FIRST (truthfulness), then
        // acknowledge, then route. Routing inserts its own outcome message
        // ("X joined" / "no one's available"), so it must run last or the
        // visitor sees the outcome before the AI says anything.
        const commit = await commitNeedsHuman(ctx.config, {
          workspaceId: ctx.workspaceId,
          conversationId: ctx.conversationId,
          reason: 'human_request',
          settings: ctx.settings,
        });
        if (commit.held) {
          // Taken (or handed off) between the read above and the write.
          a.executed = false;
          a.skippedReason = commit.held === 'person' ? 'human_takeover' : 'handoff_already_sent';
          continue;
        }
        if (!commit.ok) {
          console.warn('[ai-agent.runtime.executor] handoff state commit failed — ack suppressed', { conversationId: ctx.conversationId });
          continue;
        }
        const display = deriveAgentDisplay(ctx.settings);
        const ack = await handoffAckMessage(ctx.config, ctx.settings, ctx.responseLanguage);
        const ins = await insertAiMessage(ctx.config, {
          workspaceId: ctx.workspaceId,
          conversationId: ctx.conversationId,
          body: ack,
          source: 'ai_agent_handoff',
          runId: ctx.runId ?? null,
          mode: ctx.settings.mode,
          handoff: true,
          agentName: display.agentName,
          agentLogoUrl: display.agentLogoUrl,
        });
        if (ins.id) result.insertedMessageIds.push(ins.id);
        await routeAfterHandoff(ctx.config, {
          workspaceId: ctx.workspaceId,
          conversationId: ctx.conversationId,
          commit,
        });
        await updateRuntimeFlags(ctx.config, ctx.conversationId, { handoffSent: true }).catch(() => {});
        if (a.source === 'message_trigger' && a.sourceId) {
          await updateRuntimeFlags(ctx.config, ctx.conversationId, {
            appendTriggerId: a.sourceId,
          }).catch(() => {});
          result.triggerExecutedIds.push(a.sourceId);
        }
        if (a.type === 'tool_executed') result.toolUsedNames.push('handoff_to_operator');
        result.handoffExecuted = true;

      } catch (err: unknown) {
        console.warn('[ai-agent.runtime.executor] handoff failed:', (err as Error)?.message || err);
      }
      continue;
    }

    if (a.type === 'mark_priority' || (a.type === 'tool_executed' && a.sourceName === 'mark_priority')) {
      const raw = String(a.payload?.priority || a.payload?.level || 'high').toLowerCase();
      // conversation_priority enum: low | normal | high | urgent
      const ALLOWED = new Set(['low', 'normal', 'high', 'urgent']);
      const desired = ALLOWED.has(raw) ? raw : 'high';
      try {
        const sb = getServiceClient(ctx.config);
        const { error } = await sb.from('conversations').update({ priority: desired })
          .eq('id', ctx.conversationId)
          .eq('workspace_id', ctx.workspaceId);
        if (error) throw error;
        result.priorityUpdated = true;
        if (a.type === 'tool_executed') result.toolUsedNames.push('mark_priority');
        console.log('[ai-agent.runtime.executor] mark_priority', { conversationId: ctx.conversationId, priority: desired });
      } catch (err: unknown) {
        console.warn('[ai-agent.runtime.executor] mark_priority failed:', (err as Error)?.message || err);
      }
      continue;
    }

    if (a.type === 'tool_executed' && a.sourceName === 'search_kb') {
      // Marker only — retrieval already happens upstream.
      result.toolUsedNames.push('search_kb');
      continue;
    }
  }

  return result;
}

export function planOnly(action: RuntimeAction, reason: string): RuntimeAction {
  return { ...action, executed: false, skippedReason: action.skippedReason || reason };
}
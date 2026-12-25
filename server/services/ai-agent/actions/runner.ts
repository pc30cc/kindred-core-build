/**
 * AI Agent — Phase 3 action runner.
 *
 * Thin adapter over the EXISTING canonical executors. No second execution
 * framework: handoff and priority go through runtime/actionExecutor.ts,
 * tags/notes reuse the same table contracts as runtime/workflowExecutor.ts,
 * business hours reuses the widget availability resolver.
 */
import type { ServerConfig } from '../../../config.js';
import { executeRuntimeActions, type ExecutorContext } from '../runtime/actionExecutor.js';
import { addConversationTag } from '../runtime/conversationTags.js';
import { getOperatorAvailability } from '../availability.js';
import { MAX_TAGS_PER_CONVERSATION } from './catalog.js';

export interface ActionRunResult {
  ok: boolean;
  reason: string;
  data?: Record<string, unknown>;
}

export interface ActionRunner {
  run(name: string, args: Record<string, unknown>): Promise<ActionRunResult>;
}

export function createRealActionRunner(ctx: ExecutorContext & { locale?: string }): ActionRunner {
  return {
    async run(name, args): Promise<ActionRunResult> {
      try {
        if (name === 'handoff_to_operator') {
          const res = await executeRuntimeActions(ctx, [{
            type: 'handoff', source: 'internal_tool', sourceName: 'handoff_to_operator',
            reason: 'ai_planned', executed: true, payload: {},
          }]);
          return res.handoffExecuted
            ? { ok: true, reason: 'handoff_executed', data: { messageIds: res.insertedMessageIds } }
            : { ok: false, reason: 'handoff_failed' };
        }
        if (name === 'mark_priority') {
          const res = await executeRuntimeActions(ctx, [{
            type: 'mark_priority', source: 'internal_tool', sourceName: 'mark_priority',
            reason: 'ai_planned', executed: true, payload: { priority: args.priority },
          }]);
          return res.priorityUpdated
            ? { ok: true, reason: 'priority_updated', data: { priority: args.priority } }
            : { ok: false, reason: 'priority_update_failed' };
        }
        if (name === 'add_tag') {
          return await addConversationTag(ctx.config, {
            workspaceId: ctx.workspaceId, conversationId: ctx.conversationId,
            tag: String(args.tag), max: MAX_TAGS_PER_CONVERSATION,
          });
        }
        if (name === 'add_internal_note') {
          // Repository evidence: conversation_notes.author_id is NOT NULL and
          // no AI/system author identity exists (DEFAULT_HOST_CAPABILITIES
          // .supportsInternalNotes === false). Never attempt execution.
          return { ok: false, reason: 'capability_unsupported' };
        }
        if (name === 'get_business_hours') {
          const av = await getOperatorAvailability(ctx.config, ctx.workspaceId, ctx.locale || 'en');
          return { ok: true, reason: 'business_hours_read', data: { state: av.state, reason: av.reason } };
        }
        if (name === 'search_kb') {
          return { ok: true, reason: 'search_kb_marker' };
        }
        return { ok: false, reason: 'no_executor' };
      } catch (err: unknown) {
        console.warn('[ai-agent.actions] runner failed:', (err as Error)?.message || err);
        return { ok: false, reason: 'execution_error' };
      }
    },
  };
}

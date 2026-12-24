/**
 * AI Agent engine — standalone orchestration helpers.
 *
 * Mechanically extracted from server/services/ai-agent/engine.ts (Phase 5
 * engine extraction, Commit A). Every function here is self-contained --
 * none of them close over runInternal()'s mutable local state, they only
 * take parameters -- so this move carries no behavior risk. No behavior
 * change; text unchanged apart from import path depth (moved one
 * directory deeper).
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import type { AgentSettings } from '../settings.js';
import type { RuntimeAction, RuntimeEvaluationContext } from '../runtime/types.js';
import type { PreflightResult } from './preflightStage.js';
import type { ContextStageResult } from './contextStage.js';
import type { LogRunInput } from '../logs.js';
import type { MaybeRunResult } from './types.js';
import { textMatchesLocale } from '../../platformRegion.js';
import { DEFAULT_AI_FALLBACK_MESSAGE } from '../../../../shared/systemMessages.js';
import { isBotProvider } from '../../../../shared/channels/botProviders.js';
import { pickHandoffOfflineMessage, hasOfflineContactCapability } from '../runtime/templates.js';
import { evaluateMessageTriggers } from '../runtime/triggerRuntime.js';
import { evaluateWorkflows, buildWorkflowMetadata } from '../runtime/workflowRuntime.js';
import { evaluateInternalTools } from '../runtime/toolRuntime.js';
import { executeRuntimeActions } from '../runtime/actionExecutor.js';
import { executeMatchedWorkflows, buildExecutedWorkflowMetadata } from '../runtime/workflowExecutor.js';

/**
 * What a turn did whose reply is not delivered, because the chat moved on: no
 * more than that, unless the model's own action handed the chat to the team.
 * Then the reply is dropped because of that very hand-over, and the run says so.
 */
export function undeliveredReplyOutcome(
  staleReason: string | null,
  turn: { modelHandedOff: boolean; canAutoReply: boolean },
): {
  row: Pick<LogRunInput, 'runType' | 'status' | 'skipReason'>;
  metadata: Record<string, unknown>;
  result: Pick<MaybeRunResult, 'ran' | 'action' | 'reason'>;
} {
  if (turn.modelHandedOff) {
    const reason = 'model_handoff';
    return {
      row: { runType: 'handoff', status: 'handoff', skipReason: reason },
      metadata: { handoff_committed: true, final_handoff_source: 'model' },
      result: { ran: true, action: 'handoff', reason },
    };
  }
  const reason = `stale_${staleReason || 'superseded'}`;
  return {
    row: { runType: turn.canAutoReply ? 'auto_reply' : 'suggestion', status: 'skipped', skipReason: reason },
    metadata: {},
    result: { ran: false, action: 'skipped', reason },
  };
}

/**
 * AI-online / human-offline is a valid, common state (the AI keeps
 * answering around the clock even when the team is asleep) — but the
 * moment the AI itself needs to hand off, a visitor must never be told
 * "connecting you to an agent" when nobody is actually online. This picks
 * the right acknowledgement and never promises a callback the workspace
 * has no way to make (see pickHandoffOfflineMessage).
 */
export async function resolveHandoffAckMessage(
  config: ServerConfig,
  workspaceId: string,
  locale: string,
  isTeamOffline: boolean,
  onlineMessage: string,
  conversationId?: string | null,
): Promise<string> {
  // `isTeamOffline` comes from the caller, usually the widget availability
  // resolver (business hours and, with them off, the operators' own status
  // and schedule). The workspace's reachability is read again here as a
  // second signal, so a stale or optimistic verdict never promises a live
  // operator while every operator is offline.
  let offline = isTeamOffline;
  if (!offline) {
    try {
      const { isWorkspaceUnreachable } = await import('../../channels/telegram/runtime.js');
      offline = await isWorkspaceUnreachable(config, workspaceId, locale);
    } catch { /* keep the availability verdict */ }
  }
  // Routing is the third: "connecting you" is said only when routing can
  // actually give the visitor someone now (a member who receives chats is
  // here), never followed by "nobody is online" a second later.
  if (!offline) {
    try {
      const { anyChatOperatorPresent } = await import('../../chatRouting.js');
      offline = !(await anyChatOperatorPresent(config, workspaceId));
    } catch { /* keep the availability verdict */ }
  }
  if (!offline) return onlineMessage;

  // Messenger conversations speak the operator-authored offline copy of their
  // plugin, so the visitor sees exactly one consistent away message instead of
  // "connecting you to an agent" followed by the offline screen.
  const channelBody = conversationId
    ? await resolveChannelOfflineBody(config, workspaceId, conversationId, locale).catch(() => null)
    : null;
  if (channelBody) return channelBody;

  try {
    const sb = getServiceClient(config);
    const { data } = await sb
      .from('widget_prechat_settings')
      .select('ask_email, ask_phone')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    return pickHandoffOfflineMessage(
      locale,
      hasOfflineContactCapability(data as { ask_email?: boolean | null; ask_phone?: boolean | null } | null),
    );
  } catch {
    return pickHandoffOfflineMessage(locale, true);
  }
}

/** A messenger's own offline copy, straight from its plugin's settings. */
async function resolveChannelOfflineBody(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string,
  locale: string,
): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', conversationId)
    .maybeSingle();
  const metadata = (data as { metadata?: Record<string, unknown> | null } | null)?.metadata || {};
  const provider = metadata.channel;
  if (!isBotProvider(provider)) return null;
  const [{ getInstallation }, telegram] = await Promise.all([
    import('../../plugins/state.js'),
    import('../../channels/telegram/settings.js'),
  ]);
  const installation = await getInstallation(config, workspaceId, provider);
  if (!installation) return null;
  const settings = telegram.parseTelegramSettings(installation.settings);
  const key = telegram.locksWritingWhenAway(settings, provider) ? 'offlineLocked' : 'offlineNotice';
  const body = telegram.resolveLocalizedMessage(settings, locale, key, locale);
  return body && body.trim() ? body : null;
}



export function pickHandoffAck(locale: string | undefined, agentName: string): string {
  const l = (locale || 'en').toLowerCase();
  if (l.startsWith('fa')) return `باشه — همین الان شما را به یک کارشناس انسانی وصل می‌کنم.`;
  if (l.startsWith('tr')) return `Tamam — sizi bir temsilciye bağlıyorum.`;
  return `Sure — I'll connect you with a human agent.`;
}

export function pickGreeting(locale: string | undefined, _agentName: string): string {
  const l = (locale || 'en').toLowerCase();
  if (l.startsWith('fa')) return 'سلام! چطور می‌توانم کمکتان کنم؟';
  if (l.startsWith('tr')) return 'Merhaba! Size nasıl yardımcı olabilirim?';
  if (l.startsWith('ar')) return 'مرحباً! كيف يمكنني مساعدتك؟';
  return 'Hi! How can I help?';
}

/**
 * The visitor asked about the page they are on and it is not among the
 * agent's sources. Said to the VISITOR, so no dashboard path (the owner
 * sees the page in the AI's run log): what the agent cannot do, and who can.
 */
export function pickPageNotIndexed(locale: string | undefined): string {
  const l = (locale || 'en').toLowerCase();
  if (l.startsWith('fa')) return 'هنوز نمی‌توانم محتوای این صفحه را بخوانم، برای همین درباره‌اش چیزی نمی‌توانم بگویم. اگر بخواهید، بنویسید که با یکی از همکاران صحبت کنید تا کمکتان کند.';
  if (l.startsWith('tr')) return 'Bu sayfayı henüz okuyamıyorum, bu yüzden hakkında bilgi veremiyorum. İsterseniz bir temsilciyle görüşmek istediğinizi yazın, ekibimizden biri yardımcı olsun.';
  return "I can't read this page yet, so I can't tell you about it. If you'd like, ask to talk to a person and a teammate will help.";
}

/**
 * Said in place of a reply that did nothing but report an action the server
 * did not take: it was not done, and who can help.
 */
export function pickActionNotDone(locale: string | undefined): string {
  const l = (locale || 'en').toLowerCase();
  if (l.startsWith('fa')) return 'این کار را خودم نمی‌توانم انجام بدهم. اگر بخواهید، بنویسید که با یکی از همکاران صحبت کنید تا کمکتان کند.';
  if (l.startsWith('tr')) return 'Bunu kendim yapamıyorum. İsterseniz bir temsilciyle görüşmek istediğinizi yazın, ekibimizden biri yardımcı olsun.';
  return "I can't do that myself. If you'd like, ask to talk to a person and a teammate will help.";
}

/**
 * The owner's hand-over line (`settings.fallback_message`) when the visitor
 * reads its language, else null (the caller then takes the built-in
 * localized line). It is one string with no language: used only in the
 * visitor's script (textMatchesLocale, the rule intro.ts applies to legacy
 * single-string fields), and the column's English default only for an
 * English visitor.
 */
export function ownerFallbackMessage(text: string | null | undefined, locale: string | undefined): string | null {
  const t = (text || '').trim();
  if (!t) return null;
  const base = (locale || 'en').toLowerCase().split('-')[0];
  if (t === DEFAULT_AI_FALLBACK_MESSAGE) return base === 'en' ? t : null;
  return textMatchesLocale(t, base) ? t : null;
}
export function pickPageNoUrl(locale: string | undefined): string {
  const l = (locale || 'en').toLowerCase();
  if (l.startsWith('fa')) return 'من به آدرس صفحه فعلی دسترسی ندارم. لطفاً لینک صفحه را بفرستید یا ویجت را روی همان صفحه باز کنید.';
  if (l.startsWith('tr')) return 'Mevcut sayfanın adresine erişimim yok. Lütfen sayfanın bağlantısını gönderin veya widget\u2019ı o sayfada açın.';
  return 'I do not have the URL of the page you are on. Please share the page link or open the widget on that page.';
}

/** E2C — detect "what is this page" / "what page am I on" style intents. */
const PAGE_INTENT_PATTERNS: RegExp[] = [
  // Persian
  /این\s*صفحه/i,
  /صفحه[ای|‌ای]?\s*که\s*(الان|اکنون)?\s*(داخل(ش)?|توی|تو)\s*(هستم|هستیم)/i,
  /الان\s*(داخل|توی)\s*چه\s*صفحه/i,
  /محتوای\s*این\s*صفحه/i,
  /درباره\s*این\s*صفحه/i,
  // Turkish
  /bu\s*sayfa/i,
  /(şu\s*an|şuan)\s*hangi\s*sayfada/i,
  // English
  /\b(this|current)\s+page\b/i,
  /\bwhat\s+page\s+am\s+i\s+on\b/i,
  /\bexplain\s+this\s+page\b/i,
];
export function detectPageIntent(text: string): boolean {
  const t = (text || '').trim();
  if (!t || t.length > 300) return false;
  for (const p of PAGE_INTENT_PATTERNS) if (p.test(t)) return true;
  return false;
}

/**
 * C2A — execute the safe non-handoff routing side-effects in-place.
 * Currently only `mark_priority` is supported (existing column).
 * Other actions are planned-only and already logged.
 */
export async function applySafeRoutingSideEffects(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string,
  result: { actions: Array<Pick<RuntimeAction, 'type' | 'executed' | 'payload' | 'sourceId'>> } | null,
): Promise<void> {
  if (!result || !conversationId) return;
  const sb = getServiceClient(config);
  for (const a of result.actions) {
    if (!a.executed) continue;
    if (a.type === 'mark_priority') {
      const desired = (a.payload?.priority || a.payload?.level || 'high') as string;
      try {
        await sb
          .from('conversations')
          .update({ priority: desired })
          .eq('id', conversationId)
          .eq('workspace_id', workspaceId);
        console.log('[ai-agent.runtime.routing] executed mark_priority', { conversationId, priority: desired });
      } catch (err) {
        console.warn('[ai-agent.runtime.routing] mark_priority failed:', err?.message || err);
      }
    }
  }
}

/** A run's metadata the caller keeps: read, then replaced, by the hooks below. */
interface MetaRef<T> { get: () => T; set: (v: T) => void }

type NoAnswerStrategyMeta = { action: string; confidence: number | null; reason: string | null };

export interface NoAnswerHooksResult {
  handoffExecuted: boolean;
  lastMessageId: string | null;
  /**
   * A workflow wrote to the visitor, stops the AI and handed nothing off: what
   * they answer comes next. One that stops the AI without a word (a priority)
   * leaves them to the team as before.
   */
  workflowStoppedAi: boolean;
}

/**
 * C2B — evaluate ai_no_answer triggers / workflows and (optionally) the
 * internal handoff_to_operator tool. Mutates the provided meta refs.
 */
export async function evaluateNoAnswerHooks(args: {
  config: ServerConfig;
  workspaceId: string;
  conversationId: string;
  locale: string;
  settings: AgentSettings;
  buildEvalCtx: (extra?: { answerStrategy?: NoAnswerStrategyMeta }) => RuntimeEvaluationContext;
  runtimeCfg: PreflightResult['runtimeCfg'];
  decisionTimeline: string[];
  strategyMeta: NoAnswerStrategyMeta;
  triggerMetaRef: MetaRef<ContextStageResult['triggerMeta']>;
  workflowMetaRef: MetaRef<ContextStageResult['workflowMeta']>;
  toolMetaRef: MetaRef<ContextStageResult['toolMeta']>;
}): Promise<NoAnswerHooksResult> {
  const summary: NoAnswerHooksResult = { handoffExecuted: false, lastMessageId: null, workflowStoppedAi: false };
  if (!args.runtimeCfg) return summary;
  try {
    const ctx = args.buildEvalCtx({ answerStrategy: args.strategyMeta });
    const trig = evaluateMessageTriggers(ctx, 'ai_no_answer');
    if (trig.matchedTriggerIds.length) {
      args.decisionTimeline.push('ai_no_answer_trigger_evaluated');
      // Execute safe trigger actions for ai_no_answer (handoff/send_message).
      const exec = await executeRuntimeActions({
        config: args.config, workspaceId: args.workspaceId, conversationId: args.conversationId,
        responseLanguage: args.locale, settings: args.settings, runId: null,
      }, trig.executed);
      if (exec.handoffExecuted) summary.handoffExecuted = true;
      if (exec.insertedMessageIds.length) summary.lastMessageId = exec.insertedMessageIds[exec.insertedMessageIds.length - 1];
      const cur = args.triggerMetaRef.get();
      args.triggerMetaRef.set({
        matched: [...cur.matched, ...trig.matchedTriggerIds.map((id, i) => ({ id, name: trig.matchedTriggerNames[i] || id }))],
        // A person holding the chat stops an action at the last moment (actionExecutor.ts).
        executed: [...cur.executed, ...trig.executed.filter((a) => a.executed).map((a, i) => ({
          id: a.sourceId, name: a.sourceName,
          action_type: a.type === 'reply_template' ? 'send_message' : a.type,
          messageId: exec.insertedMessageIds[i] || null,
        }))],
        planned: [...cur.planned, ...trig.planned.map((a) => ({ id: a.sourceId, name: a.sourceName, action_type: a.type, reason: a.skippedReason || a.reason || null }))],
        skipped: [...cur.skipped, ...[...trig.skipped, ...trig.executed.filter((a) => !a.executed)].map((a) => ({ id: a.sourceId, name: a.sourceName, reason: a.skippedReason || a.reason || null }))],
      });
    }
    const wf = evaluateWorkflows(ctx, 'ai_no_answer');
    if (wf.matchedWorkflowIds.length) {
      args.decisionTimeline.push('workflow_matched');
      // Pass D — execute safe workflow steps for ai_no_answer.
      const exec = await executeMatchedWorkflows(
        {
          config: args.config, workspaceId: args.workspaceId, conversationId: args.conversationId,
          responseLanguage: args.locale, settings: args.settings, runId: null,
        },
        wf,
        ctx,
      );
      const execMeta = buildExecutedWorkflowMetadata(exec);
      const planMeta = buildWorkflowMetadata(wf);
      const cur = args.workflowMetaRef.get();
      args.workflowMetaRef.set({
        matchedWorkflowIds: [...cur.matchedWorkflowIds, ...planMeta.matchedWorkflowIds],
        matchedWorkflowNames: [...cur.matchedWorkflowNames, ...planMeta.matchedWorkflowNames],
        executedActions: [...(cur.executedActions || []), ...execMeta.executedActions],
        blockedActions: [...(cur.blockedActions || []), ...execMeta.blockedActions],
        plannedActions: [...cur.plannedActions, ...execMeta.plannedActions],
        skippedActions: [...cur.skippedActions, ...execMeta.skippedActions, ...planMeta.skippedActions],
        runtimeExecutionEnabled: true,
        safeExecutionOnly: true,
      });
      if (execMeta.executedActions.length) args.decisionTimeline.push('workflow_step_executed');
      if (execMeta.blockedActions.length) args.decisionTimeline.push('workflow_step_blocked');
      if (exec.handoffExecuted) {
        args.decisionTimeline.push('workflow_handoff_executed');
        summary.handoffExecuted = true;
      }
      if (exec.insertedMessageIds.length) summary.lastMessageId = exec.insertedMessageIds[exec.insertedMessageIds.length - 1];
      if (exec.stopAi) {
        args.decisionTimeline.push('workflow_stopped_ai');
        summary.workflowStoppedAi = !summary.handoffExecuted && exec.insertedMessageIds.length > 0;
      }
    }
    // Internal tool: if handoff_to_operator is enabled, evaluate it for
    // no-answer/handoff strategies. This is a no-op when no internal tools
    // are configured.
    const enabledNames = new Set((args.runtimeCfg?.internalTools || []).map((t) => t.name));
    if (enabledNames.has('handoff_to_operator') && !summary.workflowStoppedAi) {
      const tool = evaluateInternalTools(ctx, [{ name: 'handoff_to_operator', source: 'runtime_policy' }]);
      if (tool.usedTools.length || tool.plannedTools.length || tool.skippedTools.length) {
        args.decisionTimeline.push('tools_evaluated');
      }
      if (tool.usedTools.includes('handoff_to_operator')) {
        // Executed by central executor. (Engine no_answer path also calls
        // its own markNeedsHuman; safe due to dedup flags.)
        const exec = await executeRuntimeActions({
          config: args.config, workspaceId: args.workspaceId, conversationId: args.conversationId,
          responseLanguage: args.locale, settings: args.settings, runId: null,
        }, tool.actions.filter((a) => a.executed));
        if (exec.handoffExecuted) args.decisionTimeline.push('tool_handoff_executed');
        if (exec.handoffExecuted) summary.handoffExecuted = true;
        if (exec.insertedMessageIds.length) summary.lastMessageId = exec.insertedMessageIds[exec.insertedMessageIds.length - 1];
      }
      const cur = args.toolMetaRef.get();
      args.toolMetaRef.set({
        allowedTools: tool.allowedTools,
        usedTools: Array.from(new Set([...cur.usedTools, ...tool.usedTools])),
        plannedTools: Array.from(new Set([...cur.plannedTools, ...tool.plannedTools])),
        skippedTools: Array.from(new Set([...cur.skippedTools, ...tool.skippedTools])),
      });
    }
  } catch (err) {
    console.warn('[ai-agent.runtime.no_answer_hooks] failed:', err?.message || err);
  }
  return summary;
}

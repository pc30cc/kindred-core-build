/**
 * Two-way translation of the open conversation: the one place with its state,
 * for the Inbox and the phone's thread (docs/visitor-widget/P2B.md §9). The
 * components of src/components/inbox/translation only draw it.
 */
import { useCallback, useEffect } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/hooks/use-toast';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import type { PlanAccess } from '@/lib/planAccess';
import { threadTranslationKey, translationApi } from '@/lib/translation-api';
import { canUseInbox } from '../../shared/chatRoles';
import { isWidgetChannel } from '../../shared/messageReactions';
import { AI_MESSAGE_TRANSLATION_KEY, mayTranslateThread, type ThreadTranslationSettings } from '../../shared/messageTranslation';
import { useInboundTranslations, type TranslatableMessage } from './useInboundTranslations';
import { useOutgoingTranslation } from './useOutgoingTranslation';

/** Answers that mean there is no translation here, not that it could not be read. */
const NOT_HERE = [
  'feature_not_available', 'operator_permission_required', 'translation_channel_unsupported',
  'translation_migration_required', 'conversation_locked', 'conversation_not_found',
  // Of the guard before every AI route (server/services/ai-agent/platformGuards.ts):
  // the AI is switched off, hidden, or not in the plan.
  'ai_agent_platform_disabled', 'ai_assistant_plan_required',
];

/**
 * What a reply has to do before it goes: `off` nothing (it goes as today),
 * `on` be seen in the visitor's language first, `wait` until it is known
 * which, `unknown` it could not be read: only "Send original" sends.
 */
export type ReplyGate = 'off' | 'wait' | 'unknown' | 'on';

interface Input {
  workspaceId: string | undefined;
  /** The open conversation, also while its row is not in yet; null: none that can be answered. */
  conversationId: string | null;
  conversation: { metadata?: unknown } | null | undefined;
  /** Undefined until the thread was read. */
  messages: readonly TranslatableMessage[] | undefined;
  /** What the thread's read said (useConversationMessages): translation is on here; null: it could not say. */
  translated: boolean | null | undefined;
  /** The box's draft (useComposerDraft). */
  draftKey: string | null;
  draftText: string;
  plan: Pick<PlanAccess, 'status' | 'feature' | 'module'>;
}

export type ThreadTranslation = ReturnType<typeof useThreadTranslation>;

export function useThreadTranslation({ workspaceId, conversationId, conversation, messages, translated, draftKey, draftText, plan }: Input) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { data: role, isError: roleFailed } = useWorkspaceRole(workspaceId);

  // The plan and the role decide, once they are in. Until then, or when they
  // could not be read, the thread itself says whether it is translated, and
  // then the server is asked: a reply there never goes unseen because
  // something else was slow or down. No other conversation waits or asks.
  const threadSays = messages === undefined
    ? plan.status === 'unavailable' || !!roleFailed
    : (translated !== false && translated !== undefined) || messages.some((message) => message.translation);
  const planSays = plan.status !== 'ready' ? null : plan.feature(AI_MESSAGE_TRANSLATION_KEY) && plan.module('ai_assistant');
  const roleSays = role === undefined ? null : canUseInbox(role);
  // (A row not in yet has no channel: the server knows it.)
  const channel = (conversation?.metadata as { channel?: unknown } | null | undefined)?.channel;
  const possible = !!conversationId && planSays !== false && roleSays !== false && isWidgetChannel(channel);
  const known = planSays === true && roleSays === true;
  const may = possible && mayTranslateThread({
    planValue: planSays ?? threadSays, usesInbox: roleSays ?? threadSays, widgetChannel: true,
  });
  // Neither has answered yet: a reply waits for one of them.
  const unread = possible && !known && messages === undefined;

  const query = useQuery({
    queryKey: threadTranslationKey(workspaceId, conversationId),
    queryFn: async ({ signal }): Promise<ThreadTranslationSettings | null> => {
      try {
        return await translationApi.settings({ workspaceId: workspaceId!, conversationId: conversationId! }, signal);
      } catch (error) {
        // An older server has no such address.
        if (error instanceof AiAgentApiError && (error.status === 404 || NOT_HERE.includes(error.code ?? ''))) return null;
        throw error;
      }
    },
    enabled: may && !!workspaceId,
  });
  const { data, isError, dataUpdatedAt, refetch } = query;
  const settings = may ? data ?? null : null;
  const available = !!settings?.ready;
  const on = available && !!settings?.enabled;

  const gate: ReplyGate = !may ? (unread ? 'wait' : 'off')
    : data === undefined ? (isError ? 'unknown' : 'wait')
      : on ? 'on' : 'off';

  const reloadSettings = useCallback(() => {
    void qc.invalidateQueries({ queryKey: threadTranslationKey(workspaceId, conversationId) });
  }, [qc, workspaceId, conversationId]);

  const ensureSettings = useCallback(async () => {
    const held = qc.getQueryData<ThreadTranslationSettings | null>(threadTranslationKey(workspaceId, conversationId));
    return held === undefined ? (await refetch()).data : held;
  }, [qc, workspaceId, conversationId, refetch]);

  const inbound = useInboundTranslations({ workspaceId, conversationId, on, settings, messages, reloadSettings });
  const outgoing = useOutgoingTranslation({
    workspaceId, conversationId, draftKey, draftText, settings, settingsAt: dataUpdatedAt, reloadSettings, ensureSettings,
  });

  // Turned off (here, or by a colleague) with a translated reply in hand: the
  // reply is still in the box, and what it goes as from now on is said.
  const { state: outgoingState, discard } = outgoing;
  const turnedOff = may && data !== undefined && !on;
  useEffect(() => {
    if (!turnedOff || outgoingState === 'none') return;
    discard();
    toast({ title: t('messageTranslation.errors.translation_off') });
    // `discard` is a new function on every render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [turnedOff, outgoingState, t]);

  const save = async (change: Parameters<typeof translationApi.saveSettings>[1]) => {
    if (!workspaceId || !conversationId) return;
    const key = threadTranslationKey(workspaceId, conversationId);
    const saved = await translationApi.saveSettings({ workspaceId, conversationId }, change);
    // A read that set out before the change would bring the old answer back.
    await qc.cancelQueries({ queryKey: key });
    qc.setQueryData(key, saved);
  };

  return {
    available,
    gate,
    settings,
    settingsState: (data !== undefined ? 'ready' : isError ? 'error' : 'loading') as 'loading' | 'ready' | 'error',
    reloadSettings,
    /** `accepted`: the operator has read what it costs (the server refuses to turn it on without). */
    setEnabled: (enabled: boolean, accepted?: true) => save({ enabled, ...(accepted ? { accept_consumption: true as const } : {}) }),
    setVisitorLanguage: (id: string | null) => save({ visitor_language: id }),
    /** The member's own, in every conversation. */
    setReadingLanguage: async (id: string | null) => {
      if (!workspaceId) return;
      const saved = await translationApi.saveReadingLanguage(workspaceId, id);
      await qc.cancelQueries({ queryKey: ['thread-translation'] });
      qc.setQueriesData<ThreadTranslationSettings | null>({ queryKey: ['thread-translation'] }, (held) => (held ? { ...held, ...saved } : held));
      void qc.invalidateQueries({ queryKey: ['messages', conversationId] });
    },
    inboundOf: inbound.inboundOf,
    stopped: inbound.stopped,
    resume: inbound.resume,
    outgoing,
  };
}

/**
 * The translation of a website conversation (server/routes/ai-agent/translation.ts;
 * docs/visitor-widget/P2B.md §4 to §6). Errors are AiAgentApiError: `code`
 * is one of TRANSLATION_REFUSALS (shared/messageTranslation.ts), or what the
 * connection said.
 */
import type {
  InboundTranslationResult, ThreadTranslationSettings, TranslationFailure, TranslationView,
} from '../../shared/messageTranslation';
import { jsonFetch } from './ai-agent/client';

/** The query of a conversation's translation settings, as this member has them. */
export const threadTranslationKey = (workspaceId: string | undefined, conversationId: string | null | undefined) =>
  ['thread-translation', workspaceId, conversationId] as const;

const BASE = '/api/ai-agent/translation';

interface Thread {
  workspaceId: string;
  conversationId: string;
}

const send = <T>(method: string, path: string, body: unknown, signal?: AbortSignal) =>
  jsonFetch<T>(`${BASE}${path}`, { method, body: JSON.stringify(body), signal });

export const translationApi = {
  settings: ({ workspaceId, conversationId }: Thread, signal?: AbortSignal) =>
    jsonFetch<ThreadTranslationSettings>(
      `${BASE}/settings?workspace_id=${encodeURIComponent(workspaceId)}&conversation_id=${encodeURIComponent(conversationId)}`,
      { signal },
    ),

  /** `accept_consumption` goes with turning it on: the operator has read what it costs. */
  saveSettings: (
    { workspaceId, conversationId }: Thread,
    change: { enabled?: boolean; visitor_language?: string | null; accept_consumption?: true },
  ) => send<ThreadTranslationSettings>('PUT', '/settings', {
    workspace_id: workspaceId, conversation_id: conversationId, ...change,
  }),

  saveReadingLanguage: (workspaceId: string, language: string | null) =>
    send<Pick<ThreadTranslationSettings, 'reading_language' | 'reading_language_chosen'>>('PUT', '/reading-language', {
      workspace_id: workspaceId, language,
    }),

  messages: ({ workspaceId, conversationId }: Thread, ids: string[], retry: boolean, signal?: AbortSignal) =>
    send<{ results: InboundTranslationResult[]; limited: boolean; stopped: TranslationFailure | null }>('POST', '/messages', {
      workspace_id: workspaceId, conversation_id: conversationId, message_ids: ids, ...(retry ? { retry } : {}),
    }, signal),

  preview: ({ workspaceId, conversationId }: Thread, draftId: string, text: string, retry: boolean) =>
    send<{ translation: TranslationView }>('POST', '/preview', {
      workspace_id: workspaceId, conversation_id: conversationId, draft_id: draftId, text, ...(retry ? { retry } : {}),
    }),

  correct: (workspaceId: string, id: string, text: string) =>
    send<{ translation: TranslationView; missing: string[] }>('PATCH', `/${encodeURIComponent(id)}`, { workspace_id: workspaceId, text }),
};

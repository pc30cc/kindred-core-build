/**
 * The workspace's own texts in several languages (server/routes/
 * contentTranslations.ts; docs/visitor-widget/P2D.md §8). Errors are
 * AiAgentApiError: `code` is one of CONTENT_TRANSLATION_REFUSALS
 * (shared/contentTranslation.ts), or what the connection said; a 409 carries
 * the text as it is now in `body.text`.
 */
import type {
  ContentTextKey, ContentTextView, ContentTranslationEstimate, ContentTranslationFailure, ContentTranslationResult,
  ContentTranslationStatus, ContentTranslationsOverview,
} from '../../shared/contentTranslation';
import { jsonFetch } from './ai-agent/client';

/** Everything of a workspace's translations: invalidate it after a change. */
export const contentTranslationsKey = (workspaceId: string | undefined) => ['content-translations', workspaceId] as const;

export interface ContentTextsQuery {
  kind: string;
  language: string;
  /** One item, with its article text. */
  item?: string;
  status?: ContentTranslationStatus;
  /** Part of the original, or of the translation. */
  q?: string;
  after?: string;
}

/** A row as the editor saw it. */
export type RowVersion = { id: string; revision: number };

const base = (workspaceId: string) => `/api/content-translations/${encodeURIComponent(workspaceId)}`;
const send = <T>(method: string, url: string, body: unknown, signal?: AbortSignal) =>
  jsonFetch<T>(url, { method, body: JSON.stringify(body), signal });

export const contentTranslationsApi = {
  overview: (workspaceId: string, signal?: AbortSignal) => jsonFetch<ContentTranslationsOverview>(base(workspaceId), { signal }),

  texts: (workspaceId: string, query: ContentTextsQuery, signal?: AbortSignal) =>
    jsonFetch<{ texts: ContentTextView[]; next: string | null }>(
      `${base(workspaceId)}/texts?${new URLSearchParams(Object.entries(query).filter(([, v]) => v) as string[][])}`, { signal }),

  /** A person's text: a reviewed draft, or with `publish` what visitors read at once. `source_hash`, `id` and `revision` are the ones they saw. */
  save: (workspaceId: string, text: ContentTextKey & { language: string; text: string; source_hash: string; id: string | null; revision: number; publish?: boolean }) =>
    send<{ text: ContentTextView }>('PUT', `${base(workspaceId)}/texts`, text),

  /** Drops a draft; what is published stays. */
  discard: (workspaceId: string, row: RowVersion) => send<{ text: ContentTextView | null }>('DELETE', `${base(workspaceId)}/texts`, row),

  review: (workspaceId: string, rows: RowVersion[]) => send<{ reviewed: number }>('POST', `${base(workspaceId)}/review`, { rows }),
  publish: (workspaceId: string, rows: RowVersion[]) => send<{ published: number }>('POST', `${base(workspaceId)}/publish`, { rows }),
  unpublish: (workspaceId: string, rows: RowVersion[]) => send<{ unpublished: number }>('POST', `${base(workspaceId)}/unpublish`, { rows }),

  /** Free, and asks no model. Without `texts`: everything missing or outdated of `kinds` (all, when absent). */
  estimate: (workspaceId: string, ask: { languages: string[]; kinds?: string[]; texts?: ContentTextKey[]; again?: boolean }, signal?: AbortSignal) =>
    send<{ languages: Record<string, ContentTranslationEstimate> }>('POST', `${base(workspaceId)}/ai/estimate`, ask, signal),

  /**
   * One turn of a press: at most CONTENT_TRANSLATION_LIMITS.aiTexts texts of
   * one language. `request_id` is the press; the same one never pays twice.
   */
  translate: (
    workspaceId: string,
    press: { request_id: string; language: string; texts: ContentTextKey[]; again?: boolean; accept_consumption: true },
    signal?: AbortSignal,
  ) => send<{ results: ContentTranslationResult[]; stopped: ContentTranslationFailure | null }>('POST', `${base(workspaceId)}/ai/translate`, press, signal),
};

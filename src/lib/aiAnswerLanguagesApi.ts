/**
 * The languages the workspace's AI answers visitors in
 * (server/routes/ai-agent/answerLanguages.ts; plan key
 * `ai_multilingual_answers`, shared/aiAnswerLanguages.ts). A refusal comes
 * back as AiAnswerLanguagesError with the server's code.
 *
 * Kept out of the aiAgentApi aggregate on purpose (its method count is pinned).
 */
import { API_BASE } from '@/lib/apiBase';
import type { AnswerLanguagesView } from '../../shared/aiAnswerLanguages';

export class AiAnswerLanguagesError extends Error {
  constructor(readonly code: string, readonly status: number) {
    super(code);
    this.name = 'AiAnswerLanguagesError';
  }
}

async function call(path: string, options?: RequestInit): Promise<AnswerLanguagesView> {
  const res = await fetch(`${API_BASE}/api/ai-agent/answer-languages${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = (await res.json().catch(() => ({}))) as { error?: unknown };
  if (!res.ok) throw new AiAnswerLanguagesError(typeof body.error === 'string' ? body.error : `http_${res.status}`, res.status);
  return body as unknown as AnswerLanguagesView;
}

export interface AnswerLanguagesSave {
  enabled: boolean;
  /** null: every published language; left out: the saved list stays. */
  languages?: string[] | null;
}

export const aiAnswerLanguagesApi = {
  get: (workspaceId: string) => call(`?workspaceId=${encodeURIComponent(workspaceId)}`),
  save: (workspaceId: string, change: AnswerLanguagesSave) =>
    call('', { method: 'PUT', body: JSON.stringify({ workspaceId, ...change }) }),
};

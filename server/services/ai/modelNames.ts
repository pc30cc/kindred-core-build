/**
 * WHO IS TOLD WHICH AI MODEL ANSWERS (owner decision 5,
 * docs/design/2026-12-16-ai-models.md; shared/aiModelChoice.ts).
 *
 * A workspace whose plan has no `ai_model_choice` sees no provider and no
 * model name, on a page or in an API answer. A raw AI error is such a name
 * too (a provider's sentence quotes its model), so it becomes a code. The
 * Super Admin always sees both.
 */
import type { ServerConfig } from '../../config.js';
import { workspacePlanAllowsChoice } from './workspaceModelChoice.js';

export async function maySeeModelNames(
  config: ServerConfig,
  auth: { isAdmin: boolean },
  workspaceId: string,
): Promise<boolean> {
  return auth.isAdmin || workspacePlanAllowsChoice(config, workspaceId);
}

const CODE = /^[a-z0-9_]+$/;
/** The test tools' own reasons (testHarness.ts evaluateExpectations): they carry the test's words, never an AI error. */
const TEST_REASON = /^(?:missing_text|forbidden_text|low_confidence|missing_expected_source_type|unsupported_expected_source_type):/;

/** One failure reason or safety note of a test or a suggested reply, without the raw AI error it may carry. */
export function reasonWithoutModelNames(reason: string): string {
  if (CODE.test(reason) || TEST_REASON.test(reason)) return reason;
  if (reason.startsWith('llm_error:')) return 'llm_call_failed';
  if (reason.startsWith('retrieval_error:')) return 'retrieval_failed';
  return 'errored';
}

/** A run's error text: a code stays, a sentence becomes `ai_call_failed`. */
export function errorWithoutModelNames(error: string): string {
  return CODE.test(error) ? error : 'ai_call_failed';
}

/** A run (of the assistant, a test, a suggested reply) as such a workspace reads it. `metadata` is a test run's own copy. */
export function withoutModelNames<T extends object>(run: T): T {
  const out: Record<string, unknown> = { ...(run as Record<string, unknown>) };
  for (const key of ['provider', 'model']) if (key in out) out[key] = null;
  for (const key of ['error', 'error_message']) {
    if (typeof out[key] === 'string') out[key] = errorWithoutModelNames(out[key] as string);
  }
  for (const key of ['failure_reasons', 'safety_notes']) {
    if (Array.isArray(out[key])) out[key] = (out[key] as unknown[]).map((r) => reasonWithoutModelNames(String(r)));
  }
  if (out.metadata && typeof out.metadata === 'object' && !Array.isArray(out.metadata)) {
    out.metadata = withoutModelNames(out.metadata);
  }
  return out as T;
}

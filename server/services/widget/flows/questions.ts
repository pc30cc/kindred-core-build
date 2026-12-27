/**
 * A question of the AI's Q&A that starts a guided flow (`ai_agent_qna.flow_id`,
 * migration 450c): a suggested question pressed in the widget then starts it,
 * as a quick topic does. The id is a mark: while the flow cannot be started
 * the question is an ordinary one, and is sent.
 */
import type { ServerConfig } from '../../../config.js';
import { isMissingColumnError } from '../../../lib/missingColumn.js';
import { getServiceClient } from '../../../supabase.js';
import { VISITOR_FLOWS_KEY } from '../../../../shared/visitorWidgetPlanKeys.js';
import { resolveWidgetCapability } from '../entitlements.js';
import { readLiveFlowIds } from './store.js';

const NONE: ReadonlyMap<string, string> = new Map();

/** The flow each of these questions starts now. None without the plan, before 450c, or while it cannot be read: a visitor always gets the questions. */
export async function questionFlows(config: ServerConfig, workspaceId: string, questionIds: readonly string[]): Promise<ReadonlyMap<string, string>> {
  try {
    if (!questionIds.length || !(await resolveWidgetCapability(config, workspaceId, VISITOR_FLOWS_KEY))) return NONE;
    const sb = getServiceClient(config);
    const [marked, live] = await Promise.all([
      sb.from('ai_agent_qna').select('id, flow_id').eq('workspace_id', workspaceId).in('id', [...questionIds]).not('flow_id', 'is', null),
      readLiveFlowIds(sb, workspaceId),
    ]);
    if (marked.error && !isMissingColumnError(marked.error)) throw new Error(marked.error.message);
    return new Map(((marked.data ?? []) as Array<{ id: string; flow_id: string }>).flatMap((q) => (live.includes(q.flow_id) ? [[q.id, q.flow_id] as const] : [])));
  } catch (err) {
    console.warn('[widget/qna-suggestions] flows not read:', err instanceof Error ? err.message : err);
    return NONE;
  }
}

/**
 * Why a save may not give a question this flow: as a topic's, one that is new
 * or another is the plan's; what the question has already may be sent back.
 * Null when it may.
 */
export async function questionFlowRefused(
  config: ServerConfig, workspaceId: string, flowId: string | null, questionId?: string,
): Promise<{ status: number; body: Record<string, unknown> } | null> {
  if (!flowId) return null;
  let unreadable = false;
  if (await resolveWidgetCapability(config, workspaceId, VISITOR_FLOWS_KEY, () => { unreadable = true; })) return null;
  if (questionId) {
    const { data } = await getServiceClient(config).from('ai_agent_qna').select('flow_id').eq('workspace_id', workspaceId).eq('id', questionId).maybeSingle();
    if ((data as { flow_id?: string | null } | null)?.flow_id === flowId) return null;
  }
  return unreadable
    ? { status: 503, body: { error: 'entitlements_unavailable', retryable: true } }
    : { status: 403, body: { error: 'plan_upgrade_required', denied: [VISITOR_FLOWS_KEY] } };
}

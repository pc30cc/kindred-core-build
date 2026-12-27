/**
 * Atomic shallow patch of `conversations.metadata`.
 *
 * Single shared entry point for every subsystem that writes a few top-level
 * metadata keys (routing outcome, department, channel screens). The merge
 * happens server-side inside `patch_conversation_metadata` (migration 057),
 * so a writer can no longer revert concurrent keys owned by somebody else —
 * notably the AI Agent's `ai_state`, `ai_handoff_*`, `human_takeover_at` and
 * `ai_memory`.
 *
 * Returns false when nothing was updated. Never throws.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';

/**
 * The same merge, only while the row still reads as `expected` (`status`,
 * `assigned_to`, else a metadata key; compared as text): false when it does
 * not, or could not be written. Before migration 377, which brought the
 * comparison, it is the plain patch.
 */
export async function patchConversationMetadataIf(
  config: ServerConfig,
  target: { conversationId: string; workspaceId: string },
  patch: Record<string, unknown>,
  expected: Record<string, string | null>,
): Promise<boolean> {
  try {
    const { data, error } = await getServiceClient(config).rpc('patch_conversation_metadata', {
      p_conversation_id: target.conversationId,
      p_workspace_id: target.workspaceId,
      p_patch: patch,
      p_expected: expected,
    });
    if (!error) return !!data;
    const code = (error as { code?: string }).code;
    if (code !== '42883' && code !== 'PGRST202') return false;
  } catch {
    return false;
  }
  return patchConversationMetadata(config, target.conversationId, patch, target.workspaceId);
}

export async function patchConversationMetadata(
  config: ServerConfig,
  conversationId: string,
  patch: Record<string, unknown>,
  workspaceId?: string | null,
): Promise<boolean> {
  if (!conversationId) return false;
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb.rpc('patch_conversation_metadata', {
      p_conversation_id: conversationId,
      p_workspace_id: workspaceId || null,
      p_patch: patch,
    });
    if (!error) return !!data;

    // Fallback for deployments without migration 057. Re-reads immediately
    // before the write so the window stays as small as possible.
    const { data: row } = await sb
      .from('conversations')
      .select('metadata')
      .eq('id', conversationId)
      .maybeSingle();
    if (!row) return false;
    const meta = ((row as { metadata?: Record<string, unknown> }).metadata || {});
    const q = sb.from('conversations').update({ metadata: { ...meta, ...patch } }).eq('id', conversationId);
    const { error: updErr } = await (workspaceId ? q.eq('workspace_id', workspaceId) : q);
    return !updErr;
  } catch {
    return false;
  }
}

/**
 * What a block of an account leaves to do in the workspaces its person
 * belongs to, once admin_set_user_block_status has ended their sessions: the
 * same as a suspension there (PATCH /api/workspace-members/:id/suspension).
 * Their open and pending chats go back to routing and are announced, their
 * call center status reads offline, and the widget's online/offline is worked
 * out again. An unblock gives nothing back by itself.
 *
 * Never throws: the account is blocked already, and assigneeMayKeep lets go
 * of a chat that stayed on its next message.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';
import { releaseMemberChats } from '../chatRouting.js';

export async function afterAccountBlocked(config: ServerConfig, userId: string): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const [{ data, error }, desk] = await Promise.all([
      sb.from('workspace_members').select('workspace_id').eq('user_id', userId),
      sb.from('call_center_agent_presence').update({ status: 'offline' }).eq('user_id', userId),
    ]);
    if (desk.error) console.warn('[blocked-accounts] call center status not set offline:', desk.error.message);
    if (error) throw new Error(error.message);
    const workspaces = ((data ?? []) as Array<{ workspace_id: string }>).map((m) => String(m.workspace_id));
    for (const workspaceId of workspaces) {
      await releaseMemberChats(config, { workspaceId, userId, method: 'member_suspended' });
    }
    if (workspaces.length) publishCacheInvalidation(workspaces.map((id) => `widget:${id}`));
  } catch (err) {
    console.warn('[blocked-accounts] workspaces not updated:', err instanceof Error ? err.message : err);
  }
}

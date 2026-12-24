/**
 * The audit log's line for what a member did with a plugin: who installed it,
 * switched it on or off, or removed it. Best effort: the action it records
 * has already happened and is never undone for it. No credential, no address.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { insertAuditLogRows } from '../auditLog.js';

export type PluginAuditAction = 'plugin.installed' | 'plugin.enabled' | 'plugin.disabled' | 'plugin.removed';

export async function auditPluginAction(
  config: ServerConfig,
  input: {
    workspaceId: string;
    userId: string;
    action: PluginAuditAction;
    pluginId: string;
    installationId: string;
    /** The one store it was about, for a plugin that holds several. */
    connectionId?: string | null;
  },
): Promise<void> {
  try {
    const { error } = await insertAuditLogRows(config, getServiceClient(config), {
      workspace_id: input.workspaceId,
      user_id: input.userId,
      entity_type: 'plugin_installation',
      entity_id: input.installationId,
      action: input.action,
      new_value: { plugin_id: input.pluginId, ...(input.connectionId ? { connection_id: input.connectionId } : {}) },
    });
    if (error) throw new Error(error.message);
  } catch (err) {
    console.warn('[plugins] audit write failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * Connection lifecycle: disconnect and revoke. See
 * docs/commerce/SECURITY.md and spec §54 (disconnect semantics) — revoking
 * an installation immediately loses Commerce Gateway access; historical
 * conversations/audit data are never deleted.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { setInstallationStatus } from '../plugins/state.js';
import { revokeInstallationSecrets } from './credentials.js';
import { writeCommerceAudit } from './audit.js';
import { getConnectionForWorkspace } from './gateway.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';

export async function disconnectConnection(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  // null when the STORE initiated it (plugin uninstall / disconnect button)
  // rather than a workspace member from the dashboard — the audit row
  // already allows a null actor.
  userId: string | null,
): Promise<void> {
  const connection = await getConnectionForWorkspace(config, workspaceId, connectionId);
  if (!connection) return; // idempotent — nothing to disconnect

  const sb = getServiceClient(config);
  const { error } = await sb
    .from('commerce_connections')
    .update({ revoked_at: new Date().toISOString(), health: 'disconnected', catalog_ready: false })
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId);
  // Nothing else ends before the connection has: a disconnect that did not
  // land is told as one and can be asked for again.
  if (error) throw new Error(`disconnect failed: ${error.message}`);
  // The widget's track-order row (configSnapshot.ts getStoreOrders) goes
  // with the store, on the next page view rather than within its TTL.
  publishCacheInvalidation([`widget:${workspaceId}`]);

  await revokeInstallationSecrets(config, connection.installation_id);
  await setInstallationStatus(config, connection.installation_id, 'uninstalled');

  // Cancel any in-flight sync work for this connection so a disconnected
  // store cannot keep writing to the catalog index. The store is
  // disconnected either way: a job left behind ends at its next step (sync.ts).
  const { error: jobsError } = await sb.from('commerce_sync_jobs').delete().eq('connection_id', connectionId).in('status', ['queued', 'running']);
  if (jobsError) console.error('[commerce] sync jobs of a disconnected store were not cancelled:', jobsError.message);

  await writeCommerceAudit(config, {
    workspaceId,
    userId,
    action: 'commerce.connection.disconnected',
    entityType: 'commerce_connection',
    entityId: connectionId,
  });
}

const PERMISSION_SAVE_ATTEMPTS = 5;

/**
 * Changes the permissions named in `changes` and leaves the others as they
 * are stored: two switches saved at once both hold.
 */
export async function updateConnectionPermissions(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  userId: string,
  changes: Record<string, boolean>,
): Promise<void> {
  const sb = getServiceClient(config);
  let permissions: Record<string, unknown> | null = null;
  for (let attempt = 0; attempt < PERMISSION_SAVE_ATTEMPTS && !permissions; attempt += 1) {
    const connection = await getConnectionForWorkspace(config, workspaceId, connectionId);
    if (!connection) throw new Error('connection not found');
    const merged = { ...connection.permissions, ...changes };
    const { data, error } = await sb
      .from('commerce_connections')
      .update({ permissions: merged, updated_at: new Date().toISOString() })
      .eq('id', connectionId)
      .eq('workspace_id', workspaceId)
      // Only over the set that was read (compared as jsonb; a filter's value
      // is text): when another save came between, read and merge again.
      .eq('permissions', JSON.stringify(connection.permissions))
      .select('id');
    if (error) throw new Error(`permission update failed: ${error.message}`);
    if (data?.length) permissions = merged;
  }
  if (!permissions) throw new Error('permission update failed: the set kept changing');
  // The order permissions decide the widget's track-order row.
  publishCacheInvalidation([`widget:${workspaceId}`]);

  await writeCommerceAudit(config, {
    workspaceId,
    userId,
    action: 'commerce.connection.permissions_updated',
    entityType: 'commerce_connection',
    entityId: connectionId,
    newValue: { permissions },
  });
}

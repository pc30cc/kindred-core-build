/**
 * What the workspace does with a connected store: switch it on and off,
 * change what the assistant may use, disconnect it. See
 * docs/commerce/SECURITY.md and spec §54 (disconnect semantics): a revoked
 * installation loses Commerce Gateway access at once; conversations and audit
 * data are never deleted.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { setInstallationStatus } from '../plugins/state.js';
import { revokeInstallationSecrets } from './credentials.js';
import { writeCommerceAudit } from './audit.js';
import { deleteCatalogueCopy, deleteSyncJobs, endCustomerLinks, resetSyncCursor, type StoreRef } from './connectionData.js';
import { getConnectionForWorkspace } from './gateway.js';
import { enqueueSyncJob } from './sync.js';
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

  const { error } = await getServiceClient(config)
    .from('commerce_connections')
    .update({ revoked_at: new Date().toISOString(), health: 'disconnected', catalog_ready: false })
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId);
  // The credential stays until the row says disconnected: without it a live
  // row would only read as a store that refuses our key.
  if (error) throw new Error(`disconnect failed: ${error.message}`);
  // The widget's track-order row (configSnapshot.ts getStoreOrders) goes
  // with the store, on the next page view rather than within its TTL.
  publishCacheInvalidation([`widget:${workspaceId}`]);

  await revokeInstallationSecrets(config, connection.installation_id);
  await setInstallationStatus(config, connection.installation_id, 'uninstalled');

  // Nothing reads what is left once the row is revoked, and connecting any
  // store again replaces it, so a failure here does not undo the disconnect.
  const store: StoreRef = { workspaceId, connectionId };
  for (const clean of [deleteSyncJobs, endCustomerLinks, deleteCatalogueCopy]) {
    await clean(config, store).catch((err: unknown) => {
      console.warn('[commerce] clean-up after a disconnect failed:', connectionId, err instanceof Error ? err.message : err);
    });
  }

  await writeCommerceAudit(config, {
    workspaceId,
    userId,
    action: 'commerce.connection.disconnected',
    entityType: 'commerce_connection',
    entityId: connectionId,
  });
}

/**
 * What goes with a store's switch (services/plugins/lifecycle.ts sets the
 * status itself, first). Off: a sync stops where it is, and nobody stays
 * signed in to the store, for another person may have the browser by the time
 * it is on again. On: the store's changes were dropped meanwhile, so an
 * indexed catalogue is read again from its first page. Safe to repeat.
 */
export async function followStoreSwitch(
  config: ServerConfig,
  store: StoreRef & { usesCatalogIndex: boolean },
  enabled: boolean,
): Promise<void> {
  await deleteSyncJobs(config, store);
  if (!enabled) {
    await endCustomerLinks(config, store);
  } else if (store.usesCatalogIndex) {
    await resetSyncCursor(config, store);
    await enqueueSyncJob(config, store.workspaceId, store.connectionId, 'manual_resync');
  }
}

export async function updateConnectionPermissions(
  config: ServerConfig,
  workspaceId: string,
  connectionId: string,
  userId: string,
  permissions: Record<string, boolean>,
): Promise<void> {
  const connection = await getConnectionForWorkspace(config, workspaceId, connectionId);
  if (!connection) throw new Error('connection not found');

  const sb = getServiceClient(config);
  const { error } = await sb
    .from('commerce_connections')
    // A switch the panel no longer shows keeps what was stored for it.
    .update({ permissions: { ...connection.permissions, ...permissions }, updated_at: new Date().toISOString() })
    .eq('id', connectionId)
    .eq('workspace_id', workspaceId);
  if (error) throw new Error(`permission update failed: ${error.message}`);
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

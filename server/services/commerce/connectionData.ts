/**
 * What is kept about a store beside its connection row, and how it goes.
 *
 *   sync jobs       taken away whenever the store must not be read any more; a
 *                   run in progress notices before its next write (SyncLease).
 *   catalogue copy  the products (their variants follow by foreign key), the
 *                   marks that keep a late event from bringing a removed
 *                   product back, and how far the sync got.
 *   customer links  who a visitor is at the store. Ended, not deleted: every
 *                   reader asks for the expiry, and the row left behind still
 *                   keeps the next customer of the same browser apart from
 *                   this one.
 *
 * The row itself goes only when another store takes its place: then the whole
 * installation is deleted, and everything above goes with it (ON DELETE
 * CASCADE), for a product id, a customer number or a sync's position means
 * something else in another shop.
 *
 * `connectionId` is always one the caller read in this workspace.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export interface StoreRef {
  workspaceId: string;
  connectionId: string;
}

function check(what: string, { error }: { error: { message: string } | null }): void {
  if (error) throw new Error(`${what} failed: ${error.message}`);
}

export async function deleteSyncJobs(config: ServerConfig, { workspaceId, connectionId }: StoreRef): Promise<void> {
  check('sync job removal', await getServiceClient(config)
    .from('commerce_sync_jobs')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('connection_id', connectionId)
    .in('status', ['queued', 'running']));
}

/** The next sync reads the whole catalogue again, from its first page. */
export async function resetSyncCursor(config: ServerConfig, { connectionId }: StoreRef): Promise<void> {
  check('sync cursor reset', await getServiceClient(config).from('commerce_sync_cursors').delete().eq('connection_id', connectionId));
}

export async function deleteCatalogueCopy(config: ServerConfig, store: StoreRef): Promise<void> {
  const sb = getServiceClient(config);
  await resetSyncCursor(config, store);
  check('product removal', await sb.from('commerce_products').delete().eq('workspace_id', store.workspaceId).eq('connection_id', store.connectionId));
  check('removed product marks', await sb.from('commerce_deleted_entities').delete().eq('connection_id', store.connectionId));
}

/** Nobody is signed in to this store any more, and what they were told stays out of later prompts. */
export async function endCustomerLinks(config: ServerConfig, { workspaceId, connectionId }: StoreRef): Promise<void> {
  const nowIso = new Date().toISOString();
  check('customer link end', await getServiceClient(config)
    .from('commerce_customer_links')
    .update({ expires_at: nowIso, private_cutoff_at: nowIso, updated_at: nowIso })
    .eq('workspace_id', workspaceId)
    .eq('connection_id', connectionId)
    .gt('expires_at', nowIso));
}

/**
 * All of it, once a store is disconnected. Best effort: nothing reads it any
 * more, and the sync worker takes the products that stay behind (sync.ts,
 * pruneLeftProducts).
 */
export async function dropStoreData(config: ServerConfig, store: StoreRef): Promise<void> {
  for (const drop of [deleteSyncJobs, endCustomerLinks, deleteCatalogueCopy]) {
    await drop(config, store).catch((err: unknown) => {
      console.warn('[commerce] clean-up after a disconnect failed:', store.connectionId, err instanceof Error ? err.message : err);
    });
  }
}

/** The whole installation of a store that another one takes the place of, its connection included. */
export async function deleteInstallation(config: ServerConfig, { workspaceId, installationId }: { workspaceId: string; installationId: string }): Promise<void> {
  check('former store removal', await getServiceClient(config)
    .from('workspace_plugin_installations')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('id', installationId));
}

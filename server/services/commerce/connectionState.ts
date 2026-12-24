/**
 * Writes what a store's answer says about our connection to it
 * (storeAnswer.ts), as long as it is still the connection that was asked: a
 * store that was disconnected meanwhile, or connected again with another key,
 * is not judged by an answer to the old one.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { CommerceConnectionRow } from './gateway.js';
import { stateFields, type StoreCheck } from './storeAnswer.js';

type AskedConnection = Pick<CommerceConnectionRow, 'id' | 'workspace_id' | 'rotated_at'>;

/** True when it was written. With `from`, only while the connection is still in that state. */
export async function writeConnectionState(
  config: ServerConfig,
  asked: AskedConnection,
  fields: Record<string, unknown>,
  from?: string,
): Promise<boolean> {
  let write = getServiceClient(config)
    .from('commerce_connections')
    .update(fields)
    .eq('id', asked.id)
    .eq('workspace_id', asked.workspace_id)
    .is('revoked_at', null);
  write = asked.rotated_at ? write.eq('rotated_at', asked.rotated_at) : write.is('rotated_at', null);
  if (from) write = write.eq('health', from);
  const { data, error } = await write.select('id');
  if (error) console.warn('[commerce] connection state not written:', error.message);
  return !error && !!data?.length;
}

/**
 * Another state after a read, written once however many reads find it: the row
 * the turn holds says it first, and in the database only the first one still
 * meets the state it was read in. Best effort, never throws: the read has its
 * answer either way.
 */
export async function changeConnectionState(config: ServerConfig, connection: CommerceConnectionRow, state: StoreCheck): Promise<boolean> {
  const from = connection.health;
  const at = new Date().toISOString();
  const fields = stateFields(state, at);
  Object.assign(connection, fields);
  const answered = state.health === 'connected' ? { last_seen_at: at, last_success_at: at } : {};
  return writeConnectionState(config, connection, { ...fields, ...answered }, from).catch(() => false);
}

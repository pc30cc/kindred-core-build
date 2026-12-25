/**
 * The end of a chat file's upload, for every way in (the Inbox and team chat,
 * the widget, platform support, a channel's media): the bytes are in storage,
 * and the row says so. Only a row that does is sent, opened or exported, so an
 * upload whose row could not be written is not one, and its caller says that.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { deleteFile } from './storage/index.js';

export interface StoredAttachment {
  id: string;
  workspace_id: string;
  storage_path: string;
}

/**
 * Marks the row `uploaded`; `provider` is the one the file went to. `gone`:
 * the row was deleted while the file was on its way, or names another file by
 * now (a channel's file sent again keeps its row). `failed`: it could not be
 * written, twice; the row still waits for its file, so the same upload may be
 * sent again. Either way the stored file is taken out again: a client that
 * tries again begins with a new row, and nothing would name this file.
 */
export async function markAttachmentUploaded(
  config: ServerConfig, row: StoredAttachment, provider: string | null | undefined,
): Promise<'uploaded' | 'gone' | 'failed'> {
  const write = () => getServiceClient(config).from('conversation_attachments')
    .update({
      status: 'uploaded',
      finalized_at: new Date().toISOString(),
      ...(provider ? { storage_provider: provider } : {}),
    })
    .eq('id', row.id)
    .eq('storage_path', row.storage_path)
    .select('id');
  let { data, error } = await write();
  if (error) ({ data, error } = await write());
  if (!error && data?.length) return 'uploaded';
  if (error) console.error('[attachments] the upload of', row.id, 'could not be recorded:', error.message);
  await removeStoredFile(config, row);
  return error ? 'failed' : 'gone';
}

/**
 * The stored file of a row that is gone or never got it. The row was the only
 * thing that named it, and its size counts in the workspace's storage until it
 * is deleted. Never throws: a file storage will not delete is logged.
 */
export async function removeStoredFile(config: ServerConfig, row: StoredAttachment): Promise<void> {
  const result = await deleteFile(config, row.workspace_id, row.storage_path)
    .catch((err: unknown) => ({ success: false, error: err instanceof Error ? err.message : 'delete failed' }));
  if (!result.success) console.warn('[attachments] the file of attachment', row.id, 'could not be deleted:', result.error);
}

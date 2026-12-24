/**
 * Inbound channel media — CORE SIDE (persistence only, NO network).
 *
 * Core cannot reach the provider in a restricted-network deployment, so the
 * download itself is a `media_fetch` provider operation executed by the
 * Channels Worker. The worker streams the raw bytes back over the internal
 * boundary (`POST /internal/channels/media-ingest`) and this module does what
 * it always did with them: validate size/mime, enforce the SAME storage_mb
 * entitlement as the widget and operator upload routes, and persist through
 * the SAME in-process storage service.
 *
 * Hard rule (unchanged): nothing derived from the bot token — the token, or a
 * provider URL containing it — may ever reach a database row, a log line or
 * an attachment. Only the bot-agnostic `file_id` is allowed in metadata.
 *
 * Failures are NON-FATAL: a media problem must never lose the already
 * inserted text message. A file that is refused for what it is ends there; one
 * that could not be stored for the moment is sent here again by the worker, and
 * a file sent again is one row, one object and counted once.
 */

import * as crypto from 'node:crypto';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { requestProviderOperation, type ProviderOperation } from '../operations.js';
import { uploadFile, resolveStorageConfig } from '../../storage/index.js';
import { chatAttachmentKey } from '../../storage/keys.js';
import { attachmentDisplayName, attachmentKeyName } from '../../attachmentFileName.js';
import { markAttachmentUploaded, removeStoredFile, type StoredAttachment } from '../../attachmentStored.js';
import { fileNameOfPath, inboundMediaType } from '../mediaType.js';
import { requireLimit } from '../../../middleware/featureGating.js';
import { usageFnForLimit } from '../../billing/usageResolvers.js';
import { isRefusedForItsValues } from '../../../lib/refusedValues.js';
import { publishOperatorEvent } from '../../realtime/publish.js';
import { CHANNEL_FILES_SETTLED } from '../../../../shared/channels/missingFile.js';

export type TelegramInboundAttachment = {
  fileId: string;
  kind: string;
  fileName?: string | null;
  mimeType?: string | null;
  size?: number | null;
};

export type TelegramMediaOutcome = {
  fileId: string;
  kind: string;
  status: 'stored' | 'failed' | 'pending';
  attachmentId?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  /** With a file that is too large: the largest one taken, in MB. */
  limitMb?: number;
  /** Redacted — safe to persist in message metadata / logs. */
  error?: string;
};

// ─── Hard bounds — mirrors conversationAttachments.ts / widgetAttachments.ts ──
export const HARD_MAX_BYTES = 25 * 1024 * 1024; // 25MB, same as visitor/operator uploads
/** Profile photos are small; anything bigger is not a legitimate avatar. */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

const ALLOWED_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain',
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
  'video/mp4',
]);

/**
 * Identical convention to conversationAttachments.ts / widgetAttachments.ts
 * — all three now delegate the actual key construction to the central
 * chatAttachmentKey() builder (server/services/storage/keys.ts).
 */
function buildStoragePath(workspaceId: string, fileName: string, mime: string): string {
  return chatAttachmentKey({ workspaceId, fileName: attachmentKeyName(fileName, mime) });
}

/**
 * Enforces the same storage_mb entitlement as the HTTP upload routes by
 * calling the shared `requireLimit` middleware in-process with a minimal
 * fake req/res. No route-local storage math — see docs/STORAGE_LIMIT_POLICY.md.
 */
async function checkStorageQuota(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ allowed: boolean; status?: number; reason?: string }> {
  const limitMw = requireLimit('storage_mb', usageFnForLimit('storage_mb'));
  // The middleware is written for Express; this drives it with the smallest
  // request/response shape it actually touches.
  const req = { body: { workspace_id: workspaceId }, query: {}, params: {}, serverConfig: config };
  let allowed = false;
  let reason: string | undefined;
  let status = 0;
  const res = {
    status(code: number) { status = code; return res; },
    json(body: { error?: string }) { reason = body?.error || `limit_check_failed_${status}`; return res; },
  };
  await limitMw(
    req as unknown as Parameters<typeof limitMw>[0],
    res as unknown as Parameters<typeof limitMw>[1],
    () => { allowed = true; },
  );
  return allowed ? { allowed: true } : { allowed: false, status, reason: reason || 'storage_mb limit reached' };
}

export type TelegramMediaIngestInput = {
  /** Bot provider that owns the attachment (telegram | bale). */
  provider?: string;
  workspaceId: string;
  integrationId: string;
  conversationId: string;
  messageId: string;
  attachments: TelegramInboundAttachment[];
};

/**
 * Queues the download. Returns `pending` outcomes so the message metadata is
 * honest about what is still in flight instead of pretending the media failed.
 */
export async function requestTelegramMediaFetch(
  config: ServerConfig,
  input: TelegramMediaIngestInput,
): Promise<{ outcomes: TelegramMediaOutcome[]; operation: ProviderOperation | null }> {
  const outcomes: TelegramMediaOutcome[] = input.attachments.map((att) => ({
    fileId: att.fileId,
    kind: att.kind,
    status: 'pending' as const,
    // Kept for the file that does not come: the team is told which one it was.
    ...(att.fileName ? { fileName: att.fileName } : {}),
    ...(att.mimeType ? { mimeType: att.mimeType } : {}),
  }));
  if (!input.attachments.length) return { outcomes, operation: null };

  try {
    const operation = await requestProviderOperation(config, {
      provider: input.provider || 'telegram',
      operation: 'media_fetch',
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      installationId: null,
      request: {
        conversation_id: input.conversationId,
        message_id: input.messageId,
        max_bytes: HARD_MAX_BYTES,
        attachments: input.attachments.map((att) => ({
          file_id: att.fileId,
          kind: att.kind,
          file_name: att.fileName ?? null,
          mime_type: att.mimeType ?? null,
          size: att.size ?? null,
        })),
      },
    });
    return { outcomes, operation };
  } catch (err) {
    const reason = redactToken(err instanceof Error ? err.message : String(err)).slice(0, 300);
    return {
      outcomes: outcomes.map((outcome) => ({ ...outcome, status: 'failed' as const, error: reason })),
      operation: null,
    };
  }
}

/** A file a customer sent, as the worker hands it over. */
type InboundFile = {
  workspaceId: string;
  conversationId: string;
  messageId: string;
  fileId: string;
  kind: string;
  fileName?: string | null;
  mimeType?: string | null;
  filePath?: string | null;
  bytes: Buffer;
};

/** The file, or what it was sent with, is refused: it would be every time. */
class FileRefusedError extends Error {
  constructor(message: string, readonly limitMb?: number) { super(message); }
}

/** The row id of a file: one per message and provider file, so a file sent here again meets its own row. */
function inboundAttachmentId({ workspaceId, messageId, fileId }: InboundFile): string {
  const b = crypto.createHash('sha256')
    .update(JSON.stringify(['channel-file', workspaceId, messageId, fileId]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // version 8: an id of our own making (RFC 9562)
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** The files this process is storing right now, by the id of their row. */
const underWay = new Map<string, Promise<TelegramMediaOutcome>>();

/**
 * Persists ONE attachment delivered by the worker, once however often it is
 * sent: a file that is stored is answered from its row, and one that is still
 * being stored (the worker stopped waiting for it) is waited for.
 *
 * `failed` is a file that is refused, for good. Throws, with a redacted reason,
 * when it could not be stored for the moment: the same file may be sent again.
 */
export function persistInboundAttachment(config: ServerConfig, input: InboundFile): Promise<TelegramMediaOutcome> {
  const id = inboundAttachmentId(input);
  let run = underWay.get(id);
  if (!run) {
    run = storeInboundFile(config, input, id).finally(() => underWay.delete(id));
    underWay.set(id, run);
  }
  return run;
}

async function storeInboundFile(config: ServerConfig, input: InboundFile, attachmentId: string): Promise<TelegramMediaOutcome> {
  const attachments = () => getServiceClient(config).from('conversation_attachments');
  const stored = (row: { file_name: string; mime_type: string; size_bytes: number }): TelegramMediaOutcome => ({
    fileId: input.fileId,
    kind: input.kind,
    status: 'stored',
    attachmentId,
    fileName: row.file_name,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
  });
  /** The row, once it names the file of this run. */
  let ours: StoredAttachment | null = null;
  try {
    if (input.bytes.byteLength > HARD_MAX_BYTES) throw new FileRefusedError('file_too_large', HARD_MAX_BYTES / (1024 * 1024));

    const mimeType = inboundMediaType({ ...input, declared: input.mimeType });
    if (!ALLOWED_MIMES.has(mimeType)) throw new FileRefusedError(`mime_type_not_allowed:${mimeType}`);

    const { data, error: readError } = await attachments()
      .select('id, workspace_id, storage_path, file_name, mime_type, size_bytes, status')
      .eq('id', attachmentId)
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    if (readError) throw new Error('attachment_row_read_failed');
    const known = data as (StoredAttachment & { file_name: string; mime_type: string; size_bytes: number; status: string }) | null;
    if (known && (known.status === 'uploaded' || known.status === 'attached')) return stored(known);

    const storageConfig = await resolveStorageConfig(config, input.workspaceId);
    const maxMB = storageConfig?.maxFileSizeMB;
    if (maxMB && input.bytes.byteLength > maxMB * 1024 * 1024) throw new FileRefusedError('file_too_large', maxMB);

    const fileName = attachmentDisplayName(input.fileName || fileNameOfPath(input.filePath) || input.kind, mimeType);
    const storagePath = buildStoragePath(input.workspaceId, fileName, mimeType);
    const file = {
      storage_provider: storageConfig?.provider || 'local',
      storage_path: storagePath,
      file_name: fileName,
      mime_type: mimeType,
      size_bytes: input.bytes.byteLength,
      status: 'uploading',
      error_message: null,
    };

    if (known) {
      // An earlier run ended before the file was stored, or still goes on in a
      // process that is being replaced: the row is this run's from here on.
      // Whatever the earlier one left is taken out first, so that the limit
      // below does not count it, and one that still goes on takes out its own.
      const { data: taken, error } = await attachments()
        .update(file)
        .eq('id', attachmentId)
        .eq('storage_path', known.storage_path)
        .in('status', ['uploading', 'failed'])
        .select('id');
      if (error || !taken?.length) throw new Error('attachment_row_update_failed');
      ours = { id: attachmentId, workspace_id: input.workspaceId, storage_path: storagePath };
      await removeStoredFile(config, known);
    }

    // Same storage_mb entitlement gate as the HTTP upload routes. A limit that
    // could not be read (503) says nothing about the file.
    const quota = await checkStorageQuota(config, input.workspaceId);
    if (!quota.allowed) {
      const reason = quota.reason || 'storage_mb_limit_reached';
      throw quota.status === 403 ? new FileRefusedError(/storage_mb/.test(reason) ? reason : `storage_mb: ${reason}`) : new Error(reason);
    }

    if (!ours) {
      // Reserve the canonical row exactly like the widget/operator path.
      const { data: row, error } = await attachments()
        .insert({
          id: attachmentId,
          workspace_id: input.workspaceId,
          conversation_id: input.conversationId,
          message_id: input.messageId,
          uploaded_by_type: 'contact',
          uploaded_by_id: null,
          ...file,
        })
        .select('id')
        .single();
      // 23503: the message, or its conversation, is no longer there.
      if (error && (isRefusedForItsValues(error) || error.code === '23503')) throw new FileRefusedError('attachment_row_refused');
      if (error || !row) throw new Error('attachment_row_insert_failed');
      ours = { id: attachmentId, workspace_id: input.workspaceId, storage_path: storagePath };
    }

    const uploadResult = await uploadFile(config, {
      workspaceId: input.workspaceId,
      fileKey: storagePath,
      data: input.bytes,
      contentType: mimeType,
    });
    if (!uploadResult.success) throw new Error(uploadResult.error || 'upload_failed');

    const recorded = await markAttachmentUploaded(config, ours, uploadResult.provider);
    if (recorded !== 'uploaded') throw new Error('attachment_row_update_failed');
    return stored(file);
  } catch (err) {
    const reason = redactToken(err instanceof Error ? err.message : String(err)).slice(0, 200);
    if (ours) {
      await attachments().update({ status: 'failed', error_message: reason }).eq('id', ours.id).eq('storage_path', ours.storage_path);
    }
    if (err instanceof FileRefusedError) {
      console.warn('[telegram-media] attachment rejected:', reason);
      return {
        fileId: input.fileId, kind: input.kind, status: 'failed', error: reason,
        ...(err.limitMb ? { limitMb: err.limitMb } : {}),
      };
    }
    throw new Error(reason);
  }
}

/**
 * Merges the worker's outcomes into the message metadata, replacing the
 * `pending` placeholders written when the fetch was queued (the name and type
 * the messenger gave stay with a file that did not come). Throws when they
 * could not be written: the worker reports them again. The team's open lists
 * and thread are told, which show the file or why it is not there.
 */
export async function recordMediaOutcomes(
  config: ServerConfig,
  messageId: string,
  outcomes: TelegramMediaOutcome[],
  workspaceId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { data, error: readError } = await sb
    .from('conversation_messages')
    .select('id, conversation_id, metadata')
    .eq('id', messageId)
    .maybeSingle();
  if (readError) throw new Error(`media outcomes not recorded: ${readError.message}`);
  if (!data) return;

  const metadata = { ...(((data as { metadata?: unknown }).metadata ?? {}) as Record<string, unknown>) };
  const previous: TelegramMediaOutcome[] = Array.isArray(metadata.attachments)
    ? (metadata.attachments as TelegramMediaOutcome[])
    : [];
  const byFileId = new Map(previous.map((item) => [item.fileId, item]));
  for (const outcome of outcomes) {
    const { fileName, mimeType } = byFileId.get(outcome.fileId) ?? {};
    byFileId.set(outcome.fileId, { ...(fileName ? { fileName } : {}), ...(mimeType ? { mimeType } : {}), ...outcome });
  }
  metadata.attachments = Array.from(byFileId.values());

  const { error } = await sb.from('conversation_messages').update({ metadata }).eq('id', messageId);
  if (error) throw new Error(`media outcomes not recorded: ${error.message}`);

  const conversationId = (data as { conversation_id?: string | null }).conversation_id;
  if (!conversationId) return;
  void publishOperatorEvent(config, {
    kind: 'conversation_updated',
    conversation_id: conversationId,
    workspace_id: workspaceId,
    actor_id: null,
    changes: {},
    reason: CHANNEL_FILES_SETTLED,
    message_id: messageId,
  });
}

/**
 * Persists a contact avatar delivered by the worker; false when it was not
 * kept. Never throws.
 *
 * TWO OWNERSHIP RULES, both fail-closed.
 *
 * 1. The contact must belong to the workspace the worker named. The lookup
 *    and the write are BOTH scoped by `id` AND `workspace_id`: a contact id
 *    is guessable and the Channels Worker is a separate process, so a
 *    delivery quoting the wrong workspace must write nothing at all — not
 *    "the right row for the wrong tenant". Scoping only the read would still
 *    leave the UPDATE able to hit another tenant's row if the two ever
 *    disagreed, so the same filter is repeated on the write.
 *
 * 2. A DB error is not "no such contact". A failed SELECT is treated as a
 *    refusal to proceed, never as a green light to skip the check — the
 *    avatar is simply not persisted and the next inbound message retries.
 *
 * What is written is the KEY, not a URL. The public link is derived at read
 * time from whatever provider is primary then (storage/urlResolver.ts), so
 * promoting a new primary needs no rewrite of this row. `avatar_url` is
 * explicitly cleared: a stale URL from a previous provider must not outlive
 * the key that replaces it.
 */
export async function persistContactAvatar(
  config: ServerConfig,
  input: { workspaceId: string; contactId: string; fileKeyHint: string; bytes: Buffer },
): Promise<boolean> {
  try {
    if (input.bytes.byteLength > MAX_AVATAR_BYTES) return false;
    const sb = getServiceClient(config);
    const { data: contact, error: lookupError } = await sb
      .from('contacts')
      .select('id, metadata')
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    if (lookupError) {
      console.warn('[telegram-avatar] contact lookup failed, avatar not persisted:', redactToken(lookupError.message));
      return false;
    }
    if (!contact) return false;

    // Workspace-first storage audit: already workspace-scoped (compliant
    // with the core invariant) but deliberately NOT routed through
    // contactAvatarKey() — that builder's signature keys the object
    // solely by contactId, with no room for the caller-supplied
    // fileKeyHint this key uses instead. The external Channels Worker
    // (not part of this repo) chooses fileKeyHint per delivery; changing
    // the key shape without visibility into that contract risks silently
    // breaking avatar de-duplication/versioning on the Worker side, which
    // is out of scope for a storage-ownership audit. Left as-is.
    const fileKey = `workspace/${input.workspaceId}/avatars/telegram/${input.fileKeyHint}.jpg`;
    const uploaded = await uploadFile(config, {
      workspaceId: input.workspaceId,
      fileKey,
      data: input.bytes,
      contentType: 'image/jpeg',
    });
    if (!uploaded.success) return false;

    const { error: writeError } = await sb
      .from('contacts')
      .update({
        avatar_storage_key: fileKey,
        avatar_url: null,
        metadata: {
          ...((contact as { metadata?: Record<string, unknown> }).metadata || {}),
          avatar_source: 'telegram',
          avatar_synced_at: new Date().toISOString(),
        },
      })
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId);

    if (writeError) {
      console.warn('[telegram-avatar] contact update failed:', redactToken(writeError.message));
    }
    return !writeError;
  } catch (err) {
    console.warn('[telegram-avatar] persist skipped:', redactToken(err instanceof Error ? err.message : String(err)));
    return false;
  }
}

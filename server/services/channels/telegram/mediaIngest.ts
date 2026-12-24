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
 * inserted text message. A file that did not make it leaves a line in its
 * message (MEDIA_FAILED_LINES), so an operator knows something was sent.
 */

import { createHash } from 'node:crypto';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { requestProviderOperation, type ProviderOperation } from '../operations.js';
import { operatorFallbackLocale, type OperatorLocale } from '../../operatorLocale.js';
import { publishOperatorEvent } from '../../realtime/publish.js';
import { uploadFile, resolveStorageConfig } from '../../storage/index.js';
import { chatAttachmentKey } from '../../storage/keys.js';
import { requireLimit } from '../../../middleware/featureGating.js';
import { usageFnForLimit } from '../../billing/usageResolvers.js';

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
  /** Redacted — safe to persist in message metadata / logs. */
  error?: string;
  /** Failed for the moment only (the storage did not answer): worth handing over again. */
  temporary?: boolean;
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

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif',
  'application/pdf': 'pdf', 'text/plain': 'txt',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/mpeg': 'mp3', 'audio/wav': 'wav',
  'video/mp4': 'mp4',
};

const MIME_BY_EXT: Record<string, string> = {
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif',
  pdf: 'application/pdf', txt: 'text/plain',
  ogg: 'audio/ogg', oga: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', wav: 'audio/wav',
  mp4: 'video/mp4',
};

/** Other names phones and providers use for a type the allow-list has. */
const MIME_ALIASES: Record<string, string> = {
  'image/jpg': 'image/jpeg', 'image/pjpeg': 'image/jpeg', 'image/x-png': 'image/png',
  'application/x-pdf': 'application/pdf',
  'audio/mp3': 'audio/mpeg', 'audio/m4a': 'audio/mp4', 'audio/x-m4a': 'audio/mp4',
  'audio/opus': 'audio/ogg', 'application/ogg': 'audio/ogg',
  'audio/wave': 'audio/wav', 'audio/x-wav': 'audio/wav', 'audio/vnd.wave': 'audio/wav',
};

/** What a message part of this kind is when nothing else says it. */
const MIME_BY_KIND: Record<string, string> = {
  photo: 'image/jpeg', voice: 'audio/ogg', audio: 'audio/mpeg', video: 'video/mp4',
};

/** The part of a provider's path that names the file; a CDN link's query is a signature. */
function pathName(filePath: string | null | undefined): string {
  return String(filePath ?? '').split(/[?#]/)[0].split('/').pop() ?? '';
}

/** `name.ext` in two; the extension only when it is one ("a.jpg:large" is a jpg). */
function splitName(name: string): { stem: string; extension: string } {
  const [, stem, extension] = /^(.+)\.([a-z0-9]{1,8})(?::\w+)?$/i.exec(name) ?? [];
  return stem ? { stem, extension: extension.toLowerCase() } : { stem: name, extension: '' };
}

/** The name the file is kept under: the sender's own, else the provider's, else what it is. */
function storedFileName(input: { kind: string; fileName?: string | null; filePath?: string | null }, mimeType: string): string {
  const { stem, extension } = splitName(input.fileName || pathName(input.filePath));
  const cleaned = stem
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80);
  return `${cleaned || input.kind}.${extension || EXT_BY_MIME[mimeType]}`;
}

/**
 * Enforces the same storage_mb entitlement as the HTTP upload routes by
 * calling the shared `requireLimit` middleware in-process with a minimal
 * fake req/res. No route-local storage math — see docs/STORAGE_LIMIT_POLICY.md.
 */
async function checkStorageQuota(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ allowed: boolean; reason?: string }> {
  const limitMw = requireLimit('storage_mb', usageFnForLimit('storage_mb'));
  // The middleware is written for Express; this drives it with the smallest
  // request/response shape it actually touches.
  const req = { body: { workspace_id: workspaceId }, query: {}, params: {}, serverConfig: config };
  let allowed = false;
  let reason = '';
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
  if (allowed) return { allowed: true };
  // 403 is the plan's own answer; any other refusal means it could not be read.
  return { allowed: false, reason: status === 403 ? 'storage_mb_limit_reached' : reason };
}

export type TelegramMediaIngestInput = {
  /** Bot provider that owns the attachment (telegram | bale | …). */
  provider?: string;
  workspaceId: string;
  integrationId: string;
  conversationId: string;
  messageId: string;
  attachments: TelegramInboundAttachment[];
};

/**
 * Queues the download of a message's files, which the message already lists
 * as `pending` (inboundProcessing.ts). What cannot even be queued is recorded
 * as not received.
 */
export async function requestTelegramMediaFetch(config: ServerConfig, input: TelegramMediaIngestInput): Promise<void> {
  if (!input.attachments.length) return;
  try {
    await requestProviderOperation(config, {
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
  } catch (err) {
    const error = redactToken(err instanceof Error ? err.message : String(err)).slice(0, 200);
    console.warn('[channels] media fetch could not be queued:', error);
    await recordMediaOutcomes(config, {
      workspaceId: input.workspaceId,
      messageId: input.messageId,
      outcomes: input.attachments.map(({ fileId, kind }) => ({ fileId, kind, status: 'failed', error })),
    });
  }
}

/** The declared type as the allow-list names it, or null when it says nothing. */
function declaredType(mimeType: string | null | undefined): string | null {
  // "audio/ogg; codecs=opus" is WhatsApp's name for a voice message.
  const type = String(mimeType ?? '').split(';')[0].trim().toLowerCase();
  if (!type || type.endsWith('/octet-stream')) return null;
  return MIME_ALIASES[type] ?? type;
}

/** What a file is by its first bytes, among the types we keep. */
function typeOfBytes(bytes: Buffer, kind: string): string | null {
  const has = (signature: string, at = 0) => bytes.toString('latin1', at, at + signature.length) === signature;
  const isSound = kind === 'voice' || kind === 'audio';
  if (has('\xff\xd8\xff')) return 'image/jpeg';
  if (has('\x89PNG\r\n')) return 'image/png';
  if (has('GIF8')) return 'image/gif';
  if (has('RIFF')) return has('WEBP', 8) ? 'image/webp' : has('WAVE', 8) ? 'audio/wav' : null;
  if (has('%PDF-')) return 'application/pdf';
  if (has('OggS')) return 'audio/ogg';
  if (has('ID3')) return 'audio/mpeg';
  // These two hold a sound as well as a film; how it was sent tells which.
  // Newer pictures come in the first one as well (an iPhone's among them),
  // under names of their own.
  if (has('ftyp', 4)) {
    const brand = bytes.toString('latin1', 8, 12);
    if (/^(?:hei|hev|mif1|msf1)/.test(brand)) return 'image/heic';
    if (/^avi[fs]/.test(brand)) return 'image/avif';
    return isSound ? 'audio/mp4' : kind === 'document' ? null : 'video/mp4';
  }
  if (has('\x1aE\xdf\xa3')) return isSound ? 'audio/webm' : null;
  // A page where a file should have been: a link that has expired.
  if (/^\s*<(?:!doctype|html)\b/i.test(bytes.toString('latin1', 0, 64))) return 'text/html';
  return null;
}

/**
 * What a received file is. Its declared type first; where the provider gives
 * only a link (Instagram, X), the file itself, then its name, then how it
 * was sent.
 */
export function resolveInboundMimeType(input: {
  kind: string;
  mimeType?: string | null;
  fileName?: string | null;
  filePath?: string | null;
  bytes: Buffer;
}): string {
  return declaredType(input.mimeType)
    ?? typeOfBytes(input.bytes, input.kind)
    ?? MIME_BY_EXT[splitName(input.fileName || pathName(input.filePath)).extension]
    ?? MIME_BY_KIND[input.kind]
    ?? 'application/octet-stream';
}

/**
 * The row of a file has the same id however often the file is handed over. A
 * hand-over whose answer was lost is made again, and must neither store the
 * file a second time nor be told as one that never arrived.
 */
function attachmentIdOf(messageId: string, fileId: string): string {
  const hex = createHash('sha256').update(`${messageId}\n${fileId}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

type AttachmentRow = {
  id: string;
  status: string;
  storage_path: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
};
const ATTACHMENT_COLUMNS = 'id, status, storage_path, file_name, mime_type, size_bytes';

const isStored = (row: AttachmentRow | null | undefined): row is AttachmentRow =>
  row?.status === 'uploaded' || row?.status === 'attached';

const storedOutcome = (file: { fileId: string; kind: string }, row: AttachmentRow): TelegramMediaOutcome => ({
  fileId: file.fileId,
  kind: file.kind,
  status: 'stored',
  attachmentId: row.id,
  fileName: row.file_name,
  mimeType: row.mime_type,
  sizeBytes: row.size_bytes,
});

/** What stops a file for good; anything else may be over in a moment. */
const LASTING_PROBLEM = /^(?:file_too_large|mime_type_not_allowed|storage_mb_limit_reached)/;

/**
 * Persists ONE attachment delivered by the worker. Never throws: the caller
 * gets an outcome it can safely write into message metadata.
 */
export async function persistInboundAttachment(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversationId: string;
    messageId: string;
    fileId: string;
    kind: string;
    fileName?: string | null;
    mimeType?: string | null;
    filePath?: string | null;
    bytes: Buffer;
  },
): Promise<TelegramMediaOutcome> {
  const sb = getServiceClient(config);
  try {
    if (input.bytes.byteLength > HARD_MAX_BYTES) throw new Error('file_too_large');

    const mimeType = resolveInboundMimeType(input);
    if (!ALLOWED_MIMES.has(mimeType)) throw new Error(`mime_type_not_allowed:${mimeType}`);

    const id = attachmentIdOf(input.messageId, input.fileId);
    const { data: known, error: readError } = await sb
      .from('conversation_attachments')
      .select(ATTACHMENT_COLUMNS)
      .eq('id', id)
      .maybeSingle();
    if (readError) throw new Error('attachment_row_unreadable');
    let row = known as AttachmentRow | null;
    if (isStored(row)) return storedOutcome(input, row);

    // One begun before and left unfinished is finished where it was begun.
    if (!row) {
      // Same storage_mb entitlement gate as the HTTP upload routes.
      const quota = await checkStorageQuota(config, input.workspaceId);
      if (!quota.allowed) throw new Error(quota.reason);

      const fileName = storedFileName(input, mimeType);
      const storageConfig = await resolveStorageConfig(config, input.workspaceId);

      // Reserve the canonical row exactly like the widget/operator path.
      const { data: reserved, error: insertError } = await sb
        .from('conversation_attachments')
        .insert({
          id,
          workspace_id: input.workspaceId,
          conversation_id: input.conversationId,
          message_id: input.messageId,
          storage_provider: storageConfig?.provider || 'local',
          // The same key as the widget's and the operators' uploads get.
          storage_path: chatAttachmentKey({ workspaceId: input.workspaceId, fileName }),
          file_name: fileName,
          mime_type: mimeType,
          size_bytes: input.bytes.byteLength,
          uploaded_by_type: 'contact',
          uploaded_by_id: null,
          status: 'uploading',
        })
        .select(ATTACHMENT_COLUMNS)
        .single();
      if (insertError || !reserved) throw new Error('attachment_row_insert_failed');
      row = reserved as AttachmentRow;
    }

    const uploadResult = await uploadFile(config, {
      workspaceId: input.workspaceId,
      fileKey: row.storage_path,
      data: input.bytes,
      contentType: row.mime_type,
    });

    if (!uploadResult.success) {
      await sb
        .from('conversation_attachments')
        .update({ status: 'failed', error_message: (uploadResult.error || 'upload_failed').slice(0, 200) })
        .eq('id', id);
      throw new Error(uploadResult.error || 'upload_failed');
    }

    const { error: finishError } = await sb
      .from('conversation_attachments')
      .update({
        status: 'uploaded',
        error_message: null,
        finalized_at: new Date().toISOString(),
        ...(uploadResult.provider ? { storage_provider: uploadResult.provider } : {}),
      })
      .eq('id', id);
    if (finishError) throw new Error('attachment_row_not_finished');

    return storedOutcome(input, row);
  } catch (err) {
    const reason = redactToken(err instanceof Error ? err.message : String(err)).slice(0, 200);
    console.warn('[telegram-media] attachment rejected:', reason);
    return {
      fileId: input.fileId,
      kind: input.kind,
      status: 'failed',
      error: reason,
      ...(LASTING_PROBLEM.test(reason) ? {} : { temporary: true }),
    };
  }
}

type MediaProblem = 'too_large' | 'type' | 'storage' | 'other';

/** Which of the lines below fits what stopped a file, here or at the provider. */
function mediaProblemOf(error: string | undefined): MediaProblem {
  if (/too_large|too big|exceeds allowed size/i.test(error ?? '')) return 'too_large';
  if (/^mime_type_not_allowed/.test(error ?? '')) return 'type';
  if (/^storage_mb/.test(error ?? '')) return 'storage';
  return 'other';
}

/** What an operator reads where a file should have been. */
const MEDIA_FAILED_LINES: Record<OperatorLocale, Record<MediaProblem, string>> = {
  fa: {
    too_large: '📎 مشتری فایلی فرستاد که به‌خاطر حجم زیادش دریافت نشد.',
    type: '📎 مشتری فایلی فرستاد که نوع آن اینجا پشتیبانی نمی‌شود.',
    storage: '📎 مشتری فایلی فرستاد که دریافت نشد، چون فضای ذخیره‌سازی پلن شما پر است.',
    other: '📎 مشتری فایلی فرستاد که دریافت نشد. اگر به آن نیاز دارید، از مشتری بخواهید دوباره بفرستد.',
  },
  en: {
    too_large: '📎 The customer sent a file that is too large to be received.',
    type: '📎 The customer sent a type of file that is not supported here.',
    storage: '📎 The customer sent a file that could not be received, because your plan’s storage is full.',
    other: '📎 The customer sent a file that could not be received. If you need it, ask them to send it again.',
  },
  tr: {
    too_large: '📎 Müşteri, alınamayacak kadar büyük bir dosya gönderdi.',
    type: '📎 Müşteri, burada desteklenmeyen türde bir dosya gönderdi.',
    storage: '📎 Müşterinin gönderdiği dosya alınamadı, çünkü planınızın depolama alanı dolu.',
    other: '📎 Müşterinin gönderdiği dosya alınamadı. Gerekiyorsa yeniden göndermesini isteyin.',
  },
};

/**
 * What became of a message's files, in place of the `pending` it was stored
 * with. A file that arrived is named as the message's own, which is where the
 * conversation list looks for something to show; one that did not leaves a
 * line in the text, or the message would be an empty bubble. The message was
 * announced before its files were here, so the open panels read it again.
 */
export async function recordMediaOutcomes(
  config: ServerConfig,
  input: { workspaceId: string; messageId: string; outcomes: TelegramMediaOutcome[] },
): Promise<void> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('conversation_messages')
    .select('conversation_id, body, metadata')
    .eq('id', input.messageId)
    .maybeSingle();
  if (!data) return;
  const message = data as { conversation_id: string; body: string | null; metadata: Record<string, unknown> | null };

  const previous = Array.isArray(message.metadata?.attachments)
    ? (message.metadata.attachments as TelegramMediaOutcome[])
    : [];
  const byFileId = new Map([...previous, ...input.outcomes].map((outcome) => [outcome.fileId, outcome]));
  const attachments = [...byFileId.values()];
  const stored = attachments.find((outcome) => outcome.attachmentId);
  const failed = attachments.find((outcome) => outcome.status === 'failed');

  let body = message.body ?? '';
  if (failed) {
    const line = MEDIA_FAILED_LINES[await operatorFallbackLocale(config)][mediaProblemOf(failed.error)];
    // A report the worker had to repeat says it once.
    if (!body.includes(line)) body = body ? `${body}\n\n${line}` : line;
  }

  const { error } = await sb
    .from('conversation_messages')
    .update({
      body,
      metadata: { ...message.metadata, attachments, ...(stored ? { attachment_id: stored.attachmentId } : {}) },
    })
    .eq('id', input.messageId);
  if (error) console.warn('[channels] media outcomes not recorded:', error.message);

  void publishOperatorEvent(config, {
    kind: 'conversation_updated',
    conversation_id: message.conversation_id,
    workspace_id: input.workspaceId,
    actor_id: null,
    changes: {},
    reason: 'attachments_updated',
    message_id: input.messageId,
  });
}

/** The fetch as a whole failed (a credential that is gone, retries used up): what is not here by now did not arrive. */
export async function recordMediaFetchFailure(
  config: ServerConfig,
  operation: Pick<ProviderOperation, 'workspace_id' | 'request'>,
  error: string,
): Promise<void> {
  const messageId = String(operation.request.message_id ?? '');
  const requested = (Array.isArray(operation.request.attachments)
    ? (operation.request.attachments as Array<{ file_id: string; kind: string }>)
    : []
  ).map((file) => ({ id: attachmentIdOf(messageId, file.file_id), fileId: file.file_id, kind: file.kind }));
  const { data } = await getServiceClient(config)
    .from('conversation_attachments')
    .select(ATTACHMENT_COLUMNS)
    .in('id', requested.map((file) => file.id));
  const here = new Map(((data ?? []) as AttachmentRow[]).filter(isStored).map((row) => [row.id, row]));
  await recordMediaOutcomes(config, {
    workspaceId: operation.workspace_id,
    messageId,
    outcomes: requested.map(({ id, ...file }) => {
      const row = here.get(id);
      return row ? storedOutcome(file, row) : { ...file, status: 'failed', error };
    }),
  });
}

/**
 * Persists a contact avatar delivered by the worker. Never throws.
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
): Promise<void> {
  try {
    if (input.bytes.byteLength > MAX_AVATAR_BYTES) return;
    const sb = getServiceClient(config);
    const { data: contact, error: lookupError } = await sb
      .from('contacts')
      .select('id, metadata')
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    if (lookupError) {
      console.warn('[telegram-avatar] contact lookup failed, avatar not persisted:', redactToken(lookupError.message));
      return;
    }
    if (!contact) return;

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
    if (!uploaded.success) return;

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
  } catch (err) {
    console.warn('[telegram-avatar] persist skipped:', redactToken(err instanceof Error ? err.message : String(err)));
  }
}

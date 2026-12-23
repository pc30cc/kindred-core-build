/**
 * Phase 2 — Operator attachment endpoints (Inbox-facing)
 *
 * Mirrors the widget attachment contract but with operator-grade auth:
 *   - Identity = first-party session cookie (server/lib/workspaceAuth.ts)
 *   - Workspace membership re-verified per call
 *
 * Storage path scope is server-built via the central chatAttachmentKey()
 * builder (server/services/storage/keys.ts) and identical to the visitor
 * flow: workspace/{workspace_id}/attachments/chat/{yyyy}/{mm}/{uuid}-{safeFileName}
 *
 * The same `conversation_attachments` table is reused. The only difference:
 *   uploaded_by_type = 'agent'
 *   uploaded_by_id   = auth user id
 *
 * Routes:
 *   POST   /api/conversation-attachments/init       → reserve row + path
 *   POST   /api/conversation-attachments/:id/upload → stream bytes via storage
 *   DELETE /api/conversation-attachments/:id        → uploader only
 *   GET    /api/conversation-attachments/:id/file   → operator-side stream
 *
 * Attaching to a message happens via POST /api/conversations/send-message
 * (the Inbox) or POST /api/team-chat/messages (team chat) by passing
 * `attachment_id` (handled there).
 *
 * Who may use them: a row bound to a conversation is the Inbox's, so only
 * a member who has the Inbox (server/lib/inboxAccess.ts) touches it. A row
 * with `conversation_id = NULL` is a team-chat file, and team chat is for
 * every member, staff without an Inbox included: any member reserves one,
 * its uploader uploads or deletes it, and it opens for its uploader or for
 * the sender or recipient of the team message that carries it. Inbox roles
 * open any row of their workspace, as before.
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { uploadFile, deleteFile, downloadFileRange, resolveStorageConfig } from '../services/storage/index.js';
import { chatAttachmentKey } from '../services/storage/keys.js';
import { requireLimit } from '../middleware/featureGating.js';
import { setTrustedGateWorkspaceId } from '../middleware/gateWorkspace.js';
import { usageFnForLimit } from '../services/billing/usageResolvers.js';
import { authorizeWorkspaceAccess, serverConfigOf, type WorkspaceAuth } from '../lib/workspaceAuth.js';
import { INBOX_NOT_ALLOWED, mayUseInbox } from '../lib/inboxAccess.js';
import { verifyAttachmentAccess } from '../services/channels/mediaOutbound.js';
import { contentDisposition } from '../utils/contentDisposition.js';

export const conversationAttachmentsRouter = Router();

// ═══════════════════════════════════════════════════════════════════
// GET /:id/public?exp=&sig= — signed, short-lived, unauthenticated read.
//
// ONLY used so messaging providers (Telegram / Bale / WhatsApp / Instagram)
// can fetch an operator-sent file by URL: they cannot present our session
// cookie. The signature is scoped to one attachment id and expires, so this
// is not a general public bucket.
// ═══════════════════════════════════════════════════════════════════
conversationAttachmentsRouter.get('/:id/public', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const exp = Number(req.query.exp);
    const sig = String(req.query.sig || '');
    if (!verifyAttachmentAccess(String(req.params.id), exp, sig)) {
      return res.status(403).json({ error: 'invalid_or_expired_signature' });
    }

    const sb = getServiceClient(config);
    const { data: row } = await sb
      .from('conversation_attachments')
      .select('id, workspace_id, storage_path, mime_type, file_name, status')
      .eq('id', req.params.id)
      .maybeSingle();
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (row.status !== 'uploaded' && row.status !== 'attached') {
      return res.status(404).json({ error: 'attachment_not_available' });
    }
    const expectedPrefix = `workspace/${row.workspace_id}/`;
    if (!String(row.storage_path).startsWith(expectedPrefix) || String(row.storage_path).includes('..')) {
      return res.status(500).json({ error: 'invalid_storage_path' });
    }

    const dl = await downloadFileRange(config, row.workspace_id as string, row.storage_path as string, undefined);
    if (!dl.success || !dl.data) return res.status(502).json({ error: 'provider_download_failed' });

    res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Content-Disposition', contentDisposition('inline', row.file_name as string | null));
    return res.status(200).send(dl.data);
  } catch (err: unknown) {
    console.error('[conversationAttachments/public]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});


// ─── Hard global bounds (mirrors widgetAttachments.ts) ──────────
const HARD_MAX_BYTES = 25 * 1024 * 1024;
const GLOBAL_ALLOWED_MIMES = new Set([
  'image/png', 'image/jpeg', 'image/webp', 'image/gif',
  'application/pdf', 'text/plain',
  // Voice notes recorded by operators (MediaRecorder): Chrome/Firefox emit
  // audio/webm, Safari audio/mp4 — mirrors the widget's allowed set.
  'audio/webm', 'audio/ogg', 'audio/mp4', 'audio/mpeg', 'audio/wav',
]);
const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp',
  'image/gif': 'gif', 'application/pdf': 'pdf', 'text/plain': 'txt',
  'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a',
  'audio/mpeg': 'mp3', 'audio/wav': 'wav',
};

function safeFileName(name: string, mime: string): string {
  const stripped = String(name || '')
    .replace(/[^\w.-]+/g, '_')
    .replace(/_+/g, '_')
    .replace(/^[._]+|[._]+$/g, '')
    .slice(0, 80);
  if (stripped) return stripped;
  return `file.${EXT_BY_MIME[mime] || 'bin'}`;
}

// Workspace-first storage finalization: delegates the actual key
// construction (owner root, category folder, date partition, uuid) to the
// single central builder in server/services/storage/keys.ts instead of
// hand-rolling it here — this route's own safeFileName() above (with its
// MIME-based extension fallback) is preserved and fed into the builder,
// so behavior for a genuinely unsafe/empty filename is unchanged.
function buildStoragePath(workspaceId: string, fileName: string, mime: string): string {
  return chatAttachmentKey({ workspaceId, fileName: safeFileName(fileName, mime) });
}

/** Authenticate caller as a workspace member. Sends 401/403 on failure. */
async function authorizeMember(
  req: Request, res: Response, workspaceId: string,
): Promise<WorkspaceAuth | null> {
  return authorizeWorkspaceAccess(req, res, workspaceId);
}

/**
 * The Inbox's door for a row bound to a conversation (or a reservation for
 * one): a member without the Inbox gets 403 `inbox_not_allowed`. A
 * team-chat row (no conversation) passes. Writes the 403 and returns false
 * when the caller must stop.
 */
function passesInboxDoor(
  res: Response, auth: WorkspaceAuth, conversationId: unknown,
): boolean {
  if (!conversationId || mayUseInbox(auth)) return true;
  res.status(403).json(INBOX_NOT_ALLOWED);
  return false;
}

/**
 * Whether a member without the Inbox may open this team-chat row: they
 * uploaded it, or they sent or received the team message that carries it.
 */
async function mayOpenTeamChatFile(
  sb: ReturnType<typeof getServiceClient>,
  row: { id: string; workspace_id: string; uploaded_by_type?: string | null; uploaded_by_id?: string | null },
  userId: string,
): Promise<boolean> {
  if (row.uploaded_by_type === 'agent' && row.uploaded_by_id === userId) return true;
  const { data, error } = await sb
    .from('team_messages')
    .select('id')
    .eq('workspace_id', row.workspace_id)
    .eq('attachment_id', row.id)
    .or(`sender_id.eq.${userId},recipient_id.eq.${userId}`)
    .limit(1);
  if (error) throw new Error(`team_messages read failed: ${error.message}`);
  return Array.isArray(data) && data.length > 0;
}

// ═══════════════════════════════════════════════════════════════════
// POST /init  — reserve attachment row, return id
// Body: { workspace_id, conversation_id?, file_name, mime_type, size_bytes }
// ═══════════════════════════════════════════════════════════════════
const initSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid().nullable().optional(),
  file_name: z.string().min(1).max(255),
  mime_type: z.string().min(1).max(120),
  size_bytes: z.number().int().positive().max(HARD_MAX_BYTES),
});

conversationAttachmentsRouter.post('/init', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = initSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten().fieldErrors });
    }
    const data = parsed.data;
    const auth = await authorizeMember(req, res, data.workspace_id);
    if (!auth) return;
    // A reservation for a conversation is the Inbox's; one with none is a
    // team-chat file, open to every member.
    if (!passesInboxDoor(res, auth, data.conversation_id)) return;

    if (!GLOBAL_ALLOWED_MIMES.has(data.mime_type)) {
      return res.status(415).json({ error: 'File type not allowed', mime_type: data.mime_type });
    }

    const sb = getServiceClient(config);

    // If conversation_id provided, verify it belongs to workspace.
    let convId: string | null = null;
    if (data.conversation_id) {
      const { data: conv } = await sb
        .from('conversations')
        .select('id, workspace_id')
        .eq('id', data.conversation_id)
        .maybeSingle();
      if (!conv || conv.workspace_id !== data.workspace_id) {
        return res.status(404).json({ error: 'Conversation not found in workspace' });
      }
      convId = data.conversation_id;
    }

    // Provider name for record-keeping, resolved the way the upload resolves
    // it; the upload then records the provider it actually used.
    const providerName = (await resolveStorageConfig(config, data.workspace_id))?.provider || 'local';

    const storagePath = buildStoragePath(data.workspace_id, data.file_name, data.mime_type);

    const { data: row, error } = await sb
      .from('conversation_attachments')
      .insert({
        workspace_id: data.workspace_id,
        conversation_id: convId,
        storage_provider: providerName,
        storage_path: storagePath,
        file_name: safeFileName(data.file_name, data.mime_type),
        mime_type: data.mime_type,
        size_bytes: data.size_bytes,
        uploaded_by_type: 'agent',
        uploaded_by_id: auth.userId,
        status: 'uploading',
      })
      .select('id, file_name, mime_type, size_bytes')
      .single();

    if (error || !row) {
      return res.status(500).json({ error: error?.message || 'Failed to create attachment record' });
    }

    return res.json({
      attachment_id: row.id,
      file_name: row.file_name,
      mime_type: row.mime_type,
      size_bytes: row.size_bytes,
    });
  } catch (err: unknown) {
    console.error('[conversationAttachments/init]', err);
    return res.status(500).json({ error: (err instanceof Error ? err.message : '') || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /:id/upload  — stream bytes via active storage provider
// Body: { workspace_id, data: base64 }
// ═══════════════════════════════════════════════════════════════════
const uploadSchema = z.object({
  workspace_id: z.string().uuid(),
  data: z.string().min(1),
});

conversationAttachmentsRouter.post('/:id/upload', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = uploadSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid body' });

    const auth = await authorizeMember(req, res, parsed.data.workspace_id);
    if (!auth) return;

    const sb = getServiceClient(config);
    const { data: row } = await sb
      .from('conversation_attachments')
      .select('id, workspace_id, conversation_id, storage_path, mime_type, size_bytes, status, uploaded_by_id, uploaded_by_type')
      .eq('id', req.params.id)
      .maybeSingle();

    if (!row) return res.status(404).json({ error: 'Attachment not found' });
    if (row.workspace_id !== parsed.data.workspace_id) return res.status(403).json({ error: 'Forbidden' });
    if (!passesInboxDoor(res, auth, row.conversation_id)) return;
    if (row.status !== 'uploading') return res.status(409).json({ error: 'Attachment not in uploading state' });
    // Operator upload route can only finalize operator-initiated rows.
    if (row.uploaded_by_type !== 'agent' || row.uploaded_by_id !== auth.userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const expectedPrefix = `workspace/${parsed.data.workspace_id}/attachments/`;
    if (!row.storage_path.startsWith(expectedPrefix) || row.storage_path.includes('..')) {
      return res.status(500).json({ error: 'Invalid storage path' });
    }

    const buf = Buffer.from(parsed.data.data, 'base64');
    if (buf.length > row.size_bytes + 4) {
      return res.status(413).json({ error: 'Uploaded size exceeds declared size' });
    }

    // ── storage_mb cap enforcement ──
    // Mirrors POST /api/storage/upload. Forward-correct only; see
    // docs/STORAGE_LIMIT_POLICY.md. No route-local storage math — the shared
    // resolver reads canonical workspace_usage_counters.storage_bytes. On a
    // 403, flip the reserved row to 'failed' so it doesn't strand 'uploading'.
    // Evaluate the cap on the validated workspace, not raw body fields.
    setTrustedGateWorkspaceId(req, parsed.data.workspace_id);
    const limitMw = requireLimit('storage_mb', usageFnForLimit('storage_mb'));
    let proceeded = false;
    await limitMw(req, res, () => { proceeded = true; });
    if (!proceeded) {
      // Mark the reserved row failed so it doesn't linger in 'uploading'.
      await sb.from('conversation_attachments')
        .update({ status: 'failed', error_message: 'storage_mb limit reached' })
        .eq('id', row.id);
      return; // middleware already wrote 403/400
    }

    const result = await uploadFile(config, {
      workspaceId: parsed.data.workspace_id,
      fileKey: row.storage_path,
      data: buf,
      contentType: row.mime_type,
    });

    if (!result.success) {
      await sb.from('conversation_attachments')
        .update({ status: 'failed', error_message: result.error || 'Upload failed' })
        .eq('id', row.id);
      return res.status(502).json({ error: result.error || 'Upload failed' });
    }

    const { data: kept, error: keepError } = await sb.from('conversation_attachments')
      .update({
        status: 'uploaded',
        finalized_at: new Date().toISOString(),
        ...(result.provider ? { storage_provider: result.provider } : {}),
      })
      .eq('id', row.id)
      .select('id');
    // Taken out of the composer (or its conversation deleted) while the file
    // was on its way: with no row left, the file goes too.
    if (!keepError && Array.isArray(kept) && kept.length === 0) await removeStoredFile(config, row);

    return res.json({ attachment_id: row.id, status: 'uploaded' });
  } catch (err: unknown) {
    console.error('[conversationAttachments/upload]', err);
    return res.status(500).json({ error: (err instanceof Error ? err.message : '') || 'Internal error' });
  }
});

/**
 * The stored file of a row that is gone. The row was the only thing that named
 * it, and its size counts in the workspace's storage until it is deleted.
 * Never throws: a file storage will not delete is logged.
 */
async function removeStoredFile(config: ServerConfig, row: { id: string; workspace_id: string; storage_path: string }): Promise<void> {
  const result = await deleteFile(config, row.workspace_id, row.storage_path)
    .catch((err: unknown) => ({ success: false, error: err instanceof Error ? err.message : 'delete failed' }));
  if (!result.success) console.warn('[conversationAttachments] the file of deleted attachment', row.id, 'could not be deleted:', result.error);
}

// ═══════════════════════════════════════════════════════════════════
// DELETE /:id  — the uploader takes a file back: its row, then the file
// Query: ?workspace_id=...
// ═══════════════════════════════════════════════════════════════════
conversationAttachmentsRouter.delete('/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

    const auth = await authorizeMember(req, res, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const { data: row } = await sb
      .from('conversation_attachments')
      .select('id, workspace_id, conversation_id, storage_path, uploaded_by_id, uploaded_by_type, status')
      .eq('id', req.params.id)
      .maybeSingle();
    if (!row) return res.status(404).json({ error: 'Not found' });
    if (row.workspace_id !== workspaceId) return res.status(403).json({ error: 'Forbidden' });
    if (!passesInboxDoor(res, auth, row.conversation_id)) return;
    // Only the uploader (agent) can delete pending/uploaded operator attachments.
    if (row.uploaded_by_type !== 'agent' || row.uploaded_by_id !== auth.userId) {
      return res.status(403).json({ error: 'Forbidden' });
    }

    const { error: deleteError } = await sb.from('conversation_attachments').delete().eq('id', row.id);
    if (deleteError) return res.status(500).json({ error: deleteError.message });
    await removeStoredFile(config, row);
    return res.json({ ok: true });
  } catch (err: unknown) {
    console.error('[conversationAttachments/delete]', err);
    return res.status(500).json({ error: (err instanceof Error ? err.message : '') || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// GET /:id/file — operator-side attachment stream (Inbox).
//
// The visitor proxy (/api/widget/attachments/:id) requires a widget token
// and visitor ownership, so operators could never load inbound media
// (Telegram / WhatsApp / Bale / Instagram voice notes, photos, documents).
// This route is the operator equivalent: identity comes from the first-party
// session cookie, the workspace is derived from the attachment row itself
// and membership is re-verified per call. Provider URLs never reach the
// client. Range requests are honored so <audio>/<video> can seek.
// ═══════════════════════════════════════════════════════════════════
conversationAttachmentsRouter.get('/:id/file', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const sb = getServiceClient(config);

    const { data: row } = await sb
      .from('conversation_attachments')
      .select('id, workspace_id, conversation_id, storage_path, mime_type, file_name, size_bytes, status, uploaded_by_type, uploaded_by_id')
      .eq('id', req.params.id)
      .maybeSingle();
    if (!row) return res.status(404).json({ error: 'not_found' });
    if (row.status !== 'uploaded' && row.status !== 'attached') {
      return res.status(404).json({ error: 'attachment_not_available' });
    }

    // Authorization derives from the row's OWN workspace — a caller cannot
    // probe an arbitrary attachment id with a forged workspace_id.
    const auth = await authorizeMember(req, res, row.workspace_id as string);
    if (!auth) return;
    if (!passesInboxDoor(res, auth, row.conversation_id)) return;
    // A member without the Inbox opens a team-chat file only when it is theirs.
    if (!mayUseInbox(auth) && !(await mayOpenTeamChatFile(sb, row, auth.userId))) {
      return res.status(403).json({ error: 'forbidden' });
    }

    const expectedPrefix = `workspace/${row.workspace_id}/`;
    if (!String(row.storage_path).startsWith(expectedPrefix) || String(row.storage_path).includes('..')) {
      return res.status(500).json({ error: 'invalid_storage_path' });
    }

    const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : undefined;
    const dl = await downloadFileRange(config, row.workspace_id as string, row.storage_path as string, rangeHeader);
    if (!dl.success || !dl.data) {
      if (dl.status === 416) {
        if (dl.totalSize != null) res.setHeader('Content-Range', `bytes */${dl.totalSize}`);
        return res.status(416).json({ error: 'range_not_satisfiable' });
      }
      const msg = String(dl.error || '').toLowerCase();
      if (dl.status === 404 || msg.includes('404') || msg.includes('not found') || msg.includes('no such')) {
        return res.status(404).json({ error: 'storage_object_missing' });
      }
      return res.status(502).json({ error: 'provider_download_failed' });
    }

    const wantAttachment = String(req.query.disposition || '').toLowerCase() === 'attachment';
    res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
    res.setHeader('Cache-Control', 'private, max-age=300');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    // The SPA and the API live on different subdomains, so <img>/<audio>/<video>
    // loads are cross-origin. Helmet's default CORP (same-origin) makes the
    // browser discard the response even though the request itself succeeded.
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader(
      'Content-Disposition',
      contentDisposition(wantAttachment ? 'attachment' : 'inline', row.file_name as string | null),
    );
    if (dl.contentLength != null) res.setHeader('Content-Length', String(dl.contentLength));
    if (dl.status === 206 && dl.contentRange) {
      res.setHeader('Content-Range', dl.contentRange);
      return res.status(206).send(dl.data);
    }
    return res.status(200).send(dl.data);
  } catch (err: unknown) {
    console.error('[conversationAttachments/file]', err);
    return res.status(500).json({ error: 'internal_error' });
  }
});

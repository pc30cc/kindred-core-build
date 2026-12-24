/**
 * Team chat — internal direct messages between workspace operators.
 *
 * Self-hosted Express only (no edge functions). Identity = first-party
 * session cookie (server/lib/workspaceAuth.ts); membership is verified via
 * `is_workspace_member` before every operation, and RLS on `team_messages`
 * enforces the same rule defensively at the database layer.
 *
 * ─── ROUTES ────────────────────────────────────────────────────────
 *   GET  /api/team-chat/colleagues?workspace_id=  → directory + unread + last msg
 *   GET  /api/team-chat/thread?workspace_id=&peer_id=[&limit=][&before=&before_id=]
 *   POST /api/team-chat/messages   { workspace_id, recipient_id, body[, attachment_id, reply_to_id, client_message_id] }
 *   POST /api/team-chat/read       { workspace_id, peer_id }
 *
 * The thread answers its newest messages, with `older: { before, before_id }`
 * while earlier ones exist: sent back as they are, they ask for the page
 * before (lib/threadCursor.ts, as the Inbox's thread).
 *
 * A colleague call leaves one line in the two members' thread, written by
 * the server at the call's end (services/calls/teamCallChat.ts; never through
 * POST /messages, which cannot set `call_session_id`). Every message the
 * reads return carries `call`: null, or that call's id, channel, outcome,
 * duration and caller (docs/operations/TEAM_CALLS.md, "The call in the
 * chat"); `last_message` of /colleagues too. On a database without
 * migration 294 the reads fall back to the columns they had, every `call`
 * null.
 *
 * Each write also tells the operators it concerns, on their own realtime
 * channel (`ws:<workspace>:user:<id>`), as ids only: a send reaches the
 * recipient and the sender's other devices, a read the reader's other
 * devices. Fire-and-forget — the response never waits on realtime. A send
 * is also pushed to the recipient's phones, which realtime does not reach
 * once the app is closed; that never holds up the response either.
 *
 * A client may name a send with `client_message_id` and repeat it after an
 * answer it never got: the repeat is answered with the message as it was
 * stored, and announces and pushes nothing. The name decides the row's id, so
 * the primary key is what keeps two copies of one send apart from two messages.
 *
 * Two members a pair hides from each other (services/teamVisibility.ts,
 * migration 295) are not in each other's colleague list, and the thread and
 * a send between them answer as if the other were not a member.
 */

import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { hydrateUserAvatars } from '../services/storage/urlResolver.js';
import { publishTeamEvent } from '../services/realtime/publish.js';
import { notifyTeamMessage } from '../services/push/index.js';
import { readWithColumnFallback } from '../lib/missingColumn.js';
import { beforeRow, parseThreadBefore } from '../lib/threadCursor.js';
import { keyPage, readRowsByKey } from '../lib/pagedRows.js';
import { errorMessage } from '../lib/errorMessage.js';
import { teamCallChatViews } from '../services/calls/teamCallChat.js';
import { hiddenMembersFor, areHiddenFromEachOther } from '../services/teamVisibility.js';
import { cutText } from '../../shared/cutText.js';

export const teamChatRouter = Router();

async function authorizeMember(
  req,
  res,
  _config: ServerConfig,
  workspaceId: string,
): Promise<{ userId: string } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  return { userId: auth.userId };
}

/**
 * Attachments for internal messages reuse `conversation_attachments` with
 * `conversation_id = NULL` (operator-uploaded, never bound to a visitor
 * thread). Rendering needs the same shape the Inbox uses.
 */
type AttachmentRow = {
  id: string; file_name: string; mime_type: string; size_bytes: number; status: string;
};

/** One direct message between two teammates, as this router reads it. */
type TeamMessageRow = {
  id: string;
  sender_id: string;
  recipient_id: string;
  body: string | null;
  attachment_id: string | null;
  reply_to_id?: string | null;
  read_at: string | null;
  created_at: string;
  /** The colleague call the line stands for (migration 294); absent before it. */
  call_session_id?: string | null;
};

/** The columns a message is read with, and the ones before migration 294 added `call_session_id`. */
const MESSAGE_COLUMNS_BEFORE_294 = 'id, sender_id, recipient_id, body, attachment_id, reply_to_id, read_at, created_at';
const MESSAGE_COLUMNS = `${MESSAGE_COLUMNS_BEFORE_294}, call_session_id`;

/** The newest messages /colleagues takes its previews from, all colleagues together. */
const RECENT_MESSAGES = 500;

/** The visitor-safe attachment shape the team-chat surface renders. */
type AttachmentSummary = {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'image' | 'audio' | 'video' | 'file';
};

function attachmentKind(mime: string): 'image' | 'audio' | 'video' | 'file' {
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('audio/')) return 'audio';
  if (mime.startsWith('video/')) return 'video';
  return 'file';
}

async function hydrateAttachments(
  sb,
  workspaceId: string,
  ids: string[],
): Promise<Map<string, AttachmentSummary>> {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length) return new Map();
  const { data } = await sb
    .from('conversation_attachments')
    .select('id, file_name, mime_type, size_bytes, status, workspace_id')
    .eq('workspace_id', workspaceId)
    .in('id', unique);
  const map = new Map<string, AttachmentSummary>();
  for (const a of (data ?? []) as AttachmentRow[]) {
    map.set(a.id, {
      id: a.id,
      file_name: a.file_name,
      mime_type: a.mime_type,
      size_bytes: a.size_bytes,
      kind: attachmentKind(String(a.mime_type || '')),
    });
  }
  return map;
}

// ═══ GET /api/team-chat/colleagues ═════════════════════════════════
teamChatRouter.get('/colleagues', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });
    const auth = await authorizeMember(req, res, config, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const [{ data: memberRows, error: memErr }, hidden] = await Promise.all([
      sb
        .from('workspace_members')
        .select('user_id, role')
        .eq('workspace_id', workspaceId),
      hiddenMembersFor(config, workspaceId, auth.userId),
    ]);
    if (memErr) return res.status(500).json({ error: memErr.message });
    const members = (memberRows ?? []).filter((m) => !hidden.has(m.user_id));

    const ids = members.map((m) => m.user_id).filter(Boolean);
    const [{ data: profiles }, { data: msgRows, error: msgError }, { data: unreadRows, error: unreadError }] = await Promise.all([
      ids.length
        ? sb.from('profiles').select('id, full_name, email, avatar_storage_key').in('id', ids)
        : Promise.resolve({ data: [] }),
      readWithColumnFallback(
        (columns) => sb.from('team_messages')
          .select(columns)
          .eq('workspace_id', workspaceId)
          .or(`sender_id.eq.${auth.userId},recipient_id.eq.${auth.userId}`)
          .order('created_at', { ascending: false })
          .limit(RECENT_MESSAGES),
        MESSAGE_COLUMNS,
        MESSAGE_COLUMNS_BEFORE_294,
        ['call_session_id'],
      ),
      // Every unread message, however old: the window below only holds the
      // newest messages of all their chats together.
      readRowsByKey<{ id: string; sender_id: string }>('id', (after, size) => keyPage(sb
        .from('team_messages')
        .select('id, sender_id')
        .eq('workspace_id', workspaceId)
        .eq('recipient_id', auth.userId)
        .is('read_at', null), 'id', after, size)),
    ]);
    if (msgError || unreadError) return res.status(500).json({ error: errorMessage(msgError || unreadError) });
    const msgs = (msgRows ?? []) as TeamMessageRow[];

    await hydrateUserAvatars(config, (profiles ?? []));
    const profileById = new Map((profiles ?? []).map((p) => [p.id, p]));

    const lastByPeer = new Map<string, TeamMessageRow>();
    const unreadByPeer = new Map<string, number>();
    for (const m of msgs) {
      const peer = m.sender_id === auth.userId ? m.recipient_id : m.sender_id;
      if (!lastByPeer.has(peer)) lastByPeer.set(peer, m);
    }
    for (const m of unreadRows) unreadByPeer.set(m.sender_id, (unreadByPeer.get(m.sender_id) ?? 0) + 1);

    // A full window may leave out a colleague written to longer ago: their
    // last message is read on its own.
    const older = msgs.length < RECENT_MESSAGES ? [] : ids.filter((id) => id !== auth.userId && !lastByPeer.has(id));
    for (let i = 0; i < older.length; i += 10) {
      await Promise.all(older.slice(i, i + 10).map(async (peer) => {
        const { data, error } = await readWithColumnFallback(
          (columns) => sb.from('team_messages')
            .select(columns)
            .eq('workspace_id', workspaceId)
            .or(`and(sender_id.eq.${auth.userId},recipient_id.eq.${peer}),and(sender_id.eq.${peer},recipient_id.eq.${auth.userId})`)
            .order('created_at', { ascending: false })
            .limit(1),
          MESSAGE_COLUMNS,
          MESSAGE_COLUMNS_BEFORE_294,
          ['call_session_id'],
        );
        if (error) throw error;
        const last = ((data ?? []) as TeamMessageRow[])[0];
        if (last) lastByPeer.set(peer, last);
      }));
    }

    // Preview rows need to say "sent a photo/voice message" instead of an
    // empty line when the message carries only a file.
    const previewAttIds = Array.from(lastByPeer.values())
      .map((m) => m.attachment_id)
      .filter(Boolean) as string[];
    // A call's line is previewed by its icon and title, from `call`.
    const [previewAtts, previewCalls] = await Promise.all([
      hydrateAttachments(sb, workspaceId, previewAttIds),
      teamCallChatViews(sb, workspaceId, Array.from(lastByPeer.values())),
    ]);
    const attachmentKindById = new Map<string, string>(
      Array.from(previewAtts.entries()).map(([id, a]) => [id, a.kind]),
    );

    const colleagues = members
      .filter((m) => m.user_id !== auth.userId)
      .map((m) => {
        const p = profileById.get(m.user_id) ?? {};
        const last = lastByPeer.get(m.user_id) ?? null;
        return {
          user_id: m.user_id,
          role: m.role,
          full_name: p.full_name ?? null,
          email: p.email ?? null,
          avatar_url: p.avatar_url ?? null,
          unread: unreadByPeer.get(m.user_id) ?? 0,
          last_message: last
            ? {
                body: cutText(String(last.body || ''), 160),
                created_at: last.created_at,
                outgoing: last.sender_id === auth.userId,
                attachment_kind: last.attachment_id
                  ? (attachmentKindById.get(String(last.attachment_id)) ?? 'file')
                  : null,
                call: previewCalls.get(last.id) ?? null,
              }
            : null,
        };
      })
      .sort((a, b) => {
        if ((b.unread > 0 ? 1 : 0) !== (a.unread > 0 ? 1 : 0)) return (b.unread > 0 ? 1 : 0) - (a.unread > 0 ? 1 : 0);
        const ta = a.last_message ? Date.parse(a.last_message.created_at) : 0;
        const tb = b.last_message ? Date.parse(b.last_message.created_at) : 0;
        if (ta !== tb) return tb - ta;
        return (a.full_name || a.email || '').localeCompare(b.full_name || b.email || '');
      });

    const totalUnread = colleagues.reduce((n: number, c) => n + c.unread, 0);
    return res.json({ ok: true, colleagues, total_unread: totalUnread, me: auth.userId });
  } catch (err) {
    console.error('[team-chat colleagues] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══ GET /api/team-chat/thread ═════════════════════════════════════
teamChatRouter.get('/thread', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    const peerId = String(req.query.peer_id || '').toLowerCase();
    if (!workspaceId || !peerId) return res.status(400).json({ error: 'workspace_id and peer_id required' });
    // peer_id is spliced into the PostgREST `or` filter below, so it must be a
    // bare uuid: a value such as `x),sender_id.neq.x,and(sender_id.eq.x` would
    // otherwise widen the filter to every conversation in the workspace.
    if (!z.string().uuid().safeParse(peerId).success) return res.status(400).json({ error: 'invalid peer_id' });
    const auth = await authorizeMember(req, res, config, workspaceId);
    if (!auth) return;
    if (await areHiddenFromEachOther(config, workspaceId, auth.userId, peerId)) {
      return res.status(404).json({ error: 'Peer is not a workspace member' });
    }

    const before = parseThreadBefore(req.query.before, req.query.before_id);
    if (before === 'invalid') return res.status(400).json({ error: 'invalid_before' });
    const limit = Math.min(Math.max(Math.trunc(Number(req.query.limit)) || 200, 1), 500);
    const sb = getServiceClient(config);
    const { data, error } = await readWithColumnFallback(
      (columns) => {
        const pair = sb
          .from('team_messages')
          .select(columns)
          .eq('workspace_id', workspaceId)
          .or(
            `and(sender_id.eq.${auth.userId},recipient_id.eq.${peerId}),` +
            `and(sender_id.eq.${peerId},recipient_id.eq.${auth.userId})`,
          );
        // One more than the page: whether anything is before it.
        return (before ? beforeRow(pair, before.createdAt, before.id) : pair)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .limit(limit + 1);
      },
      MESSAGE_COLUMNS,
      MESSAGE_COLUMNS_BEFORE_294,
      ['call_session_id'],
    );
    if (error) return res.status(500).json({ error: (error as { message?: string }).message || 'Internal error' });

    const read = (data ?? []) as TeamMessageRow[];
    const rows = read.slice(0, limit).reverse();
    const older = read.length > rows.length ? { before: rows[0].created_at, before_id: rows[0].id } : null;
    const [atts, calls] = await Promise.all([
      hydrateAttachments(sb, workspaceId, rows.map((m) => m.attachment_id).filter(Boolean)),
      teamCallChatViews(sb, workspaceId, rows),
    ]);
    // `call_session_id` stays in the server: the line's call is `call`.
    const messages = rows.map(({ call_session_id: _callSessionId, ...m }) => ({
      ...m,
      attachment: m.attachment_id ? atts.get(String(m.attachment_id)) ?? null : null,
      call: calls.get(m.id) ?? null,
    }));
    return res.json({ ok: true, messages, older, me: auth.userId });
  } catch (err) {
    console.error('[team-chat thread] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══ POST /api/team-chat/messages ══════════════════════════════════
// The other member's id is read as the database writes it (lower case): it is
// compared as text with the session's id and the hidden pairs, and published.
const sendSchema = z.object({
  workspace_id: z.string().uuid(),
  recipient_id: z.string().uuid().toLowerCase(),
  body: z.string().trim().max(5000).default(''),
  attachment_id: z.string().uuid().nullable().optional(),
  /** An earlier message between the same two operators that this one answers. */
  reply_to_id: z.string().uuid().nullable().optional(),
  /** One id per message, the same on every try (the rule of routes/conversations.ts). */
  client_message_id: z.string().min(8).max(64).optional(),
}).refine((v) => v.body.length > 0 || !!v.attachment_id, {
  message: 'body or attachment_id required',
});

/**
 * The row id of a message its client named. Of this sender, recipient and
 * workspace, so nobody else's name for a message leads to the same row.
 */
function sentMessageId(workspaceId: string, senderId: string, recipientId: string, clientMessageId: string): string {
  const b = crypto.createHash('sha256')
    .update(JSON.stringify(['team-message', workspaceId, senderId, recipientId, clientMessageId]))
    .digest()
    .subarray(0, 16);
  b[6] = (b[6] & 0x0f) | 0x80; // version 8: an id of our own making (RFC 9562)
  b[8] = (b[8] & 0x3f) | 0x80;
  const hex = b.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

teamChatRouter.post('/messages', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = sendSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten().fieldErrors });
    }
    const { workspace_id, recipient_id, body } = parsed.data;
    const attachmentId = parsed.data.attachment_id ?? null;
    const auth = await authorizeMember(req, res, config, workspace_id);
    if (!auth) return;
    if (recipient_id === auth.userId) return res.status(400).json({ error: 'Cannot message yourself' });

    const sb = getServiceClient(config);
    const { data: peerIsMember, error: peerErr } = await sb.rpc('is_workspace_member', {
      _workspace_id: workspace_id,
      _user_id: recipient_id,
    });
    if (peerErr) return res.status(500).json({ error: 'Membership check failed' });
    if (!peerIsMember || await areHiddenFromEachOther(config, workspace_id, auth.userId, recipient_id)) {
      return res.status(404).json({ error: 'Recipient is not a workspace member' });
    }

    // The attachment must belong to this workspace, be uploaded by THIS
    // operator and not already be bound to a visitor conversation.
    let attachment = null;
    if (attachmentId) {
      const { data: attRow } = await sb
        .from('conversation_attachments')
        .select('id, workspace_id, conversation_id, uploaded_by_type, uploaded_by_id, status, file_name, mime_type, size_bytes')
        .eq('id', attachmentId)
        .maybeSingle();
      if (!attRow || attRow.workspace_id !== workspace_id) {
        return res.status(404).json({ error: 'Attachment not found' });
      }
      if (attRow.conversation_id) return res.status(409).json({ error: 'Attachment already bound' });
      if (attRow.uploaded_by_type !== 'agent' || attRow.uploaded_by_id !== auth.userId) {
        return res.status(403).json({ error: 'Forbidden' });
      }
      if (attRow.status !== 'uploaded' && attRow.status !== 'attached') {
        return res.status(409).json({ error: 'Attachment not uploaded' });
      }
      attachment = {
        id: attRow.id,
        file_name: attRow.file_name,
        mime_type: attRow.mime_type,
        size_bytes: attRow.size_bytes,
        kind: attachmentKind(String(attRow.mime_type || '')),
      };
    }

    // A reply may only quote a message of this same conversation between the two.
    let replyTo: string | null = null;
    if (parsed.data.reply_to_id) {
      const { data: quoted } = await sb
        .from('team_messages')
        .select('id, sender_id, recipient_id')
        .eq('id', parsed.data.reply_to_id)
        .eq('workspace_id', workspace_id)
        .maybeSingle();
      const pair = new Set([auth.userId, recipient_id]);
      if (!quoted || !pair.has(quoted.sender_id) || !pair.has(quoted.recipient_id)) {
        return res.status(400).json({ error: 'reply_to_not_in_thread' });
      }
      replyTo = quoted.id;
    }

    // Exactly these columns: a line of a call (`call_session_id`) is the
    // server's to write, never a member's (the schema above drops any other key).
    const clientMessageId = parsed.data.client_message_id;
    const id = clientMessageId ? sentMessageId(workspace_id, auth.userId, recipient_id, clientMessageId) : null;
    const { data: inserted, error } = await sb
      .from('team_messages')
      .insert({
        ...(id ? { id } : {}),
        workspace_id, sender_id: auth.userId, recipient_id, body, attachment_id: attachmentId, reply_to_id: replyTo,
      })
      .select(MESSAGE_COLUMNS_BEFORE_294)
      .single();
    if (id && (error as { code?: string } | null)?.code === '23505') {
      // The first try had arrived: answered as it was, and told to nobody twice.
      const { data: sent } = await sb
        .from('team_messages')
        .select(MESSAGE_COLUMNS_BEFORE_294)
        .eq('id', id)
        .eq('workspace_id', workspace_id)
        .eq('sender_id', auth.userId)
        .eq('recipient_id', recipient_id)
        .maybeSingle();
      if (sent) {
        const atts = await hydrateAttachments(sb, workspace_id, sent.attachment_id ? [sent.attachment_id] : []);
        return res.json({
          ok: true,
          message: { ...sent, attachment: atts.get(String(sent.attachment_id)) ?? null, call: null },
        });
      }
    }
    if (error || !inserted) return res.status(500).json({ error: error?.message || 'Insert failed' });

    if (attachmentId) {
      await sb.from('conversation_attachments')
        .update({ status: 'attached' })
        .eq('id', attachmentId);
    }

    void publishTeamEvent(config, [recipient_id, auth.userId], {
      kind: 'team_message',
      workspace_id,
      message_id: inserted.id,
      sender_id: auth.userId,
      recipient_id,
    });
    void notifyTeamMessage(config, {
      workspaceId: workspace_id,
      senderId: auth.userId,
      recipientId: recipient_id,
      messageId: inserted.id,
      text: body,
      hasAttachment: !!attachmentId,
    });

    return res.json({ ok: true, message: { ...inserted, attachment, call: null } });
  } catch (err) {
    console.error('[team-chat send] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══ POST /api/team-chat/read ══════════════════════════════════════
const readSchema = z.object({
  workspace_id: z.string().uuid(),
  peer_id: z.string().uuid().toLowerCase(),
});

teamChatRouter.post('/read', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = readSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'Invalid payload' });
    const auth = await authorizeMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;

    const sb = getServiceClient(config);
    const { error } = await sb
      .from('team_messages')
      .update({ read_at: new Date().toISOString() })
      .eq('workspace_id', parsed.data.workspace_id)
      .eq('recipient_id', auth.userId)
      .eq('sender_id', parsed.data.peer_id)
      .is('read_at', null);
    if (error) return res.status(500).json({ error: error.message });
    void publishTeamEvent(config, [auth.userId], {
      kind: 'team_read',
      workspace_id: parsed.data.workspace_id,
      peer_id: parsed.data.peer_id,
    });
    return res.json({ ok: true });
  } catch (err) {
    console.error('[team-chat read] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

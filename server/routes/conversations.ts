/**
 * Conversations API — backend-mediated agent reply send.
 *
 * Flow (POST /api/conversations/send-message):
 *   1. Verify the caller is an authenticated workspace member.
 *   2. Insert into conversation_messages.
 *   3. Bump conversations.updated_at.
 *   4. Publish a `message` event to the Centrifugo conversation channel
 *      (ws:<workspace_id>:conv:<conversation_id>) so the visitor widget
 *      receives the agent reply live without polling/refresh.
 *   5. Return the inserted row + a `realtime` flag indicating whether the
 *      live publish actually went out (so the inbox UI can show a hint).
 *
 * Auth model:
 *   • Bearer = Supabase user access token (same as src/lib/realtime-admin-api.ts).
 *   • We resolve the user, then verify membership via is_workspace_member RPC.
 *   • All DB writes go through the service-role client — RLS is enforced
 *     at the route layer, not via the user's JWT (matches the admin pattern
 *     already used by /api/realtime/admin and /api/admin).
 */

import { Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { databaseSettings } from '../db/pool.js';
import { getClientIp } from '../utils/clientIp.js';
import {
  publishConversationEvent,
  buildMessageEnvelope,
  publishOperatorEvent,
  type OperatorEventPayload,
} from '../services/realtime/publish.js';
import {
  attachUploadedFileToMessage,
  enrichMessagesWithAttachments,
  isUnsentUpload,
} from './widgetAttachments.js';
import {
  recordConversationEvent,
  recordAuditAndEvent,
} from '../services/conversationEvents.js';
import { isActionActive } from '../services/observability/autoActionsCache.js';
import { FLOW_SUMMARY_KIND } from '../../shared/widgetFlows.js';
import { isBotProvider } from '../../shared/channels/botProviders.js';
import { isTelegramMenuEventsVisible } from '../services/channels/telegram/settings.js';
import { emitLog } from '../services/observability/metrics.js';
import { markHumanTakeover } from '../services/ai-agent/handoffState.js';
import { resolveWorkspaceAgentLogoUrl } from '../services/ai-agent/settings.js';
import { maybeCreateLearningCandidateFromOperatorReply } from '../services/ai-agent/learning/candidates.js';
import { markSpam, unmarkSpam } from '../services/spam/state.js';
import { enforceMaxConversationsLimit } from '../services/billing/conversationLimit.js';
import { chatAttachmentPaths, eachLimited } from '../services/billing/locks/retention.js';
import { deleteFile } from '../services/storage/index.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { authorizeInboxAccess, holdsInboxSeat, supervisesInbox } from '../lib/inboxAccess.js';
import { keyPage, readRows, readRowsByKey, ROWS_PAGE } from '../lib/pagedRows.js';
import {
  announceManualAssignment,
  checkAssignmentTarget,
  compareAndAssign,
  mayReassign,
  publishAssigneeChange,
  takeOverConversation,
} from '../services/conversationAssignment.js';
import { continueConversationThread, endConversationThread } from '../services/conversationLifecycle.js';
import { clearEndOfConversation, reopenForOperator } from '../services/conversationReopen.js';
import { withdrawInvitationsOfConversations } from '../services/calls/invitations.js';
import { findLiveVisitorConversation, resolveVisitorConversationScope, type LiveVisitorConversation, type VisitorConversationScope } from '../services/widget/visitorConversations.js';
import {
  dropReplyJoin,
  introduceOperatorBeforeReply,
  lockConversationReplies,
  publishReplyJoin,
  separateJoinFromReply,
  type ReplyJoinRow,
} from '../services/operatorReplyJoin.js';
import { patchConversationMetadata } from '../services/conversationMetadata.js';
import { operatorCloseMarkers } from '../../shared/inactivityClose.js';
import { readVisitorLastRead } from '../services/visitorReadReceipts.js';
import { channelOutboundStop, channelStoppedBody, dispatchOutboundIfChannelConversation } from '../services/channels/outbound.js';
import { dispatchOutboundFileIfChannelConversation, FILE_NOT_SENT } from '../services/channels/mediaOutbound.js';
import { sanitizeClientMessageMetadata } from '../services/channels/clientMessageMetadata.js';
import { formRequestFor } from '../services/widget/forms/request.js';
import { couponMessageFor } from '../services/widget/shop/couponMessage.js';
import { isIntegrationOff } from '../services/channels/integrations.js';
import { cancelWorkspaceChatReplies } from '../services/channels/jobs.js';

import { applyPostSendAction } from '../services/conversationPostSend.js';
import { recordConversationClosed } from '../services/conversationClosedNotice.js';
import { isActionableCustomerTurn, isQualifiedCustomerFacingAnswer, type NeedsReplyMessage } from '../services/needsReply.js';
import {
  REACTIONS_MIGRATION_REQUIRED,
  publishMessageReactions,
  readMessageReactions,
  readMessagesReactions,
  setMessageReaction,
  workspaceShowsReactions,
  type ConversationReactions,
} from '../services/messageReactions.js';
import { isWidgetChannel, normalizeReactionEmoji, reactableByOperator, reactionEmojiToTakeBack } from '../../shared/messageReactions.js';

/** The public-safe attachment shape a message is enriched with. No URLs. */
type MessageAttachment = {
  id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: string;
};
import { createStorageUrlResolver, hydrateUserAvatars, hydrateContactAvatars } from '../services/storage/urlResolver.js';
import { publicOperatorIdentity } from '../services/widget/senderIdentity.js';
import { publishVisitorSeen } from '../services/widget/visitorSeen.js';
import { isChannelMenuEvent, loadInboxUnread, publishConversationSeen } from '../services/inboxUnread.js';
import { noteReplyForVisitor } from '../services/visitorReplyEmail.js';
import { wakeVisitorWidget } from '../services/widget/visitorWake.js';
import {
  changedAfter,
  deltaLowerBound,
  isChangedAfter,
  inThreadOrder,
  nextSyncCursor,
  parseSyncCursor,
  SYNC_DELTA_MAX,
} from '../services/messageSync.js';
import { isConversationId, parseConversationIds } from '../services/conversationIds.js';
import { recordOperatorActivity } from '../services/widget/operatorActivity.js';
import { isLoginAsUserRequest } from '../services/auth/requestSession.js';
import { queueTranscript } from '../services/notificationEmail/producers.js';
import { operatorLocale } from '../services/operatorLocale.js';
import { attachmentPreviewKind } from '../services/attachmentPreviewKind.js';
import { readListSummaries } from '../services/conversationListSummaries.js';
import { conversationTickets } from '../services/widget/tickets/inbox.js';
import { missingFileFields, operatorSystemText, withOperatorSystemBody, withoutPlaceholderNames } from '../services/operatorSystemText.js';
import { readMessagesTranslations } from '../services/translation/read.js';
import { bindReplay, bindToMessage, releaseReservation, reserveForSend, writeWasRefused } from '../services/translation/send.js';
import { translationFeature } from '../services/translation/settings.js';
import { AI_MESSAGE_TRANSLATION_KEY } from '../../shared/messageTranslation.js';
import { translationView } from '../services/translation/store.js';
import { coalesce } from '../lib/inflight.js';
import { beforeRow, parseThreadBefore } from '../lib/threadCursor.js';
import { onSupportConversationChanged, onTeamReply } from '../services/platformSupport/service.js';
import {
  CONTACT_LOCK_COLUMNS,
  contactRowForPanel,
  conversationLockedBody,
  conversationLockedNow,
  conversationRetentionDays,
  isConversationLocked,
  resolveContactChatLocks,
} from '../services/contactChatLocks.js';


export const conversationsRouter = Router();

const ALLOWED_STATUSES = ['open', 'pending', 'resolved', 'closed'] as const;
const ALLOWED_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

/** 409: the file a reply names cannot be sent (any more); the operator attaches it again. */
const ATTACHMENT_UNAVAILABLE = {
  error: 'This file can no longer be sent. Attach it again.',
  code: 'attachment_unavailable',
} as const;

const sendMessageSchema = z.object({
  conversation_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
  body: z.string().max(50_000).optional().default(''),
  metadata: z.record(z.unknown()).optional(),
  attachment_id: z.string().uuid().nullable().optional(),
  /** Split Send: status transition applied AFTER a successful send. */
  post_send_action: z.enum(['none', 'wait_for_customer', 'resolve']).optional().default('none'),
  /**
   * Server-side idempotency key generated by the composer. A double-click or a
   * network retry replays the SAME key, so the duplicate is collapsed instead
   * of producing a second message + a second provider delivery.
   */
  client_message_id: z.string().min(8).max(64).optional(),
  /** The message this one answers, from the same conversation (shown as a quote). */
  reply_to_message_id: z.string().uuid().nullable().optional(),
  /**
   * The stored translation this reply is (routes/ai-agent/translation.ts):
   * `body` is its text, what the visitor reads. Never translated here; without
   * the field a send is an ordinary one.
   */
  translation: z.object({ id: z.string().uuid() }).optional(),
  /** A form for the visitor to fill in (docs/visitor-widget/P3A.md §4.6), instead of a text and a file. */
  form_id: z.string().uuid().optional(),
  /** One of the workspace's coupons (docs/visitor-widget/P4.md §4.6), alone as well. */
  coupon_id: z.string().uuid().optional(),
}).refine(
  d => (d.body && d.body.trim().length > 0) || !!d.attachment_id || !!d.form_id || !!d.coupon_id,
  { message: 'body or attachment_id required' }
).refine(
  d => !d.form_id || !(d.body.trim() || d.attachment_id || d.translation),
  { message: 'a form is sent alone', path: ['form_id'] }
).refine(
  d => !d.coupon_id || !(d.body.trim() || d.attachment_id || d.translation || d.form_id),
  { message: 'a coupon is sent alone', path: ['coupon_id'] }
).refine(
  d => !d.translation || !!d.client_message_id,
  { message: 'client_message_id required with translation', path: ['client_message_id'] }
);



/**
 * Schema for starting a proactive conversation from the Visitors page.
 * The operator targets a visitor_session; we either reuse the most-recent
 * open conversation tied to that session, or create a new one.
 */
const startFromVisitorSchema = z.object({
  workspace_id: z.string().uuid(),
  visitor_session_id: z.string().uuid(),
});

/**
 * Authenticate the request as a workspace member who may use the Inbox.
 * Returns { userId } on success, sends 401/403 on failure (403
 * `inbox_not_allowed` for a staff role without an Inbox: every route here is
 * the Inbox's; server/lib/inboxAccess.ts). Delegates to the central
 * first-party session helper (server/lib/workspaceAuth.ts).
 */
async function authorizeWorkspaceMember(
  req,
  res,
  _config: ServerConfig,
  workspaceId: string,
): Promise<{ userId: string; isAdmin: boolean; role: string | null } | null> {
  const auth = await authorizeInboxAccess(req, res, workspaceId);
  if (!auth) return null;
  return { userId: auth.userId, isAdmin: auth.isAdmin, role: auth.role };
}

/**
 * Plan lock (phase 4): a chat whose last activity is older than the plan's
 * data_retention_days cannot be read, answered, changed, claimed or taken
 * over. Writes the 403 and returns true when the caller must stop. Fail open:
 * an unreadable lock state never refuses anything.
 */
async function refuseLockedConversation(
  res,
  config: ServerConfig,
  workspaceId: string,
  conv: { created_at?: string | null; updated_at?: string | null },
): Promise<boolean> {
  const { locked, state } = await conversationLockedNow(config, workspaceId, conv);
  if (!locked) return false;
  res.status(403).json(conversationLockedBody(state));
  return true;
}

/**
 * An operator makes an unassigned conversation theirs without asking — the
 * first reply to it (send-message, method first_reply) or reaching out to
 * its visitor (start-from-visitor, method manual): only while nobody has it
 * (one conditional write, so of two operators replying at once exactly one
 * gets it), on the timeline (`assigned`) and in every inbox — the colleagues'
 * lists drop it. A pre-chat wait (`metadata.routing_pending`,
 * chatRoutingPrechat.ts) ends with it: the flag is cleared (`routing_pending_at`
 * stays: a conversation is held for the form once; a metadata patch, so
 * `updated_at` moves with it, once), or it would read "routing still owed"
 * for good (the inactivity close before migration 287; the AI's freshness
 * check). Never throws.
 */
async function claimUnassigned(
  config: ServerConfig,
  a: { workspaceId: string; conversationId: string; actorId: string; method: string; source?: string },
): Promise<boolean> {
  try {
    const { data } = await getServiceClient(config)
      .from('conversations')
      .update({ assigned_to: a.actorId })
      .eq('id', a.conversationId)
      .eq('workspace_id', a.workspaceId)
      .is('assigned_to', null)
      .select('id, updated_at, routing_pending:metadata->>routing_pending');
    if (!Array.isArray(data) || data.length === 0) return false;
    if ((data[0] as { routing_pending?: string | null }).routing_pending === 'true') {
      await patchConversationMetadata(config, a.conversationId, { routing_pending: false }, a.workspaceId);
    }
    void recordAuditAndEvent(config, {
      workspaceId: a.workspaceId,
      conversationId: a.conversationId,
      actorType: 'agent',
      actorId: a.actorId,
      eventType: 'assigned',
      auditAction: 'conversation.assigned',
      oldValue: { assigned_to: null },
      newValue: { assigned_to: a.actorId },
      payload: { from: null, to: a.actorId, method: a.method, ...(a.source ? { source: a.source } : {}) },
    });
    publishAssigneeChange(config, {
      workspaceId: a.workspaceId,
      conversationId: a.conversationId,
      actorId: a.actorId,
      from: null,
      to: a.actorId,
      updatedAt: (data[0] as { updated_at?: string }).updated_at,
    });
    void onSupportConversationChanged(config, { workspaceId: a.workspaceId, conversationId: a.conversationId });
    return true;
  } catch (err) {
    console.warn('[conversations/send-message] claim on first reply failed:', err?.message || err);
    return false;
  }
}

/**
 * POST /api/conversations/:conversationId/take-over
 *
 * Inbox-owned human takeover. Intentionally lives here (and NOT only under
 * /api/ai-agent) so an operator can always grab a conversation even when the
 * AI Agent module is off at platform level or missing from the workspace
 * plan — otherwise an AI-managed thread could never be handed back to a human.
 */
const inboxTakeOverSchema = z.object({
  workspaceId: z.string().uuid(),
  assign_to_me: z.boolean().optional().default(true),
});
conversationsRouter.post('/:conversationId/take-over', async (req, res) => {
  const config = serverConfigOf(req);
  const conversationId = String(req.params.conversationId || '');
  const parsed = inboxTakeOverSchema.safeParse(req.body);
  if (!conversationId || !parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspaceId, assign_to_me } = parsed.data;

  const sb = getServiceClient(config);
  const { data: conv } = await sb
    .from('conversations')
    .select('id, workspace_id, assigned_to, created_at, updated_at, ai_state:metadata->>ai_state')
    .eq('id', conversationId)
    .maybeSingle();
  if (!conv || conv.workspace_id !== workspaceId) {
    return res.status(404).json({ error: 'conversation_not_found' });
  }
  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;
  if (await refuseLockedConversation(res, config, workspaceId, conv)) return;

  // Taking it is atomic (R-10): only while nobody has it, else 409
  // `already_assigned` with the holder and the AI left as it is
  // (takeOverConversation).
  const taken = await takeOverConversation(config, {
    workspaceId,
    conversationId,
    actorId: auth.userId,
    assignToMe: assign_to_me,
    assignedTo: conv.assigned_to ?? null,
    previousAiState: conv.ai_state ?? null,
  });
  if ('heldBy' in taken) return res.status(409).json({ error: 'already_assigned', assigned_to: taken.heldBy });
  if (!(await isLoginAsUserRequest(config, req))) recordOperatorActivity(workspaceId, auth.userId);
  return res.json({ ok: true });
});



/**
 * Operator typing — ephemeral realtime-only event.
 *
 * Phase 1 contract:
 *   - No DB write. The server simply publishes an ephemeral
 *     `{ type: 'typing', payload: { actor: 'agent', conversation_id, ts, name?, avatar? } }`
 *     envelope on the conversation channel using the active realtime publisher.
 *     `name` and `avatar` are the typing operator's PUBLIC identity, exactly
 *     what the visitor sees on their messages (each only when known; never
 *     an id, e-mail or role), so a template can say who is typing. The inbox
 *     ignores agent typing; the default widget reads no field of it.
 *   - On polling deployments the publish becomes a no-op and typing is silently
 *     not delivered (by design — typing is best-effort).
 *   - Caller must be an authenticated workspace member of the conversation.
 *   - Returns `{ ok, published }` so clients can throttle accordingly.
 */
const typingSchema = z.object({
  conversation_id: z.string().uuid(),
  workspace_id: z.string().uuid(),
});

/** A profile name as a typing event carries it: no control characters, trimmed, at most 80 characters (never half of one). */
function typingName(name: string): string {
  // eslint-disable-next-line no-control-regex
  const clean = name.replace(/[\u0000-\u001f\u007f-\u009f]/g, '').trim();
  return Array.from(clean).slice(0, 80).join('').trim();
}

conversationsRouter.post('/typing', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = typingSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid payload' });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;

    // Verify the conversation belongs to this workspace.
    const sb = getServiceClient(config);
    const { data: conv } = await sb
      .from('conversations')
      .select('id, workspace_id')
      .eq('id', parsed.data.conversation_id)
      .maybeSingle();
    if (!conv || conv.workspace_id !== parsed.data.workspace_id) {
      return res.status(404).json({ error: 'Conversation not found in workspace' });
    }

    // Phase 5C.1 — server-side typing suppression while the
    // disable_typing_temporarily auto-action is active. Drop without
    // touching the realtime publisher. Message send is unaffected.
    if (isActionActive('disable_typing_temporarily', parsed.data.workspace_id)) {
      emitLog(config, 'info', 'auto_action_effect_applied', {
        action_type: 'disable_typing_temporarily',
        workspace_id: parsed.data.workspace_id,
        conversation_id: parsed.data.conversation_id,
        surface: 'operator',
        ts: Date.now(),
      });
      return res.json({ ok: true, published: false, reason: 'auto_action_suppressed' });
    }

    const who = await publicOperatorIdentity(config, sb, auth.userId);
    const name = typeof who?.name === 'string' ? typingName(who.name) : '';
    const pub = await publishConversationEvent(
      config,
      parsed.data.workspace_id,
      parsed.data.conversation_id,
      {
        type: 'typing',
        payload: {
          actor: 'agent',
          conversation_id: parsed.data.conversation_id,
          ts: Date.now(),
          ...(name ? { name } : {}),
          ...(typeof who?.avatar === 'string' && who.avatar ? { avatar: who.avatar } : {}),
        },
      },
    );
    return res.json({ ok: true, published: pub.ok });
  } catch (err) {
    console.error('[conversations/typing] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

conversationsRouter.post('/send-message', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }

    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return; // response already sent

    const sb = getServiceClient(config);

    // Verify the conversation belongs to this workspace. `ai_state` rides
    // along so the takeover below is announced only when it is news; the
    // status and assignee for the reopen and the claim below.
    const { data: conv, error: convErr } = await sb
      .from('conversations')
      .select('id, workspace_id, status, assigned_to, created_at, updated_at, ai_state:metadata->>ai_state, channel:metadata->>channel')
      .eq('id', parsed.data.conversation_id)
      .maybeSingle();
    if (convErr) return res.status(500).json({ error: convErr.message });
    if (!conv || conv.workspace_id !== parsed.data.workspace_id) {
      return res.status(404).json({ error: 'Conversation not found in workspace' });
    }
    // A reply would move updated_at and so reopen a chat the plan locked.
    if (await refuseLockedConversation(res, config, conv.workspace_id, conv)) return;
    // A channel the plan stopped, or the workspace switched off, sends
    // nothing: refuse before the reply is written (the DB trigger would
    // otherwise queue it). What cannot be read stops nothing.
    const stopped = await channelOutboundStop(config, {
      workspaceId: conv.workspace_id,
      conversationId: conv.id,
      provider: (conv as { channel?: string | null }).channel ?? null,
    });
    if (stopped) return res.status(403).json(channelStoppedBody(stopped));

    // Insert message. body may be empty when only an attachment is sent.
    let messageBody = parsed.data.body || '';
    const clientMessageId = parsed.data.client_message_id ?? null;
    // Server-owned control keys (`attachments`, `channel_*`, …) are dropped
    // from client metadata: the outbound DB trigger turns `attachments` into
    // a media job whose URLs the Channels Worker fetches (SSRF). Real
    // attachments go through `attachment_id` → mediaOutbound.ts.
    const clientMetadata = sanitizeClientMessageMetadata(parsed.data.metadata);
    const baseMetadata: Record<string, unknown> = {
      ...clientMetadata,
      source: clientMetadata.source ?? 'inbox',
    };
    if (parsed.data.attachment_id) baseMetadata.attachment_id = parsed.data.attachment_id;
    if (clientMessageId) baseMetadata.client_message_id = clientMessageId;
    // A message leaves for a messenger as one job. With a file, that job is
    // made below, once the file is bound; the DB trigger would queue the text
    // alone at the insert, and the file would then never be sent.
    const heldForFile = !!parsed.data.attachment_id && isBotProvider((conv as { channel?: string | null }).channel);
    if (heldForFile) baseMetadata.channel_delivery_skip = 'true';

    const MESSAGE_COLUMNS =
      'id, conversation_id, sender_type, sender_id, body, created_at, metadata, seen_at';

    // A reply that is only a file is nothing without it: a file that cannot be
    // sent any more (its upload failed, another message carries it, it is
    // another workspace's) is refused below, before anything is written, and
    // the composer keeps the draft. (With a text, the message is kept: the
    // website's chat shows its text, a messenger's says it was not delivered.)
    // Read before the replay lookup: a file the original request already sent
    // is found there with its message.
    let fileReady = true;
    if (parsed.data.attachment_id && !messageBody.trim()) {
      const { data: file, error: fileErr } = await sb
        .from('conversation_attachments')
        .select('id, status, error_message')
        .eq('id', parsed.data.attachment_id)
        .eq('workspace_id', parsed.data.workspace_id)
        .maybeSingle();
      if (fileErr) return res.status(500).json({ error: fileErr.message });
      fileReady = !!file && isUnsentUpload(file);
    }

    /**
     * Idempotency (double-click / client retry). The partial unique index from
     * migration 070 is the real guard — this lookup only avoids a pointless
     * failing insert. A replay returns the ORIGINAL message and queues no
     * second Telegram/WhatsApp/… delivery; it only finishes the one of a file
     * whose first request stopped half-way (`heldBack` below).
     */
    let duplicate = false;
    let inserted = null;
    if (clientMessageId) {
      const { data: prior } = await sb
        .from('conversation_messages')
        .select(MESSAGE_COLUMNS)
        .eq('conversation_id', parsed.data.conversation_id)
        .filter('metadata->>client_message_id', 'eq', clientMessageId)
        .maybeSingle();
      if (prior) { inserted = prior; duplicate = true; }
    }

    if (!inserted && !fileReady) return res.status(409).json(ATTACHMENT_UNAVAILABLE);

    // A form: its words are the server's. Only the website's chat can draw one.
    if (parsed.data.form_id && !inserted) {
      if (!isWidgetChannel((conv as { channel?: string | null }).channel)) return res.status(400).json({ error: 'form_channel' });
      const form = await formRequestFor(config, sb, conv.workspace_id, parsed.data.form_id);
      if ('refused' in form) return res.status(form.refused.status).json(form.refused.body);
      messageBody = form.message.body;
      Object.assign(baseMetadata, form.message.metadata);
    }
    // A coupon: likewise, and never with its code.
    if (parsed.data.coupon_id && !inserted) {
      if (!isWidgetChannel((conv as { channel?: string | null }).channel)) return res.status(409).json({ error: 'coupon_widget_only' });
      const coupon = await couponMessageFor(config, sb, conv.workspace_id, conv.id, parsed.data.coupon_id.toLowerCase());
      if ('refused' in coupon) return res.status(coupon.refused.status).json(coupon.refused.body);
      messageBody = coupon.message.body;
      Object.assign(baseMetadata, coupon.message.metadata);
    }

    // A reply may only quote a message of the same conversation.
    let replyTo: string | null = null;
    if (parsed.data.reply_to_message_id) {
      const { data: quoted } = await sb
        .from('conversation_messages')
        .select('id')
        .eq('id', parsed.data.reply_to_message_id)
        .eq('conversation_id', parsed.data.conversation_id)
        .maybeSingle();
      if (!quoted) return res.status(400).json({ error: 'reply_to_not_in_conversation' });
      replyTo = quoted.id;
    }

    // A translated reply takes its stored translation before anything is
    // written (services/translation/send.ts): nothing goes out that is not
    // exactly what the operator saw, and no translation goes out twice. A
    // replay's message is there already: only its tie may be missing. A send
    // whose key is on a message with other words is no replay (its first answer
    // was lost, and the translation changed since): it is told, not dropped.
    const translated = parsed.data.translation && clientMessageId ? { id: parsed.data.translation.id, clientMessageId } : null;
    const otherWordsSent = () => !!translated && duplicate && (inserted as { body?: string | null } | null)?.body !== messageBody;
    const ALREADY_SENT = { error: 'translation_already_sent', code: 'translation_already_sent' };
    if (otherWordsSent()) return res.status(409).json(ALREADY_SENT);
    let translation: ReturnType<typeof translationView> | null = null;
    if (translated && !duplicate) {
      if (!isWidgetChannel((conv as { channel?: string | null }).channel)) {
        return res.status(409).json({ error: 'translation_channel_unsupported', code: 'translation_channel_unsupported' });
      }
      // Without the plan nothing translated goes out any more. (A reply that
      // was sent before is a replay: it does not come here.)
      const feature = await translationFeature(config, conv.workspace_id);
      if (feature === 'unreadable') return res.status(503).json({ error: 'translation_unavailable', code: 'translation_unavailable', retryable: true });
      if (feature === 'off') return res.status(403).json({ error: 'feature_not_available', code: 'feature_not_available', feature: AI_MESSAGE_TRANSLATION_KEY, upgrade_required: true });
      const reserved = await reserveForSend(config, {
        ...translated,
        workspaceId: conv.workspace_id,
        conversationId: conv.id,
        userId: auth.userId,
        body: messageBody,
      });
      if (reserved.ok === false) return res.status(reserved.status).json({ error: reserved.code, code: reserved.code });
      translation = translationView(reserved.row);
    }

    // The visitor reads "X joined" right before X's first message after the
    // AI (operatorReplyJoin.ts): the check, that line and the reply run
    // under the conversation's lock, so two messages sent at once write one
    // line, and the line is its own insert, strictly before the reply.
    let join: ReplyJoinRow | null = null;
    let attachmentBound = false;
    let heldBack = false;
    const releaseReplyLock = duplicate ? null : await lockConversationReplies(parsed.data.conversation_id);
    try {
      if (!duplicate) {
        join = await introduceOperatorBeforeReply(config, {
          workspaceId: parsed.data.workspace_id,
          conversationId: parsed.data.conversation_id,
          userId: auth.userId,
        });
      }
      if (!inserted) {
        const { data: row, error: insErr } = await sb
          .from('conversation_messages')
          .insert({
            conversation_id: parsed.data.conversation_id,
            body: messageBody,
            sender_type: 'agent',
            sender_id: auth.userId,
            metadata: baseMetadata,
            ...(replyTo ? { reply_to_message_id: replyTo } : {}),
          })
          .select(MESSAGE_COLUMNS)
          .single();
        if (insErr || !row) {
          // Lost the race against a concurrent replay of the same key. Or, for
          // a translated reply, only the insert's answer was lost: the message
          // is this request's own, and everything after it is still to be done.
          const raced = /duplicate key|23505/i.test(insErr?.message || '');
          const unsure = !!translated && !raced && !writeWasRefused(insErr);
          if (clientMessageId && (raced || unsure)) {
            const { data: prior } = await sb
              .from('conversation_messages')
              .select(MESSAGE_COLUMNS)
              .eq('conversation_id', parsed.data.conversation_id)
              .filter('metadata->>client_message_id', 'eq', clientMessageId)
              .maybeSingle();
            if (prior) { inserted = prior; duplicate = raced; }
          }
          if (!inserted) {
            // Not known to have failed: it keeps its key, for this send's own
            // retry; another send gets it a minute later (heldByAnother).
            if (translated && !unsure) await releaseReservation(config, translated);
            // No reply, so no line announcing it.
            if (join) await dropReplyJoin(config, join.id);
            return res.status(500).json({ error: insErr?.message || 'Insert failed' });
          }
        } else {
          inserted = row;
        }
      }
      // A replay that lost the race: the original request wrote the message
      // (and the line, if one was owed).
      if (duplicate && join) {
        await dropReplyJoin(config, join.id);
        join = null;
      }
      if (translated && otherWordsSent()) {
        await releaseReservation(config, translated);
        return res.status(409).json(ALREADY_SENT);
      }

      // Phase 2 — Bind the file the message names to it and to this conversation:
      // again for a replay, whose first request may have stopped just before.
      // Under the lock: a message taken back here was never the operator's
      // introduction for the next one.
      const heldMeta = (inserted?.metadata ?? {}) as Record<string, unknown>;
      heldBack = heldMeta.channel_delivery_skip === 'true' && !heldMeta.channel_delivery;
      const fileId = typeof heldMeta.attachment_id === 'string' ? heldMeta.attachment_id : null;
      let settled = true;
      // Nothing of a reply that waits for its file is on its way yet. Where the
      // database does not answer, the request fails: the panel gives the reply
      // back, and its next try, with the same key, goes on from here.
      const unanswered = (message: string): false => {
        if (heldForFile) throw new Error(message);
        console.warn('[conversations/send-message] could not settle the attachment on the message:', message);
        settled = false;
        return false;
      };
      if (fileId && inserted?.id) {
        attachmentBound = await attachUploadedFileToMessage(
          config,
          fileId,
          parsed.data.workspace_id,
          parsed.data.conversation_id,
          inserted.id,
        ).catch((err: Error) => unanswered(err.message));
        if (!attachmentBound) {
          console.warn('[conversations/send-message] failed to attach', fileId, 'to', inserted.id);
          if (!messageBody.trim() && !duplicate) {
            // Taken since the check above (two replies naming one file at
            // once): the message and its join line go, before anyone is told.
            const { error: dropErr } = await sb.from('conversation_messages').delete().eq('id', inserted.id);
            if (dropErr) console.warn('[conversations/send-message] could not take back the empty message:', dropErr.message);
            if (join) await dropReplyJoin(config, join.id);
            return settled
              ? res.status(409).json(ATTACHMENT_UNAVAILABLE)
              : res.status(500).json({ error: 'Internal error' });
          }
        }
        if (heldBack || (!attachmentBound && !duplicate)) {
          // The message names only a file that is its own: an id that did not
          // bind (another workspace's, already used, gone) is taken back out.
          // It is no longer held back either: its job is made next.
          const { attachment_id: _file, channel_delivery_skip: _held, ...kept } = heldMeta;
          const metadata = attachmentBound ? { ...kept, attachment_id: fileId } : kept;
          let settle = sb.from('conversation_messages').update({ metadata }).eq('id', inserted.id);
          // Once only: of two requests at once, the second must not write over
          // what the worker has said about the delivery since.
          if (heldBack) settle = settle.filter('metadata->>channel_delivery_skip', 'eq', 'true');
          const { error: metadataErr } = await settle;
          if (metadataErr) unanswered(metadataErr.message);
          else inserted = { ...inserted, metadata };
        }
      }
    } finally {
      releaseReplyLock?.();
    }
    if (translated && inserted?.id) {
      const tie = { ...translated, conversationId: conv.id, messageId: inserted.id };
      if (duplicate) await bindReplay(config, { ...tie, workspaceId: conv.workspace_id, userId: auth.userId, body: messageBody });
      else await bindToMessage(config, tie);
    }
    // Awaited, so the line reaches the visitor before the reply's publish below.
    if (join) {
      join = await separateJoinFromReply(config, join, (inserted as { created_at?: string | null } | null)?.created_at);
      await publishReplyJoin(config, parsed.data.workspace_id, join);
    }

    // A reply that was still held back stopped before what follows, too.
    const past = duplicate && !heldBack;
    const storedMeta = (inserted?.metadata ?? {}) as Record<string, unknown>;
    // Bump conversation timestamp (and reopen if needed).
    let ended = (conv as { status?: string | null }).status === 'closed';
    if (!past) {
      const { data: now } = await sb
        .from('conversations')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', parsed.data.conversation_id)
        .select('status, closed_reason:metadata->>closed_reason')
        .maybeSingle();
      // Ended while the reply was on its way, by its visitor ("End chat") or
      // the quiet period: neither knew of it. (A close by the team stands.)
      const row = now as { status?: string | null; closed_reason?: string | null } | null;
      if (row?.status === 'closed' && (row.closed_reason === 'visitor' || row.closed_reason === 'inactivity')) ended = true;
    }

    // A reply into a CLOSED conversation reopens it (I-05): a closed thread
    // is never resumed by the visitor — their answer would start a new
    // conversation, without this context and maybe with someone else. The
    // operator who writes is continuing it. (A resolved one reopens by itself
    // when the visitor answers.)
    if (!past && ended) {
      await reopenForOperator(config, {
        workspaceId: conv.workspace_id,
        conversationId: conv.id,
        actorId: auth.userId,
        messageId: inserted?.id ?? null,
        from: 'closed',
        reason: 'operator_replied',
        source: 'composer',
      });
    }

    // The first operator reply to an unassigned conversation claims it, the
    // way the apps' claim does (R-10): atomically, only while nobody has it,
    // so a colleague's list drops it at once instead of two people answering.
    // A platform admin claims only when they hold an Inbox seat in this
    // workspace (the owner answering in their own); one looking in from
    // outside claims nothing, though the visitor still reads who joined.
    if (
      !past
      && !(conv as { assigned_to?: string | null }).assigned_to
      && (!auth.isAdmin || await holdsInboxSeat(config, conv.workspace_id, auth.userId))
    ) {
      await claimUnassigned(config, {
        workspaceId: conv.workspace_id,
        conversationId: conv.id,
        actorId: auth.userId,
        method: 'first_reply',
      });
    }

    // Channel bridge: if this conversation came from a plugin channel
    // (Telegram / Bale / WhatsApp / Instagram), make the delivery intent
    // durable. No-op for widget conversations. AWAITED, because Split Send may
    // only change the status once the transport accepted the reply.
    //
    // An attachment reply takes the MEDIA path (heldForFile above). It is one
    // job however often it is asked for, so a replay asks too: the first
    // request may have stopped just before. So does one whose file did not
    // bind: it does not go without it, and the message says so.
    let dispatch: { accepted: boolean; result: string };
    if (duplicate && (!heldForFile || storedMeta.channel_delivery)) {
      dispatch = { accepted: storedMeta.channel_delivery !== 'failed', result: 'already_enqueued' };
    } else if (heldForFile) {
      dispatch = await dispatchOutboundFileIfChannelConversation(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        messageId: inserted.id,
        attachmentId: typeof storedMeta.attachment_id === 'string' ? storedMeta.attachment_id : parsed.data.attachment_id,
        caption: messageBody,
        req,
      });
      // The message says so already; the panel that sent it hears it here.
      if (!dispatch.accepted) {
        inserted = { ...inserted, metadata: { ...inserted.metadata, channel_delivery: 'failed', channel_delivery_error: FILE_NOT_SENT } };
      }
    } else {
      dispatch = await dispatchOutboundIfChannelConversation(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        messageId: inserted.id,
        body: messageBody,
      });
    }




    // Enrich envelope with public-safe attachment metadata so the visitor
    // widget renders the file via its proxy route. Same shape as visitor flow.
    const [enriched] = await enrichMessagesWithAttachments(
      config, parsed.data.workspace_id, [inserted]
    );

    // Operator identity must travel WITH the realtime envelope — otherwise the
    // visitor sees the reply instantly but with a blank avatar until a reload
    // hits /poll or /history (which enrich the sender server-side).
    let senderProfile: { name: string | null; avatar: string | null } | null = null;
    if (auth.userId) {
      try {
        const { data: prof } = await sb
          .from('profiles')
          .select('id, full_name, avatar_storage_key')
          .eq('id', auth.userId)
          .maybeSingle();
        if (prof) {
          // The realtime envelope carries a DERIVED link, exactly like the
          // REST enrichment below — an event payload must never republish a
          // provider-pinned URL that a row no longer holds.
          senderProfile = {
            name: prof.full_name || null,
            avatar: await createStorageUrlResolver(config).user(auth.userId, prof.avatar_storage_key),
          };
        }
      } catch { /* avatar is cosmetic — never block the send */ }
    }

    // Publish to realtime — fire-and-forget semantics. A replayed request must
    // not emit a second message envelope — unless it is the one that made the
    // delivery: the first request stopped before it told anybody.
    const told = heldForFile ? dispatch.result === 'already_enqueued' : duplicate;
    const pub = told
      ? { ok: false, reason: 'duplicate_request' as string | null }
      : await publishConversationEvent(
          config,
          parsed.data.workspace_id,
          parsed.data.conversation_id,
          buildMessageEnvelope({
            ...(enriched as Parameters<typeof buildMessageEnvelope>[0]),
            sender_id: auth.userId ?? null,
            sender_name: senderProfile?.name ?? null,
            sender_avatar: senderProfile?.avatar ?? null,
          }),
        );
    // A visitor whose widget is not listening yet (another page, or never
    // opened: Visitors → Start chat) hears of it through the loader.
    if (!told) void wakeVisitorWidget(config, parsed.data.workspace_id, parsed.data.conversation_id);
    // One who has left the site is mailed that there is a reply, if they have
    // not seen it five minutes from now (services/visitorReplyEmail.ts).
    if (!told) {
      void noteReplyForVisitor(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        channel: (conv as { channel?: string | null }).channel ?? null,
      });
    }


    // Platform support: when this conversation is an operator's support
    // thread, the reply reaches them on their own channel, as a push and —
    // for a ticket — by email. One primary-key read for any other thread.
    if (!told && inserted?.id) {
      void onTeamReply(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        messageId: inserted.id,
        body: messageBody,
        hasAttachment: attachmentBound,
        senderName: senderProfile?.name ?? null,
      });
    }

    // Phase 3 — record attachment_added event (timeline-only) when applicable.
    if (!told && attachmentBound) {
      void recordConversationEvent(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        eventType: 'attachment_added',
        actorType: 'agent',
        actorId: auth.userId,
        payload: {
          message_id: inserted.id,
          attachment_id: parsed.data.attachment_id,
        },
      });
    }

    // AI Agent — explicit human takeover marker. Once an operator replies,
    // the conversation leaves the Automated inbox and the AI must back off
    // (in `auto_reply_until_human_joins` and, by default, also in
    // `auto_reply_always` via pause_auto_reply_after_human_reply=true).
    void markHumanTakeover(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      operatorId: auth.userId,
      reason: 'operator_replied',
      previousAiState: conv.ai_state ?? null,
    }).catch((e) =>
      console.warn('[conversations/send-message] markHumanTakeover failed:', e?.message),
    );

    // AI Agent — learning candidate v1. Pair this operator reply with the
    // visitor's last question if the AI recently bailed out. Best-effort.
    // Not of a translated reply: the pair would be in two languages.
    if (!told && !translated && inserted?.id && (parsed.data.body || '').trim().length > 0) {
      void maybeCreateLearningCandidateFromOperatorReply(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: parsed.data.conversation_id,
        operatorMessageId: inserted.id,
        operatorMessageBody: parsed.data.body || '',
        operatorId: auth.userId,
      }).catch((e) =>
        console.warn('[conversations/send-message] learning candidate hook failed:', e?.message),
      );
    }

    // Whoever answers is at work, whichever app they use: routing counts them
    // as active. ("Seen" does not: an open chat marks it by itself.)
    if (!(await isLoginAsUserRequest(config, req))) recordOperatorActivity(parsed.data.workspace_id, auth.userId);

    // Split Send — optional status transition, applied ONLY now that the
    // message really exists AND the transport accepted it. Shared by every
    // channel (widget / Telegram / Bale / WhatsApp / Instagram) because they
    // all send through this route. The transition itself is decided inside the
    // DB (row lock + "no newer customer message" guard).
    const postSend = await applyPostSendAction(config, {
      action: parsed.data.post_send_action,
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      actorId: auth.userId,
      messageId: inserted.id,
      deliveryAccepted: dispatch.accepted,
      ipAddress: getClientIp(req),
    });


    return res.json({
      ok: true,
      // The operator's own words behind a translated reply: for this answer
      // only, never in the event above.
      message: translation ? { ...enriched, translation } : enriched,
      duplicate,
      // The text was sent and its file was not (it can no longer be sent).
      ...(!duplicate && parsed.data.attachment_id && !attachmentBound ? { attachment_unavailable: true } : {}),
      delivery: { accepted: dispatch.accepted, result: dispatch.result },
      realtime: { published: pub.ok, reason: pub.reason ?? null },
      post_send: {
        action: parsed.data.post_send_action,
        changed: postSend.changed,
        status: postSend.status ?? null,
        reason: postSend.reason ?? null,
        blocked: postSend.blocked ?? null,
      },
    });


  } catch (err) {
    console.error('[conversations/send-message] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/conversations/start-from-visitor
//
// Operator-initiated outreach from the Visitors page. Given a visitor
// session, returns the visitor's live conversation or creates a fresh one
// tied to that session + its contact (if any). Idempotent for repeated
// clicks: the live conversation is reused.
// ═══════════════════════════════════════════════════════════════════
conversationsRouter.post('/start-from-visitor', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = startFromVisitorSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;

    const sb = getServiceClient(config);

    // Verify the visitor session belongs to this workspace.
    const { data: session, error: sessErr } = await sb
      .from('visitor_sessions')
      .select('id, workspace_id, contact_id, visitor_id')
      .eq('id', parsed.data.visitor_session_id)
      .eq('workspace_id', parsed.data.workspace_id)
      .maybeSingle();
    if (sessErr) return res.status(500).json({ error: sessErr.message });
    if (!session) return res.status(404).json({ error: 'Visitor session not found' });

    // The visitor's live conversation (open, pending or resolved: one
    // current conversation per visitor, 2026-10-24) is the one the operator
    // writes in, never a second one beside it (which also keeps repeated
    // clicks from spawning duplicates). The visitor is who the widget lists
    // (services/widget/visitorConversations.ts): every session of their
    // visitor id and the contact that carries it, so a conversation they
    // started in an earlier visit counts too. Without a live one, an
    // unanswered greeting of theirs (an older widget's intro row) is reused
    // rather than doubled.
    const scope: VisitorConversationScope = session.visitor_id
      ? await resolveVisitorConversationScope(sb, parsed.data.workspace_id, String(session.visitor_id))
      : { visitorId: '', sessionIds: [], contactId: null };
    if (!scope.sessionIds.includes(String(session.id))) scope.sessionIds.push(String(session.id));
    let live = await findLiveVisitorConversation(sb, parsed.data.workspace_id, scope)
      ?? await findLiveVisitorConversation(sb, parsed.data.workspace_id, scope, { includeUnansweredGreeting: true });
    // A chat the plan locked (no activity within its data_retention_days) is
    // not continued: reaching out would move its updated_at and so unlock
    // what the plan hides, which every operator write refuses (403
    // conversation_locked). The outreach starts a new conversation instead,
    // as it did for a resolved one before 2026-10-24 (the visitor's newest
    // live one, so the widget makes it current). Not a 403: the web panel
    // and the apps open whatever id this answers, and a refusal would leave
    // the operator no way to reach a returning visitor at all.
    let setAside: string | null = null;
    if (live && (await conversationLockedNow(config, parsed.data.workspace_id, { id: live.id, updated_at: live.updatedAt })).locked) {
      setAside = live.id;
      live = null;
    }

    // The operator reaching out is who the visitor's answer goes to (R-29):
    // a conversation they start is theirs, and so is the visitor's live one
    // when nobody has it yet (taken atomically, as a claim), or when it was
    // resolved (its operator's thread is over).
    const owner = auth.isAdmin ? null : auth.userId;
    const continueWith = async (existing: LiveVisitorConversation) => {
      const workspaceId = parsed.data.workspace_id;
      // Resolved is only out of the Inbox: reaching out continues it, so it
      // is open again, in the operator's lists (reopenForOperator). Whether
      // the visitor's answer looks at who has it again is decided below,
      // once that is known.
      const reopened = existing.status === 'resolved' && await reopenForOperator(config, {
        workspaceId,
        conversationId: existing.id,
        actorId: auth.userId,
        messageId: null,
        from: 'resolved',
        reason: 'visitor_outreach',
        source: 'visitor_outreach',
        continueThread: false,
      });
      let holder = existing.assignedTo;
      let claimed = false;
      let taken = false;
      if (owner && !holder) {
        claimed = await claimUnassigned(config, {
          workspaceId,
          conversationId: existing.id,
          actorId: owner,
          method: 'manual',
          source: 'visitor_outreach',
        });
        if (claimed) holder = owner;
      } else if (owner && holder !== owner && reopened) {
        // A resolve leaves its operator on the conversation, but their thread
        // is over: the one reaching out is who the visitor's answer goes to,
        // as the new conversation this outreach made before was theirs. Only
        // while it is still with whoever had it (compare-and-set), told as a
        // hand-made assignment (the timeline, the Inbox's transfer line, both
        // operators' lists).
        const moved = await compareAndAssign(config, { workspaceId, conversationId: existing.id, from: holder, to: owner });
        taken = 'row' in moved;
        if ('row' in moved) {
          void announceManualAssignment(config, {
            workspaceId,
            conversationId: existing.id,
            actorId: owner,
            from: holder,
            to: owner,
            // The takeover below names them.
            aiState: null,
            source: 'visitor_outreach',
            ipAddress: getClientIp(req),
            stamp: String(moved.row.updated_at ?? Date.now()),
          });
          publishAssigneeChange(config, { workspaceId, conversationId: existing.id, actorId: owner, from: holder, to: owner, updatedAt: moved.row.updated_at });
          void onSupportConversationChanged(config, { workspaceId, conversationId: existing.id });
          holder = owner;
        } else if ('conflict' in moved) {
          holder = moved.assignedTo;
        }
      }
      // Reopened and now the operator's who reaches out: theirs to continue,
      // so the visitor's answer does not re-examine who has it. With anyone
      // else on it (a platform admin reaching out without a seat, a colleague
      // who got there first), routing's thread-end stamp stays, and the
      // visitor's answer looks at that holder again
      // (chatRouting.ts keepsReopenedConversation).
      const continues = reopened && !!holder && holder === owner;
      if (continues) await continueConversationThread(config, { workspaceId, conversationId: existing.id });
      // A thread the AI held is the operator's now, as POST /:id/claim
      // makes it: out of the AI's lane, the AI stops. A reopened one is its
      // operator's to continue, as an operator's reopen (PATCH) makes it:
      // the resolve reset the AI's state, and the AI must not answer over
      // them (one taken from its operator names who has it now).
      const aiState = existing.aiState;
      if (holder && ((claimed && aiState === 'ai_managed') || (continues && (taken || aiState !== 'human_active')))) {
        await markHumanTakeover(config, {
          workspaceId: parsed.data.workspace_id,
          conversationId: existing.id,
          operatorId: holder,
          reason: 'assignment',
          previousAiState: aiState,
        }).catch(() => undefined);
      }
      return res.json({ ok: true, conversation_id: existing.id, created: false });
    };
    if (live) return await continueWith(live);

    // Phase 5 — enforce max_conversations only on the actual creation
    // branch. Reuse of the visitor's live conversation above does not
    // count. workspace_id is already verified via authorizeWorkspaceMember.
    {
      const ok = await enforceMaxConversationsLimit(req, res, parsed.data.workspace_id);
      if (!ok) return;
    }

    // Create a new conversation. We do NOT seed a message — the operator
    // composes their first message in the inbox, which routes through the
    // existing /send-message endpoint (carrying realtime publish, attachments,
    // and timeline events for free).
    //
    // Match-or-create under the visitor's lock, the one their own first
    // message takes (routes/widget.ts): of two operators reaching out at once,
    // or one while the visitor writes, the second continues the conversation
    // the first made. Matched by the session only: the contact also carries
    // other channels' threads. A chat set aside above is still the session's,
    // so what is matched then is the conversation made in its place.
    const inPlaceOf = setAside ? `outreach_after:${setAside}` : null;
    const { data: ensured, error: createErr } = await sb.rpc('ensure_active_conversation', {
      p_workspace_id: parsed.data.workspace_id,
      p_lock_key: session.visitor_id ? `visitor:${session.visitor_id}` : `session:${session.id}`,
      p_match_thread_key: inPlaceOf,
      p_match_session_id: setAside ? null : session.id,
      p_contact_id: session.contact_id ?? null,
      p_visitor_session_id: session.id,
      p_metadata: inPlaceOf ? { channel_thread_key: inPlaceOf } : {},
    });
    const made = (Array.isArray(ensured) ? ensured[0] : ensured) as { id?: string; created?: boolean } | null | undefined;
    if (createErr || !made?.id) {
      return res.status(500).json({ error: createErr?.message || 'Create failed' });
    }
    if (!made.created) {
      const raced = await findLiveVisitorConversation(sb, parsed.data.workspace_id, scope, { includeUnansweredGreeting: true });
      return raced ? await continueWith(raced) : res.json({ ok: true, conversation_id: made.id, created: false });
    }
    if (owner) {
      await claimUnassigned(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId: made.id,
        actorId: owner,
        method: 'manual',
        source: 'visitor_outreach',
      });
    }

    // Timeline event so the inbox shows where this conversation came from.
    void recordConversationEvent(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId: made.id,
      eventType: 'conversation_started',
      actorType: 'agent',
      actorId: auth.userId,
      payload: {
        source: 'visitor_outreach',
        visitor_session_id: parsed.data.visitor_session_id,
        visitor_id: session.visitor_id,
      },
    });

    return res.json({ ok: true, conversation_id: made.id, created: true });
  } catch (err) {
    console.error('[conversations/start-from-visitor] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// Phase 3 — PATCH /api/conversations/:id
// Editable fields: status, priority, assigned_to, tags
// Each change records a normalized conversation_events row + audit_log.
// We intentionally do NOT add a new realtime envelope type — the
// 'message'|'typing'|'seen' contract stays untouched. Inbox refreshes
// via React Query invalidation on the success response. Widget is unaffected.
//
// An assignee change (services/conversationAssignment.ts): supervisors move
// anyone's conversation, everyone else takes an unassigned one or hands on /
// gives back their own (403 `not_allowed`); the new assignee must be the
// caller or a member who receives chats (400 `invalid_target`,
// `assignee_seat_locked`); it applies only while the conversation is still
// with whoever the caller saw — `expected_assigned_to` when sent, else the
// holder this request read — or 409 `assignment_changed` with the holder now.
// ═══════════════════════════════════════════════════════════════════
const patchConversationSchema = z.object({
  workspace_id: z.string().uuid(),
  status: z.enum(ALLOWED_STATUSES).optional(),
  priority: z.enum(ALLOWED_PRIORITIES).optional(),
  assigned_to: z.string().uuid().nullable().optional(),
  /** With `assigned_to`: the assignee the panel showed (null = nobody). */
  expected_assigned_to: z.string().uuid().nullable().optional(),
  tags: boundedArray(z.string().min(1).max(50), 20).optional(),
}).refine(
  d => d.status !== undefined || d.priority !== undefined
    || d.assigned_to !== undefined || d.tags !== undefined,
  { message: 'No editable field provided' }
);

conversationsRouter.patch('/:id', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = patchConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({
        error: 'Invalid payload',
        details: parsed.error.flatten().fieldErrors,
      });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;

    const sb = getServiceClient(config);
    const conversationId = req.params.id;

    // Load current row to verify workspace ownership AND compute the diff.
    const { data: before, error: loadErr } = await sb
      .from('conversations')
      .select('id, workspace_id, status, priority, assigned_to, tags, ai_state, created_at, updated_at, closed_reason:metadata->>closed_reason, closed_at:metadata->>closed_at')
      .eq('id', conversationId)
      .maybeSingle();
    if (loadErr) return res.status(500).json({ error: loadErr.message });
    if (!before || before.workspace_id !== parsed.data.workspace_id) {
      return res.status(404).json({ error: 'Conversation not found in workspace' });
    }
    if (await refuseLockedConversation(res, config, before.workspace_id, before)) return;
    // Its visitor ended it ("End chat", migration 465): it is reopened, or stays
    // ended. "Resolve", pressed at the same moment, would put it back among the
    // live ones, to end a second time with a second question for a rating.
    if (before.status === 'closed' && before.closed_reason === 'visitor' && parsed.data.status !== 'open') parsed.data.status = undefined;

    const heldBy: string | null = before.assigned_to ?? null;
    const assignTo: string | null | undefined = parsed.data.assigned_to;
    // The panel acted on an assignee that is not the conversation's any more.
    if (assignTo !== undefined && parsed.data.expected_assigned_to !== undefined
        && (parsed.data.expected_assigned_to ?? null) !== heldBy) {
      return res.status(409).json({ error: 'assignment_changed', assigned_to: heldBy });
    }
    const assignmentChanges = assignTo !== undefined && (assignTo ?? null) !== heldBy;
    if (assignmentChanges) {
      if (!mayReassign(auth, heldBy, assignTo ?? null)) {
        return res.status(403).json({ error: 'not_allowed' });
      }
      if (assignTo) {
        const target = await checkAssignmentTarget(config, parsed.data.workspace_id, auth.userId, assignTo);
        if (target.ok === false) return res.status(target.status).json(target.body);
      }
    }

    // Build the update set. Tags are normalized (trim, dedupe, lowercase).
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (parsed.data.status !== undefined) update.status = parsed.data.status;
    if (parsed.data.priority !== undefined) update.priority = parsed.data.priority;
    let normalizedTags: string[] | undefined;
    if (parsed.data.tags !== undefined) {
      const seen = new Set<string>();
      normalizedTags = [];
      for (const raw of parsed.data.tags) {
        const tag = String(raw).trim().toLowerCase();
        if (!tag || seen.has(tag)) continue;
        seen.add(tag);
        normalizedTags.push(tag);
      }
      update.tags = normalizedTags;
    }

    // A new status is about the conversation as this request read it. One that
    // ended since, by its visitor or the quiet period, stays as that end left
    // it (status, markers, timeline, closed line); only the other fields of the
    // request are written.
    const save = async (unlessEnded: boolean): ReturnType<typeof compareAndAssign> => {
      if (assignmentChanges) {
        // One conditional write: the other fields land only with the assignee.
        return compareAndAssign(config, {
          workspaceId: parsed.data.workspace_id,
          conversationId,
          from: heldBy,
          to: assignTo ?? null,
          extra: update,
          unlessEnded,
        });
      }
      let write = sb.from('conversations').update(update).eq('id', conversationId);
      if (unlessEnded) write = write.neq('status', 'closed');
      const { data, error: updErr } = await write
        .select('id, workspace_id, status, priority, assigned_to, tags, updated_at')
        .maybeSingle();
      if (updErr) return { error: updErr.message || 'Update failed' };
      if (data) return { row: data };
      return unlessEnded ? { conflict: true, assignedTo: heldBy, ended: true } : { error: 'Update failed' };
    };
    let saved = await save(parsed.data.status !== undefined && before.status !== 'closed');
    if ('conflict' in saved && saved.ended) {
      before.status = 'closed';
      parsed.data.status = undefined;
      delete update.status;
      saved = await save(false);
    }
    if ('conflict' in saved) return res.status(409).json({ error: 'assignment_changed', assigned_to: saved.assignedTo });
    if ('error' in saved) return res.status(500).json({ error: saved.error });
    const after = saved.row as { id: string; workspace_id: string; status: string; priority: string; assigned_to: string | null; tags: string[] | null; updated_at: string };

    // ─── Record events + audit per changed field ───
    const ip = getClientIp(req);

    const eventBase = {
      workspaceId: parsed.data.workspace_id,
      conversationId,
      actorType: 'agent' as const,
      actorId: auth.userId,
      ipAddress: ip,
    };

    // Build a single `conversation_updated` payload describing every field
    // that actually changed. Used for the realtime `event` envelope below.
    const changes: Record<string, { from: unknown; to: unknown } | { added: string[]; removed: string[] }> = {};
    let statusEvType: 'status_changed' | 'resolved' | 'reopened' | null = null;

    if (parsed.data.status !== undefined && before.status !== parsed.data.status) {
      const wasResolved = before.status === 'resolved' || before.status === 'closed';
      const nowResolved = parsed.data.status === 'resolved' || parsed.data.status === 'closed';
      statusEvType = 'status_changed';
      if (!wasResolved && nowResolved) statusEvType = 'resolved';
      else if (wasResolved && !nowResolved) statusEvType = 'reopened';
      changes.status = { from: before.status, to: parsed.data.status };
      void recordAuditAndEvent(config, {
        ...eventBase,
        eventType: statusEvType,
        auditAction: 'conversation.status_changed',
        oldValue: { status: before.status },
        newValue: { status: parsed.data.status },
        // Machine-readable reason so an operator reopen is never confused
        // with the automatic `customer_replied` resume.
        payload: {
          from: before.status,
          to: parsed.data.status,
          reason:
            parsed.data.status === 'open' && before.status !== 'open'
              ? 'manually_reopened'
              : 'manual_status_change',
          source: 'operator_status_change',
        },

      });
      // Resolved or closed: the thread is over, and the next one starts
      // afresh (the AI may answer it; its operator is looked at again when
      // the visitor writes — R-17). Reopened by the operator: theirs to
      // continue. A resolved one closed later is stamped again: its end for
      // the visitor is the close (GET /api/widget/conversations `endedAt`).
      if (statusEvType === 'resolved' || (parsed.data.status === 'closed' && before.status === 'resolved')) {
        await endConversationThread(config, { workspaceId: parsed.data.workspace_id, conversationId });
        // An open call invitation ends with it; a call that runs goes on.
        void withdrawInvitationsOfConversations(config, parsed.data.workspace_id, [conversationId]);
      }
      // The close markers (shared/inactivityClose.ts), read only while the
      // conversation is closed: a close by the operator is theirs (the
      // reports count it as such), and any move out of `closed` clears the
      // close it was in, so a later close is never read as an earlier one.
      if (parsed.data.status === 'closed') {
        await patchConversationMetadata(config, conversationId, operatorCloseMarkers(new Date().toISOString(), String(before.status)), parsed.data.workspace_id);
      } else if (before.status === 'closed' || statusEvType === 'reopened') {
        await clearEndOfConversation(config, {
          workspaceId: parsed.data.workspace_id,
          conversationId,
          closedAt: (before as { closed_at?: string | null }).closed_at ?? null,
          from: String(before.status),
          continues: statusEvType === 'reopened',
        });
      }
      if (statusEvType === 'reopened') {
        // Its operator continues it: a person has it, so the AI (whose state
        // the resolve reset) does not answer over them, and it stays in
        // their lists rather than the AI's.
        if (after.assigned_to) {
          await markHumanTakeover(config, {
            workspaceId: parsed.data.workspace_id,
            conversationId,
            operatorId: after.assigned_to,
            reason: 'assignment',
            previousAiState: (before as { ai_state?: string | null }).ai_state ?? null,
          }).catch(() => undefined);
        }
      }
    }

    if (parsed.data.priority !== undefined && before.priority !== parsed.data.priority) {
      changes.priority = { from: before.priority, to: parsed.data.priority };
      void recordAuditAndEvent(config, {
        ...eventBase,
        eventType: 'priority_changed',
        auditAction: 'conversation.priority_changed',
        oldValue: { priority: before.priority },
        newValue: { priority: parsed.data.priority },
        payload: { from: before.priority, to: parsed.data.priority },
      });
    }

    if (assignmentChanges) {
      changes.assigned_to = { from: heldBy, to: assignTo ?? null };
      // The timeline, the new operator's phone, the AI letting go of a
      // thread it held (R-06), the thread's notice, and — handed back to
      // nobody — routing again in every mode (R-20; the queue in manual).
      await announceManualAssignment(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId,
        actorId: auth.userId,
        from: heldBy,
        to: assignTo ?? null,
        aiState: (before as { ai_state?: string | null }).ai_state ?? null,
        ipAddress: ip,
        stamp: String(after.updated_at ?? Date.now()),
      });
    }

    if (normalizedTags !== undefined) {
      const beforeTags = new Set<string>((before.tags as string[] | null) ?? []);
      const afterTags = new Set<string>(normalizedTags);
      const added = [...afterTags].filter(t => !beforeTags.has(t));
      const removed = [...beforeTags].filter(t => !afterTags.has(t));
      if (added.length || removed.length) {
        changes.tags = { added, removed };
      }
      for (const tag of added) {
        void recordConversationEvent(config, {
          ...eventBase,
          eventType: 'tag_added',
          payload: { tag },
        });
      }
      for (const tag of removed) {
        void recordConversationEvent(config, {
          ...eventBase,
          eventType: 'tag_removed',
          payload: { tag },
        });
      }
    }

    // ─── Realtime push (Phase 5) ───
    // Operator-only `event` envelope (tags, assignee ids): the workspace
    // inbox channel only, never the conversation channel the visitor's
    // widget listens on. Best-effort, non-blocking.
    if (Object.keys(changes).length > 0) {
      const kind: OperatorEventPayload['kind'] =
        statusEvType === 'resolved' ? 'conversation_resolved'
        : statusEvType === 'reopened' ? 'conversation_reopened'
        : 'conversation_updated';
      void publishOperatorEvent(config, {
        kind,
        conversation_id: conversationId,
        workspace_id: parsed.data.workspace_id,
        actor_id: auth.userId,
        changes,
        updated_at: after.updated_at,
      });

      // A resolved conversation is the one moment a transcript is worth
      // sending: it is finished, so the mail is a record rather than a
      // snapshot of something still moving. Queued, never sent inline —
      // nobody resolving a conversation should wait on an SMTP round trip —
      // and a no-op while the platform has the type switched off.
      if (statusEvType === 'resolved') {
        void queueTranscript(config, {
          conversationId,
          workspaceId: parsed.data.workspace_id,
          actorId: auth.userId,
        }).catch((err: unknown) => {
          console.error('[conversations PATCH] transcript queue failed:', err);
        });
      }
      // The visitor's «X closed the conversation» line (and its rating
      // card), for a widget conversation whose template draws it: only when
      // it is closed, from any status (a resolved one too). A resolve is the
      // operator's alone and draws nothing (owner, 2026-10-24). Never throws,
      // never awaited.
      if (parsed.data.status === 'closed' && before.status !== 'closed') {
        void recordConversationClosed(config, {
          workspaceId: parsed.data.workspace_id,
          conversationId,
          actorId: auth.userId,
          status: 'closed',
        });
      }
    }

    // A platform-support conversation: the operator's chat shows it ended,
    // reopened or taken by somebody.
    if ((parsed.data.status !== undefined && parsed.data.status !== before.status) || assignmentChanges) {
      void onSupportConversationChanged(config, { workspaceId: parsed.data.workspace_id, conversationId });
    }

    return res.json({ ok: true, conversation: after });
  } catch (err) {
    console.error('[conversations PATCH] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/conversations/:id/claim
// Taking an unassigned conversation: the first operator to claim it owns
// it — the apps' claim and the web Inbox's "take" (R-10: the web used a
// plain read-then-write, so two operators taking it at once both "won").
// Atomic via public.claim_conversation(), a compare-and-set, so two
// operators racing can never both succeed: the other gets 409
// `already_assigned` with the holder. Claiming one you hold already is a
// 200. A thread the AI held becomes the claimer's (human takeover).
// ═══════════════════════════════════════════════════════════════════
const claimConversationSchema = z.object({
  workspace_id: z.string().uuid(),
});

conversationsRouter.post('/:id/claim', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = claimConversationSchema.safeParse(req.body);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid payload', details: parsed.error.flatten().fieldErrors });
    }
    const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
    if (!auth) return;

    const sb = getServiceClient(config);
    const conversationId = req.params.id;
    const { data: before } = await sb
      .from('conversations')
      .select('id, workspace_id, assigned_to, ai_state, created_at, updated_at, routing_pending:metadata->>routing_pending')
      .eq('id', conversationId)
      .maybeSingle();
    if (!before || before.workspace_id !== parsed.data.workspace_id) {
      return res.status(404).json({ error: 'Conversation not found in workspace' });
    }
    if (await refuseLockedConversation(res, config, before.workspace_id, before)) return;

    const { claimConversationManually } = await import('../services/chatRouting.js');
    const result = await claimConversationManually(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId,
      userId: auth.userId,
    });

    if (!result.claimed) {
      return res.status(409).json({
        error: 'already_assigned',
        assigned_to: result.assignedTo,
      });
    }
    if (!(await isLoginAsUserRequest(config, req))) recordOperatorActivity(parsed.data.workspace_id, auth.userId);
    if (result.alreadyHeld) return res.json({ ok: true, assigned_to: auth.userId });
    // Taken during a pre-chat wait: the wait ends with it, as with the first
    // reply's claim (claimUnassigned). The flag was read before the claim;
    // only routing clears it otherwise, and clearing it twice is harmless.
    if ((before as { routing_pending?: string | null }).routing_pending === 'true') {
      await patchConversationMetadata(config, conversationId, { routing_pending: false }, parsed.data.workspace_id);
    }

    void recordAuditAndEvent(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId,
      actorType: 'agent',
      actorId: auth.userId,
      eventType: 'assigned',
      auditAction: 'conversation.claimed',
      oldValue: { assigned_to: before.assigned_to },
      newValue: { assigned_to: auth.userId },
      payload: { from: before.assigned_to, to: auth.userId, method: 'manual_claim' },
    });
    if ((before as { ai_state?: string | null }).ai_state === 'ai_managed') {
      void markHumanTakeover(config, {
        workspaceId: parsed.data.workspace_id,
        conversationId,
        operatorId: auth.userId,
        reason: 'assignment',
        previousAiState: 'ai_managed',
      }).catch(() => undefined);
    }
    void onSupportConversationChanged(config, { workspaceId: parsed.data.workspace_id, conversationId });

    return res.json({ ok: true, assigned_to: auth.userId });
  } catch (err) {
    console.error('[conversations claim] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /api/conversations/:id/transfer — hand a conversation on (R-21).
//
// Body { workspace_id, user_id? | department_id? (exactly one),
// expected_assigned_to? } → 200 { ok, conversation } (the list's shape) |
// 400 invalid_target (not exactly one target; a non-member, a suspended
// member, staff, a department that is unknown, off or takes no chats) /
// assignee_seat_locked | 403 not_allowed | 404 conversation_not_found | 409
// assignment_changed { assigned_to } (somebody moved it since the panel read
// it, or meanwhile).
//
//   to an operator  as the PATCH's assignee change (permissions, target,
//                   atomic, the Inbox's transfer line, the new operator's
//                   phone, the AI letting go);
//   to a department the conversation leaves its operator (atomically), takes
//                   the department, and is routed inside it now — the
//                   department's available operators only (never the whole
//                   team or the owner fallback: nobody there = it waits for
//                   them, `routing_department_only` until the thread ends or
//                   someone moves it to a person); in manual mode it waits
//                   in the queue — whatever the AI would do (a person was
//                   asked for). Whoever held it is not offered it again for
//                   this chat. The Inbox reads "X transferred this
//                   conversation to <department>" (internal); the visitor
//                   reads who joined when that operator first writes.
// Supervisors move anyone's conversation; everyone else only their own (or
// takes an unassigned one themselves).
// ═══════════════════════════════════════════════════════════════════
const transferSchema = z.object({
  workspace_id: z.string().uuid(),
  user_id: z.string().uuid().optional(),
  department_id: z.string().uuid().optional(),
  expected_assigned_to: z.string().uuid().nullable().optional(),
}).refine((d) => !!d.user_id !== !!d.department_id, { message: 'exactly one of user_id, department_id' });

conversationsRouter.post('/:id/transfer', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const conversationId = String(req.params.id || '');
    const parsed = transferSchema.safeParse(req.body ?? {});
    if (!isConversationId(conversationId) || !parsed.success) {
      return res.status(400).json({ error: 'invalid_target' });
    }
    const workspaceId = parsed.data.workspace_id;
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const { data: before } = await sb
      .from('conversations')
      .select('id, workspace_id, status, assigned_to, ai_state, metadata, created_at, updated_at')
      .eq('id', conversationId)
      .maybeSingle();
    if (!before || before.workspace_id !== workspaceId) return res.status(404).json({ error: 'conversation_not_found' });
    if (await refuseLockedConversation(res, config, workspaceId, before)) return;

    const heldBy: string | null = before.assigned_to ?? null;
    if (parsed.data.expected_assigned_to !== undefined && (parsed.data.expected_assigned_to ?? null) !== heldBy) {
      return res.status(409).json({ error: 'assignment_changed', assigned_to: heldBy });
    }
    const ip = getClientIp(req);
    const respond = async () => {
      const listed = await listConversationRows(config, auth, {
        workspaceId, queue: 'any', needsHuman: false, canSeeAllAssignments: true, ids: [conversationId.toLowerCase()],
      });
      return res.json({ ok: true, conversation: listed.rows[0] ?? null });
    };

    // ─── To an operator ───
    if (parsed.data.user_id) {
      const to = parsed.data.user_id;
      if (to === heldBy) return await respond();
      if (!mayReassign(auth, heldBy, to)) return res.status(403).json({ error: 'not_allowed' });
      const target = await checkAssignmentTarget(config, workspaceId, auth.userId, to);
      if (target.ok === false) return res.status(target.status).json(target.body);
      const moved = await compareAndAssign(config, { workspaceId, conversationId, from: heldBy, to });
      if ('conflict' in moved) return res.status(409).json({ error: 'assignment_changed', assigned_to: moved.assignedTo });
      if ('error' in moved) return res.status(500).json({ error: moved.error });
      await announceManualAssignment(config, {
        workspaceId, conversationId, actorId: auth.userId, from: heldBy, to,
        aiState: (before as { ai_state?: string | null }).ai_state ?? null,
        source: 'transfer', ipAddress: ip, stamp: String(moved.row.updated_at ?? Date.now()),
      });
      publishAssigneeChange(config, { workspaceId, conversationId, actorId: auth.userId, from: heldBy, to, updatedAt: moved.row.updated_at });
      void onSupportConversationChanged(config, { workspaceId, conversationId });
      return await respond();
    }

    // ─── To a department ───
    const departmentId = parsed.data.department_id as string;
    if (!mayReassign(auth, heldBy, null)) return res.status(403).json({ error: 'not_allowed' });
    const { data: dept } = await sb
      .from('workspace_departments')
      .select('id, name, enabled, chat_enabled')
      .eq('workspace_id', workspaceId)
      .eq('id', departmentId)
      .maybeSingle();
    const department = dept as { id: string; name: string | null; enabled?: boolean | null; chat_enabled?: boolean | null } | null;
    if (!department || department.enabled === false || department.chat_enabled === false) {
      return res.status(400).json({ error: 'invalid_target', reason: 'department' });
    }
    if (heldBy) {
      const moved = await compareAndAssign(config, { workspaceId, conversationId, from: heldBy, to: null });
      if ('conflict' in moved) return res.status(409).json({ error: 'assignment_changed', assigned_to: moved.assignedTo });
      if ('error' in moved) return res.status(500).json({ error: moved.error });
    }
    const beforeMeta = (before.metadata || {}) as Record<string, unknown>;
    const fromDepartment = typeof beforeMeta.department_id === 'string' ? beforeMeta.department_id : null;
    await patchConversationMetadata(config, conversationId, { department_id: department.id, routing_department_only: true }, workspaceId);

    const { data: people } = await sb
      .from('profiles')
      .select('id, full_name')
      .in('id', [auth.userId, heldBy].filter((v): v is string => !!v));
    const nameOf = (id: string | null) => (id
      ? ((people || []) as Array<{ id: string; full_name?: string | null }>).find((p) => p.id === id)?.full_name || null
      : null);
    const actorName = nameOf(auth.userId);
    if (heldBy) {
      void recordAuditAndEvent(config, {
        workspaceId,
        conversationId,
        actorType: 'agent',
        actorId: auth.userId,
        ipAddress: ip,
        eventType: 'unassigned',
        auditAction: 'conversation.unassigned',
        oldValue: { assigned_to: heldBy },
        newValue: { assigned_to: null },
        payload: { from: heldBy, to: null, method: 'transfer_department', department_id: department.id },
      });
    }
    void recordConversationEvent(config, {
      workspaceId,
      conversationId,
      eventType: 'department_assigned',
      actorType: 'agent',
      actorId: auth.userId,
      payload: { department_id: department.id, department_name: department.name ?? null, from: fromDepartment, source: 'transfer' },
    });
    publishAssigneeChange(config, {
      workspaceId, conversationId, actorId: auth.userId, from: heldBy, to: null,
      extra: { department_id: { from: fromDepartment, to: department.id } },
    });
    // The Inbox's line (never the visitor's: the operator who joins is theirs).
    await sb.from('conversation_messages').insert({
      conversation_id: conversationId,
      sender_type: 'system',
      body: `${actorName || 'An operator'} transferred this conversation to ${department.name || 'a department'}`,
      metadata: {
        kind: 'conversation_transferred',
        internal: true,
        actor_id: auth.userId,
        actor_name: actorName,
        from_id: heldBy,
        from_name: nameOf(heldBy),
        to_id: null,
        to_name: department.name ?? null,
        department_id: department.id,
        department_name: department.name ?? null,
      },
    });
    const { rerouteConversation } = await import('../services/chatRouting.js');
    await rerouteConversation(config, { workspaceId, conversationId, skipUserId: heldBy, forPerson: true });
    void onSupportConversationChanged(config, { workspaceId, conversationId });
    return await respond();
  } catch (err) {
    console.error('[conversations transfer] error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ─── Spam routing ─────────────────────────────────────────────────────
// POST /api/conversations/spam       → mark spam
// POST /api/conversations/not-spam   → clear spam flag
//
// Soft routing only. Marking spam:
//   • flags the conversation (and the contact, if any, plus all their
//     other conversations) so they move to the Spam queue
//   • prevents the AI Agent from auto-replying or generating suggestions
//   • does NOT close the conversation, delete history, or block the
//     visitor — Block is a separate, deliberate action.
const spamSchema = z.object({
  workspace_id: z.string().uuid(),
  conversation_id: z.string().uuid(),
});

conversationsRouter.post('/spam', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = spamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
  if (!auth) return;
  try {
    const result = await markSpam(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      operatorId: auth.userId,
    });
    // Realtime: nudge every operator's inbox to re-fetch — the affected
    // conversation(s) move between queues (Main/Automated/NeedsHuman → Spam).
    for (const cid of result.conversation_ids) {
      void publishOperatorEvent(config, {
        kind: 'spam_changed',
        conversation_id: cid,
        workspace_id: parsed.data.workspace_id,
        actor_id: auth.userId,
        is_spam: true,
        contact_id: result.contact_id,
      });
    }
    return res.json(result);
  } catch (err) {
    if (err?.message === 'conversation_not_found') {
      return res.status(404).json({ error: 'conversation_not_found' });
    }
    console.error('[conversations spam] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// GET / — Inbox list.
//
// Replaces src/hooks/useConversations.ts's direct
// supabase.from('conversations').select('*, contacts(...)') query, which
// relied on RLS scoped to auth.uid() and silently returned nothing once
// the dashboard stopped carrying a Supabase Auth session. Reproduces the
// exact queue/status/needs-human/assigned-to-me filtering, the contact
// join, the last-message/last-visitor-message/unread-count enrichment,
// and the "unanswered AI-intro thread" exclusion from Main Inbox — all
// previously computed client-side against two direct Supabase reads.
//
// Visitor network-profile enrichment (geo/IP/device) is intentionally
// NOT duplicated here: it already goes through the authenticated
// POST /api/visitor-intel/network/batch route (see
// src/hooks/useVisitorNetwork.ts), so the frontend hook calls that
// separately after this list resolves, exactly as it does today.
// ═══════════════════════════════════════════════════════════════════
const listQuerySchema = z.object({
  workspace_id: z.string().uuid(),
  queue: z.enum(['main', 'automated', 'spam']).optional().default('main'),
  // `all`, or statuses separated by commas.
  status: z.string().max(200).refine((v) => {
    const parts = v.split(',').map((x) => x.trim()).filter(Boolean);
    return v === '' || v === 'all' || (parts.length > 0 && parts.every((x) => (ALLOWED_STATUSES as readonly string[]).includes(x)));
  }, 'Unknown status').optional(),
  needs_human: z.enum(['true', 'false']).optional(),
  assigned_to_me: z.string().uuid().optional(),
  // Assignment scope. Default 'mine': every operator — owners and admins
  // included — only sees unassigned threads plus the ones assigned to them,
  // so a transferred conversation leaves the sender's Inbox immediately.
  // 'all' is the explicit full-workspace view, allowed for privileged roles.
  scope: z.enum(['mine', 'all']).optional().default('mine'),
});

/** Conversations per page of the list (under the default DATABASE_MAX_ROWS). */
export const LIST_PAGE = 1000;

/**
 * The list a page at a time, newest activity first (updated_at, ties by id):
 * `?limit=<n>` (1 to LIST_PAGE, which is also the default) and
 * `?before=<updated_at>&before_id=<id>`, exactly as the page before gave them
 * in `older`. `older` is null once the end of the list is reached.
 */
conversationsRouter.get('/', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) {
      return res.status(400).json({ error: 'Invalid query', details: parsed.error.flatten().fieldErrors });
    }
    const { workspace_id, queue, status, assigned_to_me, scope } = parsed.data;
    const needsHuman = parsed.data.needs_human === 'true';
    const idsParsed = parseConversationIds(req.query.ids);
    if (idsParsed.ok === false) {
      return res.status(400).json({ error: 'Invalid query', details: { ids: [idsParsed.error] } });
    }
    const before = parseThreadBefore(req.query.before, req.query.before_id);
    if (before === 'invalid') return res.status(400).json({ error: 'invalid_before' });
    const limit = parseThreadLimit(req.query.limit);
    if (limit === 'invalid') return res.status(400).json({ error: 'invalid_limit' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspace_id);
    if (!auth) return;
    // Supervisors (owner, admin, team lead: shared/chatRoles.ts) keep the
    // full view ONLY when they explicitly ask for it (scope=all). Otherwise
    // their Inbox behaves like an operator's.
    const canSeeAllAssignments = supervisesInbox(auth) && scope === 'all';
    // "Assigned to me" names whose chats to list, and replaces the
    // "unassigned or mine" filter below: anyone else's id is a supervisor's
    // view of a colleague's chats, so it is refused to everyone else (the
    // panel always sends the caller's own id; the native apps never send it).
    if (assigned_to_me && assigned_to_me !== auth.userId && !supervisesInbox(auth)) {
      return res.status(403).json({ error: 'assignment_scope_not_allowed' });
    }

    const listed = await listConversationRows(config, auth, {
      workspaceId: workspace_id,
      queue,
      status,
      needsHuman,
      assignedToMe: assigned_to_me,
      canSeeAllAssignments,
      ids: idsParsed.ids,
      before: before ? { updatedAt: before.createdAt, id: before.id } : null,
      limit,
    });
    if (listed.error) return res.status(500).json({ error: listed.error });
    // The ids are echoed so a client can tell this answer from an older
    // server's, which ignores `ids` and sends the whole queue.
    return res.json(idsParsed.ids
      ? { conversations: listed.rows, ids: idsParsed.ids }
      : { conversations: listed.rows, older: listed.older });
  } catch (err) {
    console.error('[conversations list] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

type ListQueue = 'main' | 'automated' | 'spam' | 'any';

interface ListOptions {
  workspaceId: string;
  queue: ListQueue;
  status?: string;
  needsHuman: boolean;
  assignedToMe?: string;
  canSeeAllAssignments: boolean;
  /** Narrow to these conversations (`?ids=`, or one id for `GET /:id`). */
  ids: string[] | null;
  /** The page before this row: the last one of the page a client holds. */
  before?: { updatedAt: string; id: string } | null;
  /** Rows per page (LIST_PAGE without one). */
  limit?: number | null;
}

/** Where a list's next page starts, as the route hands it back. */
type ListOlder = { before: string; before_id: string } | null;

/**
 * The ids of the page, when a finished conversation's owner decides
 * who sees it (conversation_inbox_page, migration 325): the cut then falls on
 * the operator's own rows. Null when it cannot be read; the list then reads
 * its newest rows and leaves out what is not theirs, as before 325.
 */
async function readOwnInboxPage(
  sb: ReturnType<typeof getServiceClient>,
  args: {
    p_workspace_id: string; p_user_id: string; p_statuses: string[] | null; p_needs_human: boolean; p_with_ai: boolean;
    p_assigned_to: string | null; p_before: string | null; p_before_id: string | null; p_limit: number;
  },
): Promise<string[] | null> {
  const { data, error } = await sb.rpc('conversation_inbox_page', args);
  if (error) {
    if (error.code !== 'PGRST202' && error.code !== '42883') {
      console.warn('[conversations] inbox page read failed, reading the newest rows instead:', error.message);
    }
    return null;
  }
  return Array.isArray(data) ? data.map((r: { id: string }) => r.id) : null;
}

/** Whether a read came back full, so the list may go on past it. */
function pageIsFull(rows: number, asked: number): boolean {
  // The data layer returns no more rows than its own cap, whatever was asked.
  const cap = databaseSettings()?.maxRows ?? LIST_PAGE;
  return rows > 0 && rows >= (cap > 0 ? Math.min(asked, cap) : asked);
}

/**
 * The conversation list, as the Inbox reads it: the queue's rows with the
 * contact joined and the preview, unread count and needs-reply computed —
 * shared by the list route and `GET /:id`, so a row fetched by id is in
 * exactly the shape the list gives it.
 */

async function listConversationRows(
  config: ServerConfig,
  auth: { userId: string },
  opts: ListOptions,
): Promise<{ rows: Array<Record<string, unknown>>; older: ListOlder; error: string | null }> {
  const { workspaceId, queue, status, needsHuman, assignedToMe, canSeeAllAssignments } = opts;
  const onlyIds = opts.ids;
  const pageSize = opts.limit ?? LIST_PAGE;
  const sb = getServiceClient(config);
  // The plan's locks (phase 4) are read alongside the list; the contact join
  // also reads what its lock is judged by (dropped again below).
  const locksPending = resolveContactChatLocks(config, workspaceId);
  let q = sb
    .from('conversations')
    .select(`*, contacts(avatar_url, avatar_storage_key, visitor_code, ${CONTACT_LOCK_COLUMNS})`)
    .eq('workspace_id', workspaceId)
    .order('updated_at', { ascending: false })
    .order('id', { ascending: false });

  // The ids of an operator's own page, when who handled a finished
  // conversation decides it (below); the rows are read by id then.
  let ownPage: string[] | null = null;

  // A targeted read: the same query, narrowed to the rows a client named.
  if (onlyIds && onlyIds.length > 0) q = q.in('id', onlyIds);

  if (queue === 'any') {
    // By id, whichever queue it is in: no queue, status or assignment
    // narrowing — the caller already holds the id, and reading a thread's
    // messages is open to every member of its workspace.
  } else if (queue === 'automated') {
    q = q.eq('ai_state', 'ai_managed').neq('status', 'closed').is('assigned_to', null).eq('is_spam', false);
  } else if (queue === 'spam') {
    q = q.eq('is_spam', true);
  } else {
    q = q.eq('is_spam', false);
    // The Closed box (status=closed alone) lists every closed conversation,
    // the ones the AI held to the end and the timer closed included; every
    // other status keeps the AI's conversations in their own queue.
    const closedOnly = !needsHuman && String(status || '').trim() === 'closed';
    if (needsHuman) {
      q = q.eq('ai_state', 'needs_human');
    } else if (!closedOnly) {
      q = q.or('ai_state.is.null,ai_state.neq.ai_managed');
    }
    if (assignedToMe) {
      q = q.eq('assigned_to', assignedToMe);
    } else if (!canSeeAllAssignments) {
      // A claimed conversation belongs to the operator who took it: other
      // agents must not keep seeing it in their Inbox. Owners/admins and
      // team leads still get the full workspace view.
      q = q.or(`assigned_to.is.null,assigned_to.eq.${auth.userId}`);
    }
    let wanted: string[] | null = null;
    if (status && status !== 'all') {
      const parts = status.split(',').map((x) => x.trim()).filter(Boolean);
      // "Resolved" is the finished tab: resolved and closed, as the tab's
      // count (/inbox-tab-counts) and the desktop console ('resolved,closed')
      // already read it. iOS, windows-native, Electron and the web mobile
      // inbox ask for 'resolved' alone and would never list a closed one.
      wanted = parts.length === 1 && parts[0] === 'resolved' ? ['resolved', 'closed'] : parts;
      q = wanted.length > 1 ? q.in('status', wanted) : q.eq('status', wanted[0]);
    }
    // A finished conversation belongs to who handled it (the rule at the end
    // of this function). Where one can be listed, the page is cut from the
    // operator's own rows, never from everyone's.
    if (!onlyIds && !canSeeAllAssignments && (!wanted || wanted.some((s) => s === 'resolved' || s === 'closed'))) {
      ownPage = await readOwnInboxPage(sb, {
        p_workspace_id: workspaceId,
        p_user_id: auth.userId,
        p_statuses: wanted,
        p_needs_human: needsHuman,
        p_with_ai: closedOnly,
        p_assigned_to: assignedToMe ?? null,
        p_before: opts.before?.updatedAt ?? null,
        p_before_id: opts.before?.id ?? null,
        p_limit: pageSize,
      });
    }
  }
  if (ownPage) {
    if (ownPage.length === 0) return { rows: [], older: null, error: null };
    q = q.in('id', ownPage);
  } else if (!onlyIds) {
    if (opts.before) q = q.lte('updated_at', opts.before.updatedAt).or(listedBefore(opts.before.updatedAt, opts.before.id));
    q = q.limit(pageSize);
  }

  const [{ data, error }, locks] = await Promise.all([q, locksPending]);
  if (error) return { rows: [], older: null, error: error.message };
  const convos = (data || []);
  // Where the next page starts: after the last row READ, whatever the queue's
  // rules below leave out of this one.
  const last = onlyIds ? undefined : convos[convos.length - 1];
  const older: ListOlder = last?.updated_at && pageIsFull((ownPage ?? convos).length, pageSize)
    ? { before: String(last.updated_at), before_id: String(last.id) }
    : null;
  // Plan locks (phase 4). A chat past the plan's retention is listed, marked
  // `locked_by_retention`, without its preview; a contact over the plan's
  // limit is joined redacted with `locked: true` (D4: the chat stays usable,
  // the contact's details do not reach the panel).
  const retentionDays = conversationRetentionDays(locks);
  const lockedConv = new Set<string>();
  for (const c of convos) {
    const locked = isConversationLocked(locks, c);
    c.locked_by_retention = locked;
    if (locked) {
      lockedConv.add(c.id);
      c.retention_days = retentionDays;
      c.subject = null;
    }
    if (c.contacts) {
      const contact = contactRowForPanel(locks, c.contacts);
      // Read only to judge the lock: the list never carried them. The phone
      // stays, for the Inbox's search (a locked contact has none here).
      delete contact.is_spam;
      delete contact.created_at;
      c.contacts = contact;
    }
  }
  // Contact avatars: derived from the stored key for the workspace's
  // current provider, one resolution for the whole page.
  await hydrateContactAvatars(
    config,
    workspaceId,
    convos.map((c) => c.contacts).filter((ct) => ct && !ct.locked),
  );

  const ids = convos.map((c) => c.id).filter(Boolean);
  if (ids.length > 0) {
    // The department the visitor chose (routing keeps it in the metadata),
    // by id and name, on every row (R-22).
    const departmentOf = (c: Record<string, unknown>): string | null => {
      const id = (c.metadata as Record<string, unknown> | null)?.department_id;
      return typeof id === 'string' && isConversationId(id) ? id : null;
    };
    const departmentIds = Array.from(new Set(convos.map(departmentOf).filter((id): id is string => !!id)));
    const reader = operatorLocale(config, auth.userId);
    const [summaries, lastRead, tickets, { data: departments }] = await Promise.all([
      // Every row's preview, unread, needs-reply and who answered, each from
      // its own conversation (migration 303; services/conversationListSummaries.ts),
      // a system preview's `body` written in this operator's language.
      readListSummaries(sb, workspaceId, ids, reader),
      // When the visitor last read each thread in the widget (I-03).
      readVisitorLastRead(sb, ids),
      // The reference and the subject of a visitor's ticket; a locked chat's stay on the server.
      conversationTickets(sb, ids.filter((id) => !lockedConv.has(id)), reader),
      departmentIds.length
        ? sb.from('workspace_departments').select('id, name').eq('workspace_id', workspaceId).in('id', departmentIds)
        : Promise.resolve({ data: [] as Array<{ id: string; name: string | null }> }),
    ]);
    const departmentName = new Map(((departments || []) as Array<{ id: string; name: string | null }>).map((d) => [d.id, d.name ?? null]));
    for (const c of convos) {
      const departmentId = departmentOf(c);
      c.department_id = departmentId;
      c.department_name = departmentId ? (departmentName.get(departmentId) ?? null) : null;
      c.visitor_last_read_at = lastRead.get(c.id) ?? null;
      const ticket = tickets.get(c.id);
      if (ticket) c.ticket = ticket;
    }

    const { byConv, lastByConv, unreadByConv, handledBy, needsReplyByConv, waitingSinceByConv } = summaries;

    // Resolve the media kind of every attachment-only preview in one query,
    // so the Inbox list can say "sent a photo / voice message / file".
    const previewAttachmentIds = Array.from(new Set(
      Object.values(lastByConv)
        .filter((l) => l.attachment_id && !String(l.body || '').trim())
        .map((l) => l.attachment_id as string),
    ));
    if (previewAttachmentIds.length) {
      const { data: atts } = await sb
        .from('conversation_attachments')
        .select('id, mime_type')
        .eq('workspace_id', workspaceId)
        .in('id', previewAttachmentIds);
      const mimeById = new Map<string, string>(
        ((atts || [])).map((a) => [String(a.id), String(a.mime_type || '')]),
      );
      for (const last of Object.values(lastByConv)) {
        if (!last.attachment_id) continue;
        const mime = mimeById.get(last.attachment_id);
        last.attachment_kind = mime ? attachmentPreviewKind(mime) : last.attachment_kind ?? 'file';
      }
    }

    // Resolve display names for the operators whose message is the list
    // preview, so the row reads "Ali: …" instead of always "You: …".
    const agentSenderIds = Array.from(new Set(
      Object.values(lastByConv)
        .filter((l) => l.sender_type === 'agent' && l.sender_id)
        .map((l) => String(l.sender_id)),
    ));
    if (agentSenderIds.length) {
      const { data: profs } = await sb
        .from('profiles')
        .select('id, full_name, email')
        .in('id', agentSenderIds);
      const nameById = new Map<string, string>(
        ((profs || [])).map((p) => [
          String(p.id),
          String(p.full_name || String(p.email || '').split('@')[0] || ''),
        ]),
      );
      for (const last of Object.values(lastByConv)) {
        if (last.sender_type !== 'agent' || !last.sender_id) continue;
        last.sender_name = nameById.get(String(last.sender_id)) || null;
      }
    }

    for (const c of convos) {
      c.last_visitor_message = byConv[c.id] ?? null;
      c.last_message = lastByConv[c.id] ?? null;
      c.unread_count = unreadByConv[c.id] ?? 0;
      c.handled_by = handledBy[c.id] ?? [];
      // Only an `open` thread can owe the customer an answer: `pending`
      // means we are waiting for THEM, `resolved`/`closed` are done.
      c.needs_reply = c.status === 'open' && (needsReplyByConv[c.id] ?? false);
      c.waiting_since = c.needs_reply ? (waitingSinceByConv[c.id] ?? null) : null;
    }
  }

  let result = convos;
  if (queue === 'main') {
    // AI greeting threads (source='ai_agent_intro') the visitor never
    // answered are not human-actionable — exclude them from Main Inbox
    // unless a human has already touched the thread. Decided from what was
    // read, never from its absence: before migration 303 the summaries come
    // from one window for the whole list, so an older row may have none read
    // (the Closed box lists many AI rows). An inactivity close and a visitor's
    // own end recorded the answer themselves (closed_outcome, migrations 284
    // and 465), so a closed row goes by that.
    result = convos.filter((c) => {
      const meta = c?.metadata || {};
      const closedOutcome = (c.status === 'closed' && (meta.closed_reason === 'inactivity' || meta.closed_reason === 'visitor')
        && typeof meta.closed_outcome === 'string') ? meta.closed_outcome : null;
      const introOnly = meta.source === 'ai_agent_intro' && !c.last_visitor_message
        && (closedOutcome ? closedOutcome === 'no_visitor_message' : !!c.last_message);
      const humanTouched = !!c.assigned_to || c.ai_state === 'human_active'
        || (c.last_message && c.last_message.sender_type === 'agent');
      return !introOnly || humanTouched;
    });
  }

  // A finished thread belongs to whoever actually handled it. An operator
  // must not see resolved/closed threads that another operator answered,
  // even when nobody claimed them (`assigned_to` stays null on the
  // "send & resolve" path). Owners/admins/team leads keep the full view.
  if (!canSeeAllAssignments && queue !== 'any') {
    result = result.filter((c) => {
      if (c.status !== 'resolved' && c.status !== 'closed') return true;
      if (c.assigned_to && c.assigned_to !== auth.userId) return false;
      const handled: string[] = Array.isArray(c.handled_by) ? c.handled_by : [];
      if (handled.length === 0) return true; // AI/system resolved → shared
      return handled.includes(auth.userId);
    });
  }

  // A locked chat's messages were read only for the queue rules above; its
  // content stays on the server.
  for (const c of result) {
    if (!lockedConv.has(c.id)) continue;
    c.last_visitor_message = null;
    c.last_message = null;
    c.unread_count = 0;
    c.needs_reply = false;
    c.waiting_since = null;
  }

  return { rows: result, older, error: null };
}

/** The rows after (updated_at, id) in list order (newest first), as a PostgREST `or`. */
function listedBefore(updatedAt: string, id: string): string {
  return `updated_at.lt."${updatedAt}",and(updated_at.eq."${updatedAt}",id.lt.${id})`;
}

// ─── Inbox counters: one query for both counter endpoints ────────────
// conversation_inbox_counters (migration 241 / 20260930100200) returns every
// number /inbox-counts and /inbox-tab-counts report, in one pass. The
// dashboard requests both at the same moment on each realtime invalidation,
// so concurrent calls with the same arguments also share one execution. A
// database without the function yet (or any error) falls back to the
// per-counter queries below, which compute the same numbers.
type InboxCounters = {
  inbox_main: number; inbox_automated: number; inbox_needs_human: number; inbox_spam: number;
  tab_open: number; tab_pending: number; tab_resolved: number; tab_all: number;
  tab_needs_human: number; tab_automated: number;
};

async function loadInboxCounters(
  sb: ReturnType<typeof getServiceClient>,
  workspaceId: string,
  userId: string,
  seesAll: boolean,
): Promise<InboxCounters | null> {
  const { data, error } = await coalesce(`inbox_counters:${workspaceId}:${userId}:${seesAll}`, () =>
    sb.rpc('conversation_inbox_counters', {
      p_workspace_id: workspaceId,
      p_user_id: userId,
      p_sees_all: seesAll,
    }),
  );
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row) {
    if (error && error.code !== 'PGRST202') {
      console.warn('[conversations] inbox counters query failed, using per-counter fallback:', error.message);
    }
    return null;
  }
  const n = (v: unknown) => Number(v ?? 0) || 0;
  return {
    inbox_main: n(row.inbox_main), inbox_automated: n(row.inbox_automated),
    inbox_needs_human: n(row.inbox_needs_human), inbox_spam: n(row.inbox_spam),
    tab_open: n(row.tab_open), tab_pending: n(row.tab_pending), tab_resolved: n(row.tab_resolved),
    tab_all: n(row.tab_all), tab_needs_human: n(row.tab_needs_human), tab_automated: n(row.tab_automated),
  };
}

// ─── Sidebar inbox counters ─────────────────────────────────────────
conversationsRouter.get('/inbox-counts', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const seesAll = supervisesInbox(auth) && String(req.query.scope || 'mine') === 'all';
    const counters = await loadInboxCounters(sb, workspaceId, auth.userId, seesAll);
    if (counters) {
      return res.json({
        main: counters.inbox_main,
        automated: counters.inbox_automated,
        needs_human: counters.inbox_needs_human,
        spam: counters.inbox_spam,
      });
    }
    const base = () => {
      const q = sb.from('conversations').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId);
      return seesAll ? q : q.or(`assigned_to.is.null,assigned_to.eq.${auth.userId}`);
    };
    const [mainRes, autoRes, needsRes, spamRes] = await Promise.all([
      base().eq('is_spam', false).neq('status', 'closed').or('ai_state.is.null,ai_state.neq.ai_managed'),
      base().eq('is_spam', false).neq('status', 'closed').eq('ai_state', 'ai_managed').is('assigned_to', null),
      base().eq('is_spam', false).neq('status', 'closed').eq('ai_state', 'needs_human'),
      base().eq('is_spam', true),
    ]);
    return res.json({
      main: mainRes.count ?? 0,
      automated: autoRes.count ?? 0,
      needs_human: needsRes.count ?? 0,
      spam: spamRes.count ?? 0,
    });
  } catch (err) {
    console.error('[conversations inbox-counts] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ─── The Inbox's unread number ──────────────────────────────────────
// How many of this operator's open conversations (nobody's or theirs) hold a
// visitor message nobody has read: the badge on Inbox in every web
// navigation and the tab title's "(n)" (services/inboxUnread.ts). Always the
// operator's own scope, also for a supervisor watching "All".
conversationsRouter.get('/unread', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;
    return res.json(await loadInboxUnread(config, { workspaceId, userId: auth.userId }));
  } catch (err) {
    console.error('[conversations unread] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ─── Per-tab counters for the Main Inbox status tabs ─────────────────
conversationsRouter.get('/inbox-tab-counts', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const seesAll = supervisesInbox(auth) && String(req.query.scope || 'mine') === 'all';
    const counters = await loadInboxCounters(sb, workspaceId, auth.userId, seesAll);
    if (counters) {
      return res.json({
        open: counters.tab_open,
        pending: counters.tab_pending,
        resolved: counters.tab_resolved,
        all: counters.tab_all,
        needs_human: counters.tab_needs_human,
        automated: counters.tab_automated,
      });
    }
    const scopeAssignment = (q) =>
      seesAll ? q : q.or(`assigned_to.is.null,assigned_to.eq.${auth.userId}`);
    const base = () =>
      scopeAssignment(sb.from('conversations').select('id', { count: 'exact', head: true })
        .eq('workspace_id', workspaceId).eq('is_spam', false).or('ai_state.is.null,ai_state.neq.ai_managed'));
    /* The AI tab lives outside `base()` scope: it counts exactly the
       ai_managed threads that base() excludes — with the list's own
       narrowing (not closed, not claimed by anyone), so the number on the
       tab is the number of rows behind it. */
    const automatedQuery = scopeAssignment(sb.from('conversations').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).eq('is_spam', false).eq('ai_state', 'ai_managed')
      .neq('status', 'closed').is('assigned_to', null));
    const [openRes, pendingRes, resolvedRes, allRes, needsRes, automatedRes] = await Promise.all([
      base().eq('status', 'open'),
      base().eq('status', 'pending'),
      base().in('status', ['resolved', 'closed']),
      base(),
      base().eq('ai_state', 'needs_human'),
      automatedQuery,
    ]);
    // Same ownership rule as the list: a finished thread another operator
    // handled is not part of this operator's Resolved tab.
    let resolvedCount = resolvedRes.count ?? 0;
    if (!seesAll && resolvedCount > 0) {
      // Not the AI's (the list's own filter): the inactivity close ends AI-only
      // conversations without touching their ai_state (migration 284).
      // Every row, paged (one read stops at DATABASE_MAX_ROWS without a
      // word, and the tab showed at most 1000).
      const { data: resolvedRows } = await readRows<{ id: string; assigned_to: string | null }>((from, to) => sb
        .from('conversations')
        .select('id, assigned_to')
        .eq('workspace_id', workspaceId)
        .eq('is_spam', false)
        .in('status', ['resolved', 'closed'])
        .or('ai_state.is.null,ai_state.neq.ai_managed')
        .or(`assigned_to.is.null,assigned_to.eq.${auth.userId}`)
        .order('id', { ascending: true })
        .range(from, to));
      const rows = resolvedRows;
      const ids = rows.map((r) => r.id);
      const handled: Record<string, Set<string>> = {};
      // Who answered in each, by the distinct (conversation, operator) pairs.
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { data: agentMsgs } = await readRows<{ id: string; conversation_id: string; sender_id: string | null }>((from, to) => sb
          .from('conversation_messages')
          .select('id, conversation_id, sender_id')
          .in('conversation_id', chunk)
          .eq('sender_type', 'agent')
          .order('id', { ascending: true })
          .range(from, to));
        for (const m of agentMsgs) {
          if (!m.sender_id) continue;
          (handled[m.conversation_id] ||= new Set<string>()).add(String(m.sender_id));
        }
      }
      resolvedCount = rows.filter((r) => {
        if (r.assigned_to && r.assigned_to !== auth.userId) return false;
        const set = handled[r.id];
        return !set || set.size === 0 || set.has(auth.userId);
      }).length;
    }
    return res.json({
      open: openRes.count ?? 0,
      pending: pendingRes.count ?? 0,
      resolved: resolvedCount,
      all: allRes.count ?? 0,
      needs_human: needsRes.count ?? 0,
      automated: automatedRes.count ?? 0,
    });

  } catch (err) {
    console.error('[conversations inbox-tab-counts] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

/**
 * GET /api/conversations/:id?workspace_id= — one conversation, in the list's
 * shape (`{ conversation }`), whichever queue it is in.
 *
 * For a native client opening a thread from a notification: it has an id and
 * no list containing it, and without this it would have to read every queue
 * to find one row. Registered after every literal GET path on this router,
 * and it passes anything that is not a UUID on, so no other route is shadowed.
 */
conversationsRouter.get('/:id', async (req, res, next) => {
  const id = String(req.params.id || '');
  if (!isConversationId(id)) return next();
  try {
    const config: ServerConfig = serverConfigOf(req);
    const workspaceId = String(req.query.workspace_id || '');
    if (!isConversationId(workspaceId)) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;
    const listed = await listConversationRows(config, auth, {
      workspaceId,
      queue: 'any',
      needsHuman: false,
      canSeeAllAssignments: true,
      ids: [id.toLowerCase()],
    });
    if (listed.error) return res.status(500).json({ error: listed.error });
    const conversation = listed.rows[0];
    if (!conversation) return res.status(404).json({ error: 'conversation_not_found' });
    return res.json({ conversation });
  } catch (err) {
    console.error('[conversation by id] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// GET /:id/messages — thread for one conversation, enriched with
// attachment metadata and sender identity (name + avatar).
//
// Replaces src/hooks/useConversations.ts's direct reads of
// conversation_messages / conversation_attachments / profiles.
// Authorization derives from the conversation's OWN workspace_id, not
// a client-supplied one — a caller cannot probe an arbitrary
// conversation id by guessing/forging a workspace_id query param.
// ═══════════════════════════════════════════════════════════════════
/** A conversation_messages row as the thread endpoint reads it (`select *`). */
interface MessageRow {
  id: string;
  conversation_id: string;
  sender_type: string;
  sender_id: string | null;
  body: string | null;
  created_at: string;
  updated_at?: string | null;
  seen_at?: string | null;
  metadata?: Record<string, unknown> | null;
  [column: string]: unknown;
}

/** Messages per full read of a thread (under the default DATABASE_MAX_ROWS). */
export const THREAD_PAGE = 1000;

export { parseThreadBefore };

/**
 * `?limit=<n>`: messages per page of a full or an older read, 1 to
 * THREAD_PAGE; without one, THREAD_PAGE (the native apps' contract: their
 * full read is the thread's newest 1000, and they keep their cache by it).
 * Null without one, 'invalid' when malformed. A delta (`?since`) ignores it.
 */
export function parseThreadLimit(raw: unknown): number | null | 'invalid' {
  if (raw === undefined) return null;
  if (typeof raw !== 'string' || !/^\d{1,4}$/.test(raw)) return 'invalid';
  const n = Number(raw);
  return n >= 1 && n <= THREAD_PAGE ? n : 'invalid';
}

conversationsRouter.get('/:id/messages', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const conversationId = req.params.id;
    const sb = getServiceClient(config);

    const { data: conv } = await sb
      .from('conversations')
      .select('id, workspace_id, created_at, updated_at, channel:metadata->>channel, channel_integration_id:metadata->>channel_integration_id')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv) return res.status(404).json({ error: 'conversation_not_found' });

    const auth = await authorizeWorkspaceMember(req, res, config, conv.workspace_id);
    if (!auth) return;
    if (await refuseLockedConversation(res, config, conv.workspace_id, conv)) return;

    // The channel the replies leave by, for the line above the composer. The
    // newest page only: an older one or a delta says nothing about it.
    const { channel: threadChannel, channel_integration_id: integrationId } = conv as { channel?: string | null; channel_integration_id?: string | null };
    const channelOffP = !req.query.before && !req.query.since && integrationId && isBotProvider(String(threadChannel ?? ''))
      ? isIntegrationOff(config, conv.workspace_id, integrationId)
      : Promise.resolve(false);

    // Reactions (a widget conversation only: no other channel has them) are
    // read for the messages this answer carries, below. `can_react` marks
    // the visitor's messages an operator may react to: only where the
    // visitor sees reactions.
    const widgetThread = isWidgetChannel((conv as { channel?: string | null }).channel);
    const reactionsShownP = widgetThread ? workspaceShowsReactions(config, conv.workspace_id) : Promise.resolve(false);
    // System rows' bodies go out in this operator's language (below).
    const readerLocaleP = operatorLocale(config, auth.userId);

    const threadRows = () => sb.from('conversation_messages').select('*').eq('conversation_id', conversationId);
    // `?since=<cursor>`: only rows created/changed since then (services/messageSync.ts).
    const since = parseSyncCursor(req.query.since);
    let syncMode: 'full' | 'delta' = 'full';
    let rows: MessageRow[] | null = null;
    if (since) {
      // Every row changed since the cursor (minus the overlap), page by page
      // in (updated_at, id) order: one read stops at DATABASE_MAX_ROWS
      // without a word, and a capped delta never got past 1000 rows changed
      // inside one overlap window (services/messageSync.ts, SYNC_DELTA_MAX).
      const lower = deltaLowerBound(since);
      const changed: MessageRow[] = [];
      let deltaError: { message?: string } | null = null;
      let overflow = false;
      for (let after: MessageRow | null = null; ;) {
        let q = threadRows();
        q = after && typeof after.updated_at === 'string'
          ? q.gte('updated_at', after.updated_at).or(changedAfter(after.updated_at, after.id))
          : q.gt('updated_at', lower);
        const { data, error } = await q
          .order('updated_at', { ascending: true })
          .order('id', { ascending: true })
          .limit(Math.min(ROWS_PAGE, SYNC_DELTA_MAX + 1 - changed.length));
        if (error) { deltaError = error; break; }
        // Strictly after the last row read (the filter says so; this holds
        // even where a data layer reads it looser), so a page always moves on.
        const prev = after;
        const page = ((data || []) as MessageRow[])
          .filter((r) => !prev || typeof prev.updated_at !== 'string' || isChangedAfter(r, prev.updated_at, prev.id));
        if (page.length === 0) break;
        changed.push(...page);
        if (changed.length > SYNC_DELTA_MAX) { overflow = true; break; }
        const last = page[page.length - 1];
        if (typeof last.updated_at !== 'string') { deltaError = { message: 'rows lack updated_at' }; break; }
        after = last;
      }
      if (deltaError) {
        // Not migrated yet (no updated_at column): answer in full rather than fail.
        console.warn('[conversations messages] delta read unavailable, full read instead:', deltaError.message);
      } else if (overflow) {
        console.warn(`[conversations messages] more than ${SYNC_DELTA_MAX} rows changed since the cursor, full read instead`);
      } else {
        rows = inThreadOrder(changed);
        syncMode = 'delta';
      }
    }
    // A full read is the NEWEST page of the thread, in thread order: one
    // read stops at DATABASE_MAX_ROWS (1000), and an oldest-first read of a
    // longer thread never showed its new messages. `?before=<created_at>`
    // (with `before_id`, the oldest row the client holds, as `older` hands
    // them back) reads the page before it; `older` is null once the start
    // of the thread is reached.
    let older: { before: string; before_id: string } | null = null;
    if (!rows) {
      const before = parseThreadBefore(req.query.before, req.query.before_id);
      if (before === 'invalid') return res.status(400).json({ error: 'invalid_before' });
      const limit = parseThreadLimit(req.query.limit);
      if (limit === 'invalid') return res.status(400).json({ error: 'invalid_limit' });
      let page = threadRows();
      if (before) page = beforeRow(page, before.createdAt, before.id);
      const { data, error } = await page
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .limit(limit ?? THREAD_PAGE);
      if (error) return res.status(500).json({ error: error.message });
      rows = ((data || []) as MessageRow[]).reverse();
      const first = rows[0];
      if (first) {
        const { data: earlier, error: earlierError } = await beforeRow(sb
          .from('conversation_messages')
          .select('id')
          .eq('conversation_id', conversationId), first.created_at, first.id)
          .limit(1);
        // A failed look is not "the start of the thread": the client may ask
        // for the page before, which answers empty with `older: null` if
        // there is none.
        if (earlierError || (earlier || []).length > 0) older = { before: first.created_at, before_id: first.id };
      }
    }
    // An older page (`before`) hands back a cursor no newer than the client's
    // own: a client paging back keeps the cursor it already has.
    const syncCursor = nextSyncCursor(rows, syncMode === 'delta' ? since : null);
    let messages = rows;

    // Super Admin can hide Telegram bot menu taps from operator threads.
    if (messages.some((m) => String(m?.metadata?.channel_menu_event ?? '') === 'true')) {
      const menuVisible = await isTelegramMenuEventsVisible(config);
      if (!menuVisible) {
        messages = messages.filter(
          (m) => String(m?.metadata?.channel_menu_event ?? '') !== 'true',
        );
      }
    }

    const ids = new Set<string>();
    const fromMeta = new Set<string>();
    for (const m of messages) {
      if (m?.id) ids.add(m.id);
      const aid = m?.metadata?.attachment_id;
      if (typeof aid === 'string') fromMeta.add(aid);
    }
    // Every reaction of exactly these messages (the page, the older page or
    // the delta), alongside the attachments and profiles reads.
    const reactionsP: Promise<ConversationReactions | null> = widgetThread && ids.size
      ? readMessagesReactions(sb, conversationId, ids, { type: 'operator', userId: auth.userId })
      : Promise.resolve(null);
    // What this member reads instead of, or behind, a message (a website
    // conversation somebody turned translation on for).
    const translationsP = widgetThread
      ? readMessagesTranslations(config, { conversationId, userId: auth.userId, messages })
      : null;
    const attMap: Record<string, MessageAttachment> = {};
    // A single inbound channel message can carry SEVERAL media parts
    // (WhatsApp album, Telegram document + caption, …) so this is a list.
    const byMsg: Record<string, MessageAttachment[]> = {};
    if (ids.size || fromMeta.size) {
      const orFilters: string[] = [];
      if (ids.size) orFilters.push(`message_id.in.(${Array.from(ids).join(',')})`);
      if (fromMeta.size) orFilters.push(`id.in.(${Array.from(fromMeta).join(',')})`);
      // Only this workspace's files: `metadata.attachment_id` is whatever id
      // the sender named, and must never describe another workspace's file.
      // Only the files a message shows (uploaded or attached; an upload in
      // progress or a failed one is not shown), page by page by id: one read
      // stops at DATABASE_MAX_ROWS without a word.
      const { data: atts, error: attsError } = await readRowsByKey<{
        id: string; file_name: string; mime_type: string; size_bytes: number; status: string; message_id: string | null; created_at: string;
      }>('id', (after, size) => keyPage(sb
        .from('conversation_attachments')
        .select('id, file_name, mime_type, size_bytes, status, message_id, created_at')
        .eq('workspace_id', conv.workspace_id)
        .in('status', ['attached', 'uploaded'])
        .or(orFilters.join(',')), 'id', after, size));
      if (attsError) console.warn('[conversations messages] attachments read failed:', attsError.message);
      for (const a of atts) {
        if (a.status !== 'attached' && a.status !== 'uploaded') continue;
        const mime = String(a.mime_type || '');
        const meta = {
          id: a.id, file_name: a.file_name, mime_type: a.mime_type, size_bytes: a.size_bytes,
          kind: mime.startsWith('image/')
            ? 'image'
            : mime.startsWith('audio/')
              ? 'audio'
              : mime.startsWith('video/')
                ? 'video'
                : 'file',
        };
        attMap[a.id] = meta;
        if (a.message_id) (byMsg[a.message_id] ||= []).push(meta);
      }
    }

    const senderIds = Array.from(new Set(
      messages.filter((m) => (m.sender_type === 'agent' || m.sender_type === 'ai') && m.sender_id).map((m) => m.sender_id),
    ));
    const senderMap: Record<string, { name: string | null; avatar: string | null }> = {};
    if (senderIds.length) {
      const { data: profiles } = await sb.from('profiles').select('id, full_name, avatar_storage_key').in('id', senderIds);
      for (const p of await hydrateUserAvatars(config, profiles || [])) {
        senderMap[p.id] = { name: p.full_name || null, avatar: p.avatar_url || null };
      }
    }

    // An AI reply has no sender_id — nobody's profile is behind it — so the
    // lookup above never gave it a face, and the operator apps drew every AI
    // bubble with none. The agent's own logo is the one the widget shows the
    // visitor; derived once per read, and only when the thread has AI turns.
    // Null when the workspace never uploaded one: the apps draw their own.
    // What a visitor chose in a guided flow is a 'bot' row the AI never said.
    const isAiTurn = (m: { sender_type?: unknown; metadata?: unknown }) => m.sender_type === 'ai'
      || (m.sender_type === 'bot' && (m.metadata as { kind?: unknown } | null)?.kind !== FLOW_SUMMARY_KIND);
    const hasAiTurns = messages.some(isAiTurn);
    const agentLogo = hasAiTurns
      ? await resolveWorkspaceAgentLogoUrl(config, conv.workspace_id).catch(() => null)
      : null;

    const [reactions, reactionsShown, readerLocale, channelOff, translations] = await Promise.all([reactionsP, reactionsShownP, readerLocaleP, channelOffP, translationsP]);
    const canReact = reactionsShown && !!reactions?.ready;

    const enriched = messages.map((m) => {
      const aid = m?.metadata?.attachment_id;
      const list: unknown[] = [];
      const seen = new Set<string>();
      if (typeof aid === 'string' && attMap[aid]) { list.push(attMap[aid]); seen.add(aid); }
      for (const a of (m.id && byMsg[m.id]) || []) {
        if (!seen.has(a.id)) { list.push(a); seen.add(a.id); }
      }
      const prof = m.sender_id ? senderMap[m.sender_id] : null;
      const reacted = m.id ? reactions?.byMessage.get(m.id) : undefined;
      const translation = m.id ? translations?.byMessage.get(m.id) : undefined;
      // A system row's stored body is English; it goes out written in this
      // operator's language for a client that prints `body` (an installed
      // native app without the kind). `metadata` keeps the stored values,
      // apart from the English stand-in names ('a colleague'), nulled.
      return {
        ...withOperatorSystemBody(m, readerLocale),
        // The customer's files that did not come: never among `attachments`,
        // which the apps would try to download.
        ...missingFileFields(m, readerLocale),
        // `attachment` kept for backwards compatibility with older clients.
        ...(list.length ? { attachment: list[0], attachments: list } : {}),
        sender_name: prof?.name ?? null,
        sender_avatar: prof?.avatar
          ?? (isAiTurn(m) ? agentLogo : null),
        // [{emoji, count, mine, visitor}] for this operator; absent without
        // any (in a ?since delta too: the message came back because its
        // reactions changed, and none means none now).
        ...(reacted && reacted.length ? { reactions: reacted } : {}),
        ...(canReact && reactableByOperator(m) ? { can_react: true } : {}),
        ...(translation ? { translation } : {}),
      };
    });


    // `sync` is new: older clients ignore it. `cursor` is null until the database has
    // `updated_at` (then the client simply keeps reading in full).
    // `older` is new too: the page before this one, null at the thread's
    // start or on a delta read. `translation_on`: only where an operator
    // turned translation on (null: that could not be read), so that a panel
    // knows it with the thread, whatever else it could not read.
    return res.json({ messages: enriched, sync: { mode: syncMode, cursor: syncCursor }, older, ...(channelOff ? { channel_disconnected: true } : {}), ...(translations && translations.on !== false ? { translation_on: translations.on } : {}) });
  } catch (err) {
    console.error('[conversations messages] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /:id/messages/:messageId/reactions — an operator's reaction to a
// visitor's message (issue #340 g2).
//
// Body { workspace_id, emoji (❤️ 👍 😂 😮 😢 🙏; taking back, also one since
// dropped from the list), on } → 200 { ok, message_id,
// reactions: [{emoji, count, mine, visitor}], at } | 400 Invalid payload /
// invalid_emoji | 401 / 403 (membership, seat lock, plan lock) | 404
// conversation_not_found / message_not_found | 409 reactions_not_shown (the
// workspace's template does not draw reactions) | 422
// reactions_unsupported_channel (Telegram, WhatsApp, …: the customer would
// never see it) / not_reactable (not the visitor's message) | 503
// migration_required. Sets or takes back this operator's reaction, either
// idempotent; a change is published (services/messageReactions.ts). Not a
// reply: nothing else about the conversation changes.
// ═══════════════════════════════════════════════════════════════════
const reactionSchema = z.object({
  workspace_id: z.string().uuid(),
  emoji: z.unknown(),
  on: z.boolean(),
});

conversationsRouter.post('/:id/messages/:messageId/reactions', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const conversationId = String(req.params.id || '');
    const messageId = String(req.params.messageId || '');
    const parsed = reactionSchema.safeParse(req.body ?? {});
    if (!parsed.success || !isConversationId(conversationId) || !isConversationId(messageId)) {
      return res.status(400).json({ error: 'Invalid payload' });
    }
    // Given: one of the list. Taken back: also one since dropped from it.
    const emoji = parsed.data.on ? normalizeReactionEmoji(parsed.data.emoji) : reactionEmojiToTakeBack(parsed.data.emoji);
    if (!emoji) return res.status(400).json({ error: 'invalid_emoji' });
    const workspaceId = parsed.data.workspace_id;

    const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
    if (!auth) return;

    const sb = getServiceClient(config);
    const { data: conv } = await sb
      .from('conversations')
      .select('id, workspace_id, created_at, updated_at, channel:metadata->>channel')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv || conv.workspace_id !== workspaceId) return res.status(404).json({ error: 'conversation_not_found' });
    if (await refuseLockedConversation(res, config, workspaceId, conv)) return;
    if (!isWidgetChannel((conv as { channel?: string | null }).channel)) {
      return res.status(422).json({ error: 'reactions_unsupported_channel' });
    }
    if (!(await workspaceShowsReactions(config, workspaceId))) return res.status(409).json({ error: 'reactions_not_shown' });

    const { data: message } = await sb
      .from('conversation_messages')
      .select('id, conversation_id, sender_type, metadata')
      .eq('id', messageId)
      .eq('conversation_id', conversationId)
      .maybeSingle();
    if (!message) return res.status(404).json({ error: 'message_not_found' });
    if (!reactableByOperator(message)) return res.status(422).json({ error: 'not_reactable' });

    const outcome = await setMessageReaction(sb, {
      workspaceId,
      conversationId,
      messageId,
      actorType: 'operator',
      actorId: auth.userId,
      emoji,
      on: parsed.data.on,
    });
    if (outcome === 'missing') return res.status(503).json(REACTIONS_MIGRATION_REQUIRED);
    // Taken before the read: a later `at` always saw every earlier write.
    const at = Date.now();
    const summary = await readMessageReactions(sb, messageId, { type: 'operator', userId: auth.userId });
    if (outcome === 'changed') {
      void publishMessageReactions(config, { workspaceId, conversationId, messageId, reactions: summary, at });
    }
    return res.json({ ok: true, message_id: messageId, reactions: summary, at });
  } catch (err) {
    console.error('[conversations reactions] error:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// POST /:id/seen — operator-side "seen" trigger.
//
// Replaces the client-side supabase.rpc('mark_conversation_seen', ...)
// call. That RPC checks is_workspace_member(workspace_id, auth.uid())
// internally — it would silently no-op (0 rows) called via service_role,
// since auth.uid() is NULL outside a Supabase Auth session. The
// membership check and monotonic update are reimplemented directly here
// against the same table/columns; behavior is identical.
// ═══════════════════════════════════════════════════════════════════
conversationsRouter.post('/:id/seen', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const conversationId = req.params.id;
    const sb = getServiceClient(config);

    const { data: conv } = await sb
      .from('conversations')
      .select('id, workspace_id')
      .eq('id', conversationId)
      .maybeSingle();
    if (!conv) return res.status(404).json({ error: 'conversation_not_found' });

    const auth = await authorizeWorkspaceMember(req, res, config, conv.workspace_id);
    if (!auth) return;

    const seenAt = new Date().toISOString();
    const { data, error } = await sb
      .from('conversation_messages')
      .update({ seen_at: seenAt })
      .eq('conversation_id', conversationId)
      .eq('sender_type', 'contact')
      .is('seen_at', null)
      .select('id');
    if (error) return res.status(500).json({ error: error.message });
    // The visitor's ticks turn "seen" live (services/widget/visitorSeen.ts).
    void publishVisitorSeen(config, conv.workspace_id, conversationId, (data || []).map((r) => r.id as string), seenAt);
    // And every operator's Inbox badge drops the chat (services/inboxUnread.ts).
    if ((data || []).length > 0) {
      void publishConversationSeen(config, { workspaceId: conv.workspace_id, conversationId, actorId: auth.userId, seenAt });
    }
    return res.json({ ok: true, count: (data || []).length });
  } catch (err) {
    console.error('[conversations seen] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

// ═══════════════════════════════════════════════════════════════════
// DELETE / — delete ALL conversations (+ their messages) in a
// workspace. Destructive workspace-wide operation, so — unlike the
// per-message/per-conversation routes above, which only require plain
// membership — this requires manage:true (owner/admin), matching the
// bar already set for other destructive workspace-wide operations
// (member removal, invitation deletion) elsewhere in this migration.
//
// In batches, until none is left: one read stops at DATABASE_MAX_ROWS (1000)
// without a word, which deleted the first 1000 and answered success. What
// goes with them:
//   - by cascade: messages, attachments' rows, reactions, ratings, reads,
//     routing state, AI guidance, transcript mails, call invitations,
//     platform support threads (callback requests and call queue entries
//     keep the row, their conversation set to null);
//   - here, having no foreign key: the private notes and the timeline;
//   - here: the channel replies still waiting to be sent (`channel_jobs`
//     pending, cancelled with `conversation_deleted`), so no worker sends a
//     message that no longer exists. One a worker already holds is left to
//     finish;
//   - here: the stored files of those attachments' rows, once the rows are
//     gone (they alone name them). They leave the workspace's storage number
//     with them. One that storage will not delete is counted in the log.
// Left as they are (logs and counters, nothing acts on them): the AI's run
// and suggestion logs, push and inbound-event logs, usage counters, and a
// pending digest's `conversation_ids` (it reads the conversations again
// when it is sent).
// One started while it runs is deleted too, if a batch still finds it.
// ═══════════════════════════════════════════════════════════════════
const deleteAllSchema = z.object({ workspace_id: z.string().uuid() });

/** Conversations per batch of the delete-all (well under DATABASE_MAX_ROWS). */
export const DELETE_ALL_BATCH = 500;

conversationsRouter.delete('/', async (req, res) => {
  try {
    const config: ServerConfig = serverConfigOf(req);
    const parsed = deleteAllSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: 'workspace_id is required' });
    const auth = await authorizeWorkspaceAccess(req, res, parsed.data.workspace_id, { manage: true });
    if (!auth) return;

    const workspaceId = parsed.data.workspace_id;
    const sb = getServiceClient(config);
    // Replies still queued for these conversations would reach the customer
    // after their messages are gone: stop them first.
    await cancelWorkspaceChatReplies(sb, workspaceId);

    let deleted = 0;
    let filesLeft = 0;
    /** The first id of the last batch of which nothing was deleted. */
    let refused: string | null = null;
    try {
      for (;;) {
        const { data: batch, error: fetchErr } = await sb
          .from('conversations')
          .select('id')
          .eq('workspace_id', workspaceId)
          .order('id', { ascending: true })
          .limit(DELETE_ALL_BATCH);
        if (fetchErr) return res.status(500).json({ error: fetchErr.message, deleted });
        const ids = (batch ?? []).map((c) => c.id as string);
        if (ids.length === 0) break;

        for (const table of ['conversation_notes', 'conversation_events'] as const) {
          const { error } = await sb.from(table).delete().eq('workspace_id', workspaceId).in('conversation_id', ids);
          if (error) return res.status(500).json({ error: error.message, deleted });
        }
        const files = [...(await chatAttachmentPaths(sb, workspaceId, ids)).values()].flat();
        // Messages and the rest go by cascade.
        const { error: convErr, count } = await sb
          .from('conversations')
          .delete({ count: 'exact' })
          .eq('workspace_id', workspaceId)
          .in('id', ids);
        if (convErr) return res.status(500).json({ error: convErr.message, deleted });
        // A batch of which nothing was left to delete: someone else deleted it
        // meanwhile, and the next read finds what is left. Read again as it
        // was, it will not go: never loop on it.
        if (count === 0) {
          if (ids[0] === refused) return res.status(500).json({ error: 'delete_made_no_progress', deleted });
          refused = ids[0];
        }
        deleted += count ?? ids.length;
        const cleared = await eachLimited(files, (path) => deleteFile(config, workspaceId, path));
        filesLeft += cleared.filter((r) => !r.success).length;
      }
    } finally {
      // Every open panel and app reads its lists again, also when it stopped
      // part way. It names no conversation: the iPhone and the Windows app
      // read that as "all of them"; Android catches up on its next sync.
      // `at` makes two of these two events.
      if (deleted > 0) {
        void publishOperatorEvent(config, {
          kind: 'conversations_deleted',
          workspace_id: workspaceId,
          conversation_id: null,
          actor_id: auth.userId,
          at: Date.now(),
        }, { skipConversationChannel: true }).catch(() => undefined);
      }
    }
    if (filesLeft) console.warn(`[conversations delete-all] ${filesLeft} file(s) of deleted conversations of ${workspaceId} could not be deleted`);
    return res.json({ deleted });
  } catch (err) {
    console.error('[conversations delete-all] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

conversationsRouter.post('/not-spam', async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = spamSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const auth = await authorizeWorkspaceMember(req, res, config, parsed.data.workspace_id);
  if (!auth) return;
  try {
    const result = await unmarkSpam(config, {
      workspaceId: parsed.data.workspace_id,
      conversationId: parsed.data.conversation_id,
      operatorId: auth.userId,
    });
    void publishOperatorEvent(config, {
      kind: 'spam_changed',
      conversation_id: parsed.data.conversation_id,
      workspace_id: parsed.data.workspace_id,
      actor_id: auth.userId,
      is_spam: false,
      contact_id: result.contact_id,
    });
    return res.json(result);
  } catch (err) {
    if (err?.message === 'conversation_not_found') {
      return res.status(404).json({ error: 'conversation_not_found' });
    }
    console.error('[conversations not-spam] error:', err);
    return res.status(500).json({ error: err?.message || 'Internal error' });
  }
});

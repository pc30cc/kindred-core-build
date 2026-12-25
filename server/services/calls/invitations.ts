/**
 * Phase 9 — Call Invitations service.
 *
 * Invitation-first calling: the operator creates an invitation; the visitor
 * sees a join card in the conversation; only when the visitor clicks Join
 * do we mint tokens and start an actual call_session via the existing
 * provider stack. This module contains the database + cross-cutting logic;
 * HTTP routes live in routes/callInvitations.ts and the widget join path
 * lives in routes/widget.ts.
 *
 * Strict rules:
 *   - Never throws to the route layer for "expected" outcomes (expired,
 *     conflict, already joined). Returns a discriminated result instead.
 *   - Never mints tokens here — token minting is the provider layer's job
 *     and only happens when the visitor joins.
 *   - Best-effort realtime / system message; the DB row is the source
 *     of truth and a 5s widget poll covers any realtime gap.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  publishConversationEvent,
  publishOperatorEvent,
  buildMessageEnvelope,
} from '../realtime/publish.js';
import { isBotProvider } from '../../../shared/channels/botProviders.js';
import { recordConversationEvent } from '../conversationEvents.js';
import { reopenForOperator } from '../conversationReopen.js';
import { SUPPORT_CHANNEL } from '../platformSupport/service.js';
import { conversationLockedBody, conversationLockedNow } from '../contactChatLocks.js';

export type InvitationChannel = 'audio' | 'video';
export type InvitationStatus =
  | 'pending'
  | 'joined'
  | 'expired'
  | 'cancelled'
  | 'declined';

export interface CallInvitationRow {
  id: string;
  workspace_id: string;
  conversation_id: string;
  contact_id: string | null;
  visitor_session_id: string | null;
  created_by_user_id: string;
  channel: InvitationChannel;
  status: InvitationStatus;
  expires_at: string;
  joined_at: string | null;
  ended_at: string | null;
  cancel_reason: string | null;
  call_session_id: string | null;
  system_message_id: string | null;
  metadata: Record<string, unknown>;
  created_at: string;
  updated_at: string;
}

/** Default invitation TTL: 5 minutes. Overridable via env. */
export function getInvitationTtlSeconds(): number {
  const raw = process.env.CALL_INVITATION_TTL_SECONDS;
  const n = raw ? parseInt(raw, 10) : NaN;
  if (!Number.isFinite(n) || n < 30 || n > 60 * 60) return 300;
  return n;
}

/**
 * Hard min/max that the operator-facing wait-time chooser is allowed to
 * pick per invite. Server clamps regardless of what the client sent so
 * we can never produce a degenerate or abusive TTL.
 */
export const INVITE_TTL_MIN_SECONDS = 60;       // 1 min
export const INVITE_TTL_MAX_SECONDS = 60 * 10;  // 10 min

/** Coerce a caller-supplied TTL into the allowed window. Falls back to env default. */
export function resolveInvitationTtlSeconds(requested?: number | null): number {
  if (requested && Number.isFinite(requested)) {
    const n = Math.floor(requested);
    if (n < INVITE_TTL_MIN_SECONDS) return INVITE_TTL_MIN_SECONDS;
    if (n > INVITE_TTL_MAX_SECONDS) return INVITE_TTL_MAX_SECONDS;
    return n;
  }
  return getInvitationTtlSeconds();
}

/** Card payload embedded in conversation_messages.metadata. */
export interface InvitationCardMeta {
  kind: 'call_invitation';
  invitation_id: string;
  channel: InvitationChannel;
  status: InvitationStatus;
  expires_at: string;
  operator_name?: string | null;
  /**
   * The wait window the operator chose for this invite, in whole minutes.
   * Surfaced in the visitor card body as "Operator will wait up to X
   * minutes for you to join." Falls back to derived value on the client.
   */
  wait_minutes?: number;
}

function bodyForCard(channel: InvitationChannel): string {
  return channel === 'video'
    ? 'You have been invited to a video call.'
    : 'You have been invited to an audio call.';
}

async function loadConversationContext(
  config: ServerConfig,
  conversationId: string,
): Promise<{
  workspace_id: string;
  contact_id: string | null;
  visitor_session_id: string | null;
  provider: string | null;
  status: string | null;
  spam: boolean;
  created_at: string | null;
  updated_at: string | null;
} | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('conversations')
    .select('id, workspace_id, contact_id, visitor_session_id, metadata, status, is_spam, created_at, updated_at')
    .eq('id', conversationId)
    .maybeSingle();
  if (error || !data) return null;
  return {
    workspace_id: data.workspace_id as string,
    contact_id: (data.contact_id as string | null) ?? null,
    visitor_session_id: (data.visitor_session_id as string | null) ?? null,
    provider: String((data.metadata as Record<string, unknown> | null)?.channel ?? '') || null,
    status: (data.status as string | null) ?? null,
    spam: data.is_spam === true,
    created_at: (data.created_at as string | null) ?? null,
    updated_at: (data.updated_at as string | null) ?? null,
  };
}

/** What ends an open invitation with it: the conversation was resolved, closed or marked as spam. */
function conversationEnded(conv: { status: string | null; spam: boolean }): boolean {
  return conv.spam || conv.status === 'resolved' || conv.status === 'closed';
}

/**
 * The inviting operator's full name, or null: the visitor's card then reads
 * "You've been invited to a … call" in their language. Never the email
 * address, which used to stand in for a missing name on the visitor's page.
 */
async function loadOperatorName(
  config: ServerConfig,
  userId: string,
): Promise<string | null> {
  const sb = getServiceClient(config);
  try {
    const { data } = await sb
      .from('profiles')
      .select('full_name')
      .eq('id', userId)
      .maybeSingle();
    const name = (data as { full_name?: unknown } | null)?.full_name;
    return typeof name === 'string' && name.trim() ? name.trim() : null;
  } catch {
    return null;
  }
}

/**
 * Insert the invitation row, post a system message that renders as the
 * invitation card, and emit a realtime nudge so the widget renders the
 * card immediately. All side-effects are best-effort.
 */
export async function createInvitation(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversationId: string;
    operatorUserId: string;
    channel: InvitationChannel;
    /** Operator-chosen wait window, in seconds. Optional; clamped server-side. */
    ttlSeconds?: number | null;
  },
): Promise<
  | { ok: true; invitation: CallInvitationRow }
  | { ok: false; reason: string; locked?: ReturnType<typeof conversationLockedBody> }
> {
  const sb = getServiceClient(config);

  const ctx = await loadConversationContext(config, input.conversationId);
  if (!ctx) return { ok: false, reason: 'conversation_not_found' };
  if (ctx.workspace_id !== input.workspaceId) {
    return { ok: false, reason: 'workspace_mismatch' };
  }
  // The invitation is a card in the website's chat. Someone who writes from
  // Telegram, WhatsApp, … or from the panel's support window would never see it.
  if (ctx.provider && (isBotProvider(ctx.provider) || ctx.provider === SUPPORT_CHANNEL)) return { ok: false, reason: 'channel_has_no_calls' };
  // A chat the plan's data_retention_days locks takes no invitation, as it
  // takes no reply: reopened, it would be out of the lock.
  const lock = await conversationLockedNow(config, input.workspaceId, ctx);
  if (lock.locked) return { ok: false, reason: 'conversation_locked', locked: conversationLockedBody(lock.state) };
  // Calling the visitor continues a finished conversation, as a reply into
  // it does: it is open again before the card is in it.
  if (conversationEnded(ctx)) {
    const reopened = !ctx.spam && await reopenForOperator(config, {
      workspaceId: input.workspaceId,
      conversationId: input.conversationId,
      actorId: input.operatorUserId,
      messageId: null,
      from: ctx.status as 'closed' | 'resolved',
      reason: 'manually_reopened',
      source: 'call_invitation',
    });
    if (!reopened) return { ok: false, reason: 'conversation_ended' };
  }

  // Cancel any other pending invitations on this conversation so the
  // visitor only ever sees one active card at a time: the earlier card and
  // whoever waits for its answer learn of it now, before the new card is
  // written (the visitor's ringtone follows the last card they are told of).
  const { data: superseded } = await sb
    .from('call_invitations')
    .update({
      status: 'cancelled',
      cancel_reason: 'superseded',
      ended_at: new Date().toISOString(),
    })
    .eq('conversation_id', input.conversationId)
    .eq('status', 'pending')
    .select('*');
  for (const earlier of (superseded ?? []) as CallInvitationRow[]) {
    await syncCardForStatus(config, earlier);
    void recordConversationEvent(config, {
      workspaceId: earlier.workspace_id,
      conversationId: earlier.conversation_id,
      eventType: 'call_invitation_cancelled',
      actorType: 'agent',
      actorId: input.operatorUserId,
      payload: { invitation_id: earlier.id, reason: 'superseded' },
    });
  }

  const ttlSeconds = resolveInvitationTtlSeconds(input.ttlSeconds ?? null);
  const expiresAt = new Date(Date.now() + ttlSeconds * 1000).toISOString();

  const { data: inserted, error: insErr } = await sb
    .from('call_invitations')
    .insert({
      workspace_id: input.workspaceId,
      conversation_id: input.conversationId,
      contact_id: ctx.contact_id,
      visitor_session_id: ctx.visitor_session_id,
      created_by_user_id: input.operatorUserId,
      channel: input.channel,
      status: 'pending',
      expires_at: expiresAt,
    })
    .select('*')
    .single();

  if (insErr || !inserted) {
    console.warn('[invitations] insert failed:', insErr?.message || 'unknown');
    return { ok: false, reason: insErr?.message || 'insert_failed' };
  }

  const invitation = inserted as CallInvitationRow;

  const operatorName = await loadOperatorName(config, input.operatorUserId);

  // ── Persist invitation card as a system message ─────────────────────
  const cardMeta: InvitationCardMeta = {
    kind: 'call_invitation',
    invitation_id: invitation.id,
    channel: invitation.channel,
    status: invitation.status,
    expires_at: invitation.expires_at,
    operator_name: operatorName,
    wait_minutes: Math.max(1, Math.round(ttlSeconds / 60)),
  };

  let systemMessageId: string | null = null;
  try {
    const { data: msg, error: msgErr } = await sb
      .from('conversation_messages')
      .insert({
        conversation_id: input.conversationId,
        sender_type: 'system',
        sender_id: input.operatorUserId,
        body: bodyForCard(invitation.channel),
        metadata: cardMeta,
      })
      .select('id, conversation_id, sender_type, body, created_at, metadata, seen_at')
      .single();
    if (msgErr) {
      console.warn('[invitations] system message insert failed:', msgErr.message);
    } else if (msg) {
      systemMessageId = msg.id as string;
      // Update invitation with the message link so we can patch it later.
      await sb
        .from('call_invitations')
        .update({ system_message_id: systemMessageId })
        .eq('id', invitation.id);
      invitation.system_message_id = systemMessageId;

      // Realtime push so the widget renders the card without polling.
      void publishConversationEvent(
        config,
        input.workspaceId,
        input.conversationId,
        buildMessageEnvelope({
          id: msg.id as string,
          conversation_id: msg.conversation_id as string,
          sender_type: 'system',
          body: msg.body as string,
          created_at: msg.created_at as string | null,
          metadata: ((msg.metadata as Record<string, unknown>) ?? (cardMeta as unknown as Record<string, unknown>)),
          seen_at: (msg.seen_at as string | null) ?? null,
        }),
      );
    }
  } catch (err) {
    console.warn('[invitations] system message side-effect failed:', err?.message || err);
  }

  // ── Operator-side timeline + realtime echo ─────────────────────────
  void recordConversationEvent(config, {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
    eventType: 'call_invited',
    actorType: 'agent',
    actorId: input.operatorUserId,
    payload: {
      invitation_id: invitation.id,
      channel: invitation.channel,
      expires_at: invitation.expires_at,
    },
  });

  void publishOperatorEvent(config, {
    kind: 'call_invitation_changed',
    conversation_id: input.conversationId,
    workspace_id: input.workspaceId,
    actor_id: input.operatorUserId,
    invitation_id: invitation.id,
    status: invitation.status,
    channel: invitation.channel,
    expires_at: invitation.expires_at,
  });

  return { ok: true, invitation };
}

/** Patch the invitation card system message in place when status changes. */
async function syncCardForStatus(
  config: ServerConfig,
  invitation: CallInvitationRow,
): Promise<void> {
  if (!invitation.system_message_id) return;
  const sb = getServiceClient(config);
  try {
    // Re-read the existing metadata so we don't drop unrelated fields.
    const { data: existing } = await sb
      .from('conversation_messages')
      .select('id, conversation_id, sender_type, body, created_at, metadata, seen_at')
      .eq('id', invitation.system_message_id)
      .maybeSingle();
    if (!existing) return;
    const prevMeta = (existing.metadata as Record<string, unknown>) ?? {};
    const nextMeta: InvitationCardMeta = {
      ...(prevMeta as Partial<InvitationCardMeta>),
      kind: 'call_invitation',
      invitation_id: invitation.id,
      channel: invitation.channel,
      status: invitation.status,
      expires_at: invitation.expires_at,
    };
    await sb
      .from('conversation_messages')
      .update({ metadata: nextMeta })
      .eq('id', invitation.system_message_id);

    void publishConversationEvent(
      config,
      invitation.workspace_id,
      invitation.conversation_id,
      buildMessageEnvelope({
        id: existing.id as string,
        conversation_id: existing.conversation_id as string,
        sender_type: 'system',
        body: existing.body as string,
        created_at: existing.created_at as string | null,
        metadata: nextMeta as unknown as Record<string, unknown>,
        seen_at: (existing.seen_at as string | null) ?? null,
      }),
    );
  } catch (err) {
    console.warn('[invitations] card sync failed:', err?.message || err);
  }

  // Operator-side echo so the inbox status updates instantly.
  void publishOperatorEvent(config, {
    kind: 'call_invitation_changed',
    conversation_id: invitation.conversation_id,
    workspace_id: invitation.workspace_id,
    invitation_id: invitation.id,
    status: invitation.status,
    channel: invitation.channel,
    expires_at: invitation.expires_at,
  });
}

/**
 * Takes a pending invitation to its end (a cancel, a decline), and says what
 * it is now. One that is not pending any more, also when the visitor's join
 * landed while this ran, is answered as it is: its card, its timeline and
 * its call belong to whoever settled it.
 */
async function settlePendingInvitation(
  config: ServerConfig,
  invitationId: string,
  end: { status: 'cancelled' | 'declined'; cancel_reason?: string },
): Promise<
  | { ok: true; invitation: CallInvitationRow; settled: boolean }
  | { ok: false; reason: 'not_found' | 'update_failed' }
> {
  const sb = getServiceClient(config);
  const { data: updated, error } = await sb
    .from('call_invitations')
    .update({ ...end, ended_at: new Date().toISOString() })
    .eq('id', invitationId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (!error && updated) return { ok: true, invitation: updated as CallInvitationRow, settled: true };
  if (!error) {
    const { data: row, error: readErr } = await sb
      .from('call_invitations')
      .select('*')
      .eq('id', invitationId)
      .maybeSingle();
    if (!readErr) {
      return row
        ? { ok: true, invitation: row as CallInvitationRow, settled: false }
        : { ok: false, reason: 'not_found' };
    }
    console.warn(`[invitations] ${end.status}: read failed:`, readErr.message);
  } else {
    console.warn(`[invitations] ${end.status}: update failed:`, error.message);
  }
  return { ok: false, reason: 'update_failed' };
}

export async function cancelInvitation(
  config: ServerConfig,
  invitationId: string,
  /** Null: the server withdrew it. */
  actorUserId: string | null,
  reason: string = 'operator_cancelled',
): Promise<{ ok: boolean; reason?: string; invitation?: CallInvitationRow }> {
  const result = await settlePendingInvitation(config, invitationId, {
    status: 'cancelled',
    cancel_reason: reason,
  });
  if (!result.ok || !result.settled) return result;
  const next = result.invitation;

  await syncCardForStatus(config, next);

  void recordConversationEvent(config, {
    workspaceId: next.workspace_id,
    conversationId: next.conversation_id,
    eventType: 'call_invitation_cancelled',
    actorType: actorUserId ? 'agent' : 'system',
    actorId: actorUserId,
    payload: { invitation_id: next.id, reason },
  });

  return { ok: true, invitation: next };
}

/**
 * The offers of a member who lost their place (memberCalls.ts), in one
 * workspace or (null) in all: a visitor who joined one would find nobody.
 */
export async function withdrawInvitationsOfMember(
  config: ServerConfig,
  userId: string,
  workspaceId: string | null,
): Promise<void> {
  const pending = getServiceClient(config)
    .from('call_invitations')
    .select('id')
    .eq('created_by_user_id', userId)
    .eq('status', 'pending')
    .gt('expires_at', new Date().toISOString());
  const { data, error } = await (workspaceId ? pending.eq('workspace_id', workspaceId) : pending);
  if (error) throw new Error(error.message);
  for (const { id } of (data ?? []) as Array<{ id: string }>) await cancelInvitation(config, id, null, 'operator_gone');
}

/**
 * The open invitations of conversations that just ended (resolved, closed or
 * marked as spam): both sides' cards say so at once. Called wherever a
 * conversation ends, once that is saved; the end stands whatever happens
 * here, so it never throws. A call already joined is nobody's open invitation
 * and goes on. (The close for quiet waits for an open invitation, migration
 * 284, so it has none to withdraw.)
 */
export async function withdrawInvitationsOfConversations(
  config: ServerConfig,
  workspaceId: string,
  conversationIds: string[],
): Promise<void> {
  if (conversationIds.length === 0) return;
  try {
    // One conversation is asked for by its id; a contact's many are picked
    // from the workspace's open invitations, which are minutes old at most.
    let query = getServiceClient(config)
      .from('call_invitations')
      .select('id, conversation_id')
      .eq('workspace_id', workspaceId)
      .eq('status', 'pending')
      .gt('expires_at', new Date().toISOString());
    if (conversationIds.length === 1) query = query.eq('conversation_id', conversationIds[0]);
    const { data, error } = await query;
    if (error) throw new Error(error.message);
    const ended = new Set(conversationIds);
    for (const inv of (data ?? []) as Array<{ id: string; conversation_id: string }>) {
      if (ended.has(inv.conversation_id)) await cancelInvitation(config, inv.id, null, 'conversation_ended');
    }
  } catch (err) {
    console.warn('[invitations] not withdrawn with their conversation:', err?.message || err);
  }
}

export async function declineInvitation(
  config: ServerConfig,
  invitationId: string,
): Promise<{ ok: boolean; reason?: string; invitation?: CallInvitationRow }> {
  const result = await settlePendingInvitation(config, invitationId, { status: 'declined' });
  if (!result.ok || !result.settled) return result;
  const next = result.invitation;

  await syncCardForStatus(config, next);

  void recordConversationEvent(config, {
    workspaceId: next.workspace_id,
    conversationId: next.conversation_id,
    eventType: 'call_invitation_declined',
    actorType: 'visitor',
    actorId: null,
    payload: { invitation_id: next.id },
  });

  return { ok: true, invitation: next };
}

export async function markInvitationJoined(
  config: ServerConfig,
  invitationId: string,
  callSessionId: string,
): Promise<{ ok: boolean; reason?: string; invitation?: CallInvitationRow }> {
  const sb = getServiceClient(config);
  const { data: updated, error } = await sb
    .from('call_invitations')
    .update({
      status: 'joined',
      joined_at: new Date().toISOString(),
      call_session_id: callSessionId,
    })
    .eq('id', invitationId)
    .eq('status', 'pending')
    .select('*')
    .maybeSingle();
  if (error) return { ok: false, reason: error.message };
  if (!updated) return { ok: false, reason: 'not_pending' };
  const next = updated as CallInvitationRow;

  await syncCardForStatus(config, next);

  void recordConversationEvent(config, {
    workspaceId: next.workspace_id,
    conversationId: next.conversation_id,
    eventType: 'call_invitation_joined',
    actorType: 'visitor',
    actorId: null,
    payload: { invitation_id: next.id, call_session_id: callSessionId },
  });

  return { ok: true, invitation: next };
}

/**
 * A join that claimed the invitation (markInvitationJoined) and then could
 * not make the call (the room, the token): the invitation is pending again,
 * so the visitor can try once more. Only while it still names that call.
 */
export async function releaseInvitationJoin(
  config: ServerConfig,
  invitationId: string,
  callSessionId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { data: updated } = await sb
    .from('call_invitations')
    .update({ status: 'pending', joined_at: null, call_session_id: null })
    .eq('id', invitationId)
    .eq('status', 'joined')
    .eq('call_session_id', callSessionId)
    .select('*')
    .maybeSingle();
  if (updated) await syncCardForStatus(config, updated as CallInvitationRow);
}

/**
 * Sweeper: flips pending invitations whose TTL passed into 'expired' and
 * patches their card. Idempotent. Called by a background ticker.
 */
export async function sweepExpiredInvitations(
  config: ServerConfig,
  now: Date = new Date(),
): Promise<{ expired: number }> {
  const sb = getServiceClient(config);
  const { data: rows } = await sb
    .from('call_invitations')
    .select('*')
    .eq('status', 'pending')
    .lt('expires_at', now.toISOString())
    .limit(100);
  if (!rows || rows.length === 0) return { expired: 0 };

  let count = 0;
  for (const r of rows) {
    const inv = r as CallInvitationRow;
    const { data: updated } = await sb
      .from('call_invitations')
      .update({ status: 'expired', ended_at: now.toISOString() })
      .eq('id', inv.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (!updated) continue;
    count++;
    const next = updated as CallInvitationRow;
    await syncCardForStatus(config, next);
    void recordConversationEvent(config, {
      workspaceId: next.workspace_id,
      conversationId: next.conversation_id,
      eventType: 'call_invitation_expired',
      actorType: 'system',
      actorId: null,
      payload: { invitation_id: next.id },
    });
  }
  return { expired: count };
}

/**
 * Public reader for routes. Null means there is no such invitation, which ends
 * the wait of the operator who reads it (OperatorCallContext.tsx), so a read
 * that failed throws instead. An id that is no UUID (22P02) names none.
 */
export async function getInvitationById(
  config: ServerConfig,
  invitationId: string,
): Promise<CallInvitationRow | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('call_invitations')
    .select('*')
    .eq('id', invitationId)
    .maybeSingle();
  if (error?.code === '22P02') return null;
  if (error) throw new Error(`call invitation not read: ${error.message}`);
  return (data as CallInvitationRow | null) ?? null;
}

/**
 * Validate that an invitation is currently joinable by the visitor.
 *
 * Returns a discriminated result:
 *   { ok: true, invitation }              ready to mint provider room/token
 *   { ok: false, reason: 'not_found' }    invitation row missing
 *   { ok: false, reason: 'expired' }      TTL passed (also flips DB row)
 *   { ok: false, reason: 'cancelled' }    withdrawn, or its conversation ended
 *   { ok: false, reason: 'declined' }     visitor previously declined
 *   { ok: false, reason: 'already_joined' } a call_session is already linked
 */
export async function validateInvitationForJoin(
  config: ServerConfig,
  invitationId: string,
): Promise<
  | { ok: true; invitation: CallInvitationRow }
  | { ok: false; reason: 'not_found' | 'expired' | 'cancelled' | 'declined' | 'already_joined' }
> {
  const inv = await getInvitationById(config, invitationId);
  if (!inv) return { ok: false, reason: 'not_found' };
  if (inv.status === 'cancelled') return { ok: false, reason: 'cancelled' };
  if (inv.status === 'declined') return { ok: false, reason: 'declined' };
  if (inv.status === 'joined') return { ok: false, reason: 'already_joined' };
  if (inv.status === 'expired') return { ok: false, reason: 'expired' };
  // status === 'pending' — verify TTL hasn't elapsed.
  if (new Date(inv.expires_at).getTime() < Date.now()) {
    // Flip the row + sync card so subsequent queries see the terminal state.
    const sb = getServiceClient(config);
    const { data: updated } = await sb
      .from('call_invitations')
      .update({ status: 'expired', ended_at: new Date().toISOString() })
      .eq('id', inv.id)
      .eq('status', 'pending')
      .select('*')
      .maybeSingle();
    if (updated) {
      await syncCardForStatus(config, updated as CallInvitationRow);
    }
    return { ok: false, reason: 'expired' };
  }
  // Only a live conversation's invitation is open. One that outlived its
  // conversation (it was not withdrawn with it) is withdrawn now.
  const { data: conv, error: convErr } = await getServiceClient(config)
    .from('conversations')
    .select('status, is_spam')
    .eq('id', inv.conversation_id)
    .eq('workspace_id', inv.workspace_id)
    .maybeSingle();
  if (convErr) throw new Error(`call invitation's conversation not read: ${convErr.message}`);
  if (!conv || conversationEnded({ status: (conv.status as string | null) ?? null, spam: conv.is_spam === true })) {
    await cancelInvitation(config, inv.id, null, 'conversation_ended');
    return { ok: false, reason: 'cancelled' };
  }
  return { ok: true, invitation: inv };
}

export async function listInvitationsForConversation(
  config: ServerConfig,
  conversationId: string,
): Promise<CallInvitationRow[]> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('call_invitations')
    .select('*')
    .eq('conversation_id', conversationId)
    .order('created_at', { ascending: false })
    .limit(20);
  return (data as CallInvitationRow[] | null) ?? [];
}

/**
 * Background TTL sweeper. Polls every 30s, flips pending invitations whose
 * expires_at is in the past to 'expired', patches their system card, and
 * records a timeline event. Best-effort: never throws to the caller.
 */
export function startInvitationExpirySweeper(config: ServerConfig): { stop: () => void } {
  let stopped = false;
  let timer: NodeJS.Timeout | null = null;
  const tick = async () => {
    if (stopped) return;
    try {
      const result = await sweepExpiredInvitations(config);
      if (result.expired > 0) {
        console.log(`[invitations] expired ${result.expired} stale invitation(s)`);
      }
    } catch (err) {
      console.warn('[invitations] sweeper tick failed:', err?.message || err);
    } finally {
      if (!stopped) timer = setTimeout(tick, 30_000);
    }
  };
  // First tick after a small delay so we don't compete with startup work.
  timer = setTimeout(tick, 5_000);
  return {
    stop() {
      stopped = true;
      if (timer) { clearTimeout(timer); timer = null; }
    },
  };
}
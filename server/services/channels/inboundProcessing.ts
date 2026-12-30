/**
 * CANONICAL inbound processing for every channel plugin.
 *
 * This is the ONLY place a channel message becomes business data. The Gateway
 * never writes canonical rows and the Worker never writes them directly — the
 * worker calls Core, and Core runs this. That keeps Inbox, contacts, AI Agent
 * and analytics identical for widget and channel traffic.
 *
 * Idempotency: keyed on (integration_id, provider_event_id) via
 * `channel_inbound_events`. A replayed provider delivery is a no-op.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient, type ServiceClient } from '../../supabase.js';
import { recordConversationEvent } from '../conversationEvents.js';
// Reusable-status matching now happens inside public.ensure_active_conversation
// (migration 071) so the match and the insert are atomic; the TS constant
// stays the documentation of the same list.
import { applyInboundConversationLifecycle } from '../conversationLifecycle.js';

import { publishConversationEvent, buildMessageEnvelope } from '../realtime/publish.js';
import { notifyInboundMessage } from '../push/index.js';
import { maybeRunAiAssistantAfterVisitorMessage } from '../ai-agent/engine.js';
import { routeHumanBoundConversation } from '../chatRouting.js';
import { handleTelegramInboundFlow, isTelegramMenuInput, menuCommandOf } from './telegram/runtime.js';
import { sanitizeText } from './telegram/normalize.js';
import { channelThreadKey } from './threadKey.js';
import { insertContactWithVisitorCode } from '../widget/visitorCode.js';
import { anonCodeFrom } from '../widget/anonymousContact.js';
import { justClosedForInactivity, reopenAfterIdleCloseRace } from '../idleCloseRace.js';
import { updateIntegration } from './integrations.js';
import { isVisitorBlocked } from '../visitorBlocks.js';
import { botProvider, isBotProvider } from '../../../shared/channels/botProviders.js';
import { INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS } from '../../../shared/inactivityClose.js';
import type { MessageNotice } from './messageParts.js';
import { mayTakeMessengerName, messengerName, type NamedByMessenger } from './customerName.js';

export type NormalizedInboundMessage = {
  provider: string;
  workspaceId: string;
  integrationId: string;
  /** Stable per-provider event id used for deduplication. */
  providerEventId: string;
  /** Provider-side conversation/chat id. */
  externalChatId: string;
  externalUserId: string | null;
  /**
   * The provider's own id of the same person, where `externalUserId` is not
   * always the same (WhatsApp: a number, which a customer may hide).
   */
  externalUserRef?: string | null;
  senderName: string | null;
  senderUsername: string | null;
  senderLanguage: string | null;
  /** Extra provider-side identity details shown in the contact profile. */
  senderProfile?: {
    firstName?: string | null;
    lastName?: string | null;
    isPremium?: boolean;
    isBot?: boolean;
    chatType?: string | null;
  } | null;
  text: string;
  /** What the customer wrote, where `text` tells the team something about the message as well. */
  ownText?: string;
  attachments?: Array<{ fileId: string; kind: string; fileName?: string | null; mimeType?: string | null; size?: number | null }>;
  /** What the message needs said about it, in the operators' language (messageParts.ts). */
  notice?: MessageNotice | null;
  sentAt: string | null;
};

/** What the AI is given of one message; a customer may write several times as much. */
const AI_QUESTION_LENGTH = 8000;

/** The conversation_messages row processInboundMessage inserts and reads back. */
interface InsertedChannelMessage {
  id: string;
  conversation_id: string;
  sender_type: Parameters<typeof buildMessageEnvelope>[0]['sender_type'];
  body: string;
  created_at: string | null;
  metadata: Record<string, unknown> | null;
  seen_at: string | null;
}
const INSERTED_COLUMNS = 'id, conversation_id, sender_type, body, created_at, metadata, seen_at';

export type InboundResult = {
  /** `in_progress`: another request has it and has not stored it yet; whoever hands it over asks again. */
  status: 'processed' | 'duplicate' | 'ignored' | 'in_progress';
  conversationId?: string;
  messageId?: string;
  contactId?: string;
};

/** Contact resolution is keyed on the provider identity, not on the text. */
async function ensureChannelContact(
  sb: ServiceClient,
  input: NormalizedInboundMessage,
): Promise<string | null> {
  const identityKey = `${input.provider}:${input.externalUserId ?? input.externalChatId}`;
  // Where a message does not say who wrote it, the name comes later, with the
  // photo (telegram/avatarSync.ts), and a next message must not take it away.
  const named = !isBotProvider(input.provider) || botProvider(input.provider).messagesNameSender;
  // Nor does one of WhatsApp that came with the bare number, or a username only.
  const saysName = named && !!input.senderName && input.senderName !== input.externalUserId;
  const userRef = input.externalUserRef ?? null;

  const address = {
    channel_identity: identityKey,
    channel_user_id: input.externalUserId,
    channel_chat_id: input.externalChatId,
  };
  const about = {
    source: input.provider,
    channel: input.provider,
    ...(userRef ? { channel_user_ref: userRef } : {}),
    channel_chat_type: input.senderProfile?.chatType ?? null,
  };
  const names = {
    channel_username: input.senderUsername,
    channel_language: input.senderLanguage,
    channel_first_name: input.senderProfile?.firstName ?? null,
    channel_last_name: input.senderProfile?.lastName ?? null,
    channel_is_premium: input.senderProfile?.isPremium ?? false,
  };

  const contactWith = async (metadata: Record<string, unknown>) => {
    const { data, error } = await sb
      .from('contacts')
      .select('id, name, metadata')
      .eq('workspace_id', input.workspaceId)
      .contains('metadata', metadata)
      .limit(1)
      .maybeSingle();
    // Not known is not new: a second contact of the same person would stay.
    if (error) throw new Error(`contact lookup failed: ${error.message}`);
    return data as (NamedByMessenger & { id: string }) | null;
  };
  let keepsAddress = false;
  let row = await contactWith({ channel_identity: identityKey });
  if (!row && userRef) {
    // The same person under their other id: a WhatsApp number hidden since
    // the last message, or shown for the first time. Of the two, the contact
    // keeps the number.
    row = await contactWith({ channel: input.provider, channel_user_ref: userRef });
    keepsAddress = userRef === input.externalUserId;
  }
  const nextName = messengerName(input.senderName, input.senderUsername);
  if (row) {
    // Keep the provider-side identity fresh (renames, new @username, locale)
    // — writing only when something actually changed. This ran on every
    // inbound message from a known sender and almost always rewrote the row
    // with the name and metadata it already had. Each channel field is
    // compared exactly as the merge below would store it (a field that is now
    // undefined drops out of the stored JSON, so it counts as a change).
    const prevMetadata = row.metadata || {};
    const channelMetadata: Record<string, unknown> = {
      ...(keepsAddress ? {} : address),
      ...about,
      ...(saysName ? names : named && input.senderUsername ? { channel_username: input.senderUsername } : {}),
    };
    const newName = mayTakeMessengerName(row, nextName, input.externalUserId) ? nextName : null;
    const metadataChanged = Object.entries(channelMetadata).some(([key, value]) => prevMetadata[key] !== value);
    if (newName || metadataChanged) {
      await sb
        .from('contacts')
        .update({
          ...(newName ? { name: newName } : {}),
          metadata: { ...prevMetadata, ...channelMetadata },
        })
        .eq('id', row.id);
    }
    return row.id;
  }

  const buildPayload = (visitorCode: string | null) => ({
    workspace_id: input.workspaceId,
    name: nextName,
    visitor_code: visitorCode,
    metadata: {
      ...address,
      ...about,
      ...names,
      anonymous: named && !input.senderName,
      anon_code: anonCodeFrom(identityKey),
    },
  });

  const { data: created, error } = await insertContactWithVisitorCode(sb, buildPayload, 'id');
  if (error) {
    console.error('[channels] contact creation failed:', error.message);
    return null;
  }
  return (created as { id?: string } | null)?.id ?? null;
}

/**
 * A customer message that raced an inactivity close (migration 286), the
 * close committed before it: when the thread's newest conversation of this
 * sender was closed for inactivity within the channel grace
 * (INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS: the message may have waited
 * in the queue), it goes back to what it was (idleCloseRace.ts), and
 * ensure_active_conversation then matches it: the same conversation, no
 * `created` event, nothing counted against the plan. A menu tap brings
 * nothing back (navigation, not content), and an operator's close or one
 * past the grace stays closed: the message starts a new conversation, as
 * before.
 *
 * One indexed read per message: by the sender's contact
 * (conversations_contact_recent_idx; the thread key has no index), the
 * newest by updated_at, as the RPC matches. Only when that one was just
 * closed for inactivity, a second read by the thread key alone: the RPC
 * matches any live conversation of the thread, whoever its contact, so while
 * there is one (in a group chat, a Telegram or Bale group or an X group DM,
 * one another member started after the close) it wins and nothing is reopened,
 * or the thread would have two live conversations and the reopened one would
 * take it over. A group chat whose conversation names another member as its
 * contact is not found by the first read (a new conversation, as before).
 * Outside the RPC's lock, as the widget's: a failed read is no race, and a
 * close that commits between these reads and the RPC's match is seen by
 * neither shape (the read still finds the conversation open, the RPC no
 * longer matches it): the message starts a new conversation and the closed
 * one stays closed, as before 286. A known limit, one round trip wide;
 * ruling it out needs the reopen inside ensure_active_conversation itself.
 * Never throws.
 */
async function reopenThreadAfterIdleCloseRace(
  config: ServerConfig,
  sb: ServiceClient,
  input: NormalizedInboundMessage,
  threadKey: string,
  contactId: string | null,
): Promise<void> {
  if (!contactId) return;
  try {
    const { data, error } = await sb
      .from('conversations')
      .select('id, status, metadata')
      .eq('workspace_id', input.workspaceId)
      .eq('contact_id', contactId)
      .contains('metadata', { channel_thread_key: threadKey })
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const newest = data as { id: string; status: string; metadata: Record<string, unknown> | null } | null;
    if (error || !newest?.id) return;
    if (!justClosedForInactivity(newest, Date.now(), INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS)) return;
    if (isBotProvider(input.provider) && (await isTelegramMenuInput(config, input))) return;
    const { data: live, error: liveError } = await sb
      .from('conversations')
      .select('id')
      .eq('workspace_id', input.workspaceId)
      .contains('metadata', { channel_thread_key: threadKey })
      .in('status', ['open', 'pending', 'resolved'])
      .limit(1)
      .maybeSingle();
    if (liveError || live) return;
    await reopenAfterIdleCloseRace(config, sb, {
      workspaceId: input.workspaceId,
      conversationId: newest.id,
      graceSeconds: INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS,
    });
  } catch (err) {
    console.warn('[channels] inactivity close race check failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * A conversation is found by its chat's id, and a person who comes under
 * another id than before (`externalUserRef`) goes on in the one they have:
 * their message takes its chat id. Both ids reach them.
 */
async function inTheirConversation(
  sb: ServiceClient,
  input: NormalizedInboundMessage,
  contactId: string | null,
): Promise<NormalizedInboundMessage> {
  if (!input.externalUserRef || !contactId) return input;
  const { data, error } = await sb
    .from('conversations')
    .select('status, metadata')
    .eq('workspace_id', input.workspaceId)
    .eq('contact_id', contactId)
    .contains('metadata', { channel_integration_id: input.integrationId })
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`conversation lookup failed: ${error.message}`);
  const newest = data as { status: string; metadata: Record<string, unknown> | null } | null;
  const chatId = newest?.metadata?.channel_chat_id;
  if (typeof chatId !== 'string' || chatId === input.externalChatId) return input;
  const goesOn = newest.status !== 'closed'
    || justClosedForInactivity(newest, Date.now(), INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS);
  return goesOn ? { ...input, externalChatId: chatId } : input;
}

async function ensureChannelConversation(
  config: ServerConfig,
  sb: ServiceClient,
  input: NormalizedInboundMessage,
  contactId: string | null,
  extraMetadata: Record<string, unknown> = {},
): Promise<{ id: string; created: boolean }> {
  const threadKey = channelThreadKey(input.provider, input.integrationId, input.externalChatId);

  await reopenThreadAfterIdleCloseRace(config, sb, input, threadKey, contactId);

  // Atomic match-or-create under a per-(workspace, thread) advisory lock.
  // Two genuinely different messages arriving at the same instant on a thread
  // whose previous conversation is `closed` converge on ONE new conversation:
  // the loser of the race blocks on the lock and then matches the winner's
  // row. `closed` is never matched (see migration 071) so archived threads
  // still stay archived; one the inactivity close ended a moment ago was
  // put back just above, and is matched as the live conversation it is again.
  const { data, error } = await sb.rpc('ensure_active_conversation', {
    p_workspace_id: input.workspaceId,
    p_lock_key: threadKey,
    p_match_thread_key: threadKey,
    p_match_session_id: null,
    p_match_contact_id: null,
    p_contact_id: contactId,
    p_visitor_session_id: null,
    p_subject: null,
    p_metadata: {
      channel: input.provider,
      channel_thread_key: threadKey,
      channel_integration_id: input.integrationId,
      channel_chat_id: input.externalChatId,
      ...extraMetadata,
    },
  });
  const row = Array.isArray(data) ? data[0] : data;
  if (error || !row?.id) {
    const reason = error?.message || 'no row returned';
    console.error('[channels] conversation creation failed:', reason);
    throw new Error(`conversation creation failed: ${reason}`);
  }
  return { id: row.id as string, created: Boolean(row.created) };
}


/** The marks of a tap on a bot's menu: what every reader of a thread knows it by. */
function menuTapMarks(command: string | null): Record<string, unknown> {
  return command ? { channel_menu_command: command, channel_menu_event: 'true' } : {};
}

/**
 * What the bot's settings say about the message before anything is stored:
 *
 *   - whether the AI will own this thread from its very first message.
 *     Resolved BEFORE the conversation row exists so a Telegram thread is born
 *     in the Automated queue instead of flashing through the human Inbox for
 *     the second or two the AI needs to answer;
 *   - which menu command it is, if any, so that a tap is stored as one and is
 *     never read as something the customer wrote.
 */
async function readInboundBotSettings(
  config: ServerConfig,
  input: NormalizedInboundMessage,
): Promise<{ aiOwnsThread: boolean; menuTap: string | null }> {
  let menuTap: string | null = null;
  const verdict = (aiOwnsThread: boolean) => ({ aiOwnsThread, menuTap });
  if (!isBotProvider(input.provider)) return verdict(false);
  try {
    const [{ getInstallation }, { parseTelegramSettings, resolveTelegramHandlingMode }] = await Promise.all([
      import('../plugins/state.js'),
      import('./telegram/settings.js'),
    ]);
    const installation = await getInstallation(config, input.workspaceId, input.provider);
    if (!installation) return verdict(false);
    const parsed = parseTelegramSettings(installation.settings);
    menuTap = menuCommandOf(input.provider, parsed, input.text);
    const { mode } = await resolveTelegramHandlingMode(config, input.workspaceId, parsed.handlingMode, input.provider);
    if (mode !== 'ai_first') return verdict(false);
    const { resolveEffectiveAiMode } = await import('../ai-agent/effectiveMode.js');
    const effective = await resolveEffectiveAiMode(config, input.workspaceId);
    return verdict(effective.visitorFacing === true);
  } catch (err) {
    console.warn('[channels] ai ownership pre-check failed:', err instanceof Error ? err.message : err);
    return verdict(false);
  }
}


/**
 * How long a receipt may stay 'processing' before its claim counts as
 * abandoned. Processing takes seconds (the AI reply runs after it, detached);
 * only a Core killed between the claim and the message insert leaves one this
 * old, and its message would otherwise be lost: every re-delivery read it as
 * a duplicate, forever.
 */
export const INBOUND_CLAIM_LEASE_MS = 5 * 60_000;

type InboundReceiptRow = {
  status?: string | null;
  payload?: Record<string, unknown> | null;
  created_at?: string | null;
  message_id?: string | null;
};

function receiptClaimedAt(row: InboundReceiptRow): string | null {
  const value = row.payload?.claimed_at;
  return typeof value === 'string' && value ? value : null;
}

/**
 * What a re-delivery may do with an existing receipt:
 *   - 'failed': processing failed; reclaim it (after the defect is repaired,
 *     the queue's retry must not be acknowledged while the message is lost);
 *   - 'abandoned': 'processing', no message stored, and the claim older than
 *     the lease; reclaim it;
 *   - 'in_progress': the same within the lease: whoever has it may yet store
 *     it, or be gone. Not a duplicate, for the message is not here;
 *   - 'duplicate': anything else.
 * Receipts written before the claim time was recorded fall back to their
 * creation time.
 */
export function inboundReclaimVerdict(
  row: InboundReceiptRow | null,
  nowMs: number,
): 'failed' | 'abandoned' | 'in_progress' | 'duplicate' {
  if (!row) return 'duplicate';
  if (row.status === 'failed') return 'failed';
  if (row.status !== 'processing' || row.message_id) return 'duplicate';
  const since = Date.parse(receiptClaimedAt(row) ?? row.created_at ?? '');
  if (!Number.isFinite(since)) return 'duplicate';
  return nowMs - since > INBOUND_CLAIM_LEASE_MS ? 'abandoned' : 'in_progress';
}

/**
 * Bale numbers the messages of every bot from one, and a connection outlives
 * its bot: the receipt of this number may be another message's, the former
 * bot's. Receipts from before the time was kept are older than the message.
 */
function isOfAnotherMessage(row: InboundReceiptRow | null, input: NormalizedInboundMessage): boolean {
  if (!row || !input.sentAt || input.providerEventId.includes(':')) return false;
  if (!isBotProvider(input.provider) || botProvider(input.provider).dialect !== 'telegram-bot') return false;
  const sentAt = row.payload?.sent_at;
  return typeof sentAt === 'string'
    ? sentAt !== input.sentAt
    : Date.parse(row.created_at ?? '') < Date.parse(input.sentAt) - INBOUND_CLAIM_LEASE_MS;
}

/** The message, when whoever had it before us was gone between storing it and naming it on the receipt. */
async function storedBefore(sb: ServiceClient, conversationId: string, eventId: string): Promise<InsertedChannelMessage | null> {
  const { data, error } = await sb
    .from('conversation_messages')
    .select(INSERTED_COLUMNS)
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'contact')
    .eq('metadata->>channel_message_id', eventId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`message lookup failed: ${error.message}`);
  return data as InsertedChannelMessage | null;
}

export async function processInboundMessage(
  config: ServerConfig,
  received: NormalizedInboundMessage,
): Promise<InboundResult> {
  const sb = getServiceClient(config);
  let input = received;
  let takenOver = false;

  // 1. Idempotency gate — insert first, process only if we won the race.
  //    Column names below MUST match public.channel_inbound_events exactly.
  //    INSERT ... ON CONFLICT DO NOTHING rather than a plain INSERT: the
  //    unique index is consulted BEFORE any row is written, so a duplicate
  //    costs a read. The plain INSERT wrote the heap tuple and then aborted
  //    on the unique violation — a transaction id, WAL and a dead tuple for
  //    every re-delivered event (measured on PostgreSQL 16: 224 bytes of WAL
  //    per duplicate, versus none), and X's messages are handed over again
  //    for as long as an older one of the same look waits to be taken in.
  const claimedAt = new Date().toISOString();
  const claim = { claimed_at: claimedAt, ...(input.sentAt ? { sent_at: input.sentAt } : {}) };
  const { data: claimedRows, error: dedupeError } = await sb
    .from('channel_inbound_events')
    .upsert(
      {
        integration_id: input.integrationId,
        workspace_id: input.workspaceId,
        provider: input.provider,
        external_event_id: input.providerEventId,
        // The claim's time, read by the reclaim of an abandoned claim below.
        payload: claim,
        status: 'processing',
      },
      { onConflict: 'integration_id,external_event_id', ignoreDuplicates: true },
    )
    .select('id');
  if (dedupeError && dedupeError.code !== '23505') {
    throw new Error(`inbound dedupe failed: ${dedupeError.message}`);
  }
  if (dedupeError || !claimedRows?.length) {
    const { data: existing, error: existingError } = await sb
      .from('channel_inbound_events')
      .select('status, payload, created_at, message_id')
      .eq('integration_id', input.integrationId)
      .eq('external_event_id', input.providerEventId)
      .maybeSingle();
    if (existingError) throw new Error(`inbound dedupe lookup failed: ${existingError.message}`);
    if (isOfAnotherMessage(existing as InboundReceiptRow | null, input)) {
      return processInboundMessage(config, { ...received, providerEventId: `${received.providerEventId}:${Date.parse(input.sentAt!) / 1000}` });
    }
    const verdict = inboundReclaimVerdict(existing as InboundReceiptRow | null, Date.now());
    if (verdict === 'duplicate' || verdict === 'in_progress') return { status: verdict };

    // Compare-and-set on what was read, so two re-deliveries racing for the
    // same receipt cannot both take it.
    const row = existing as InboundReceiptRow;
    let reclaim = sb
      .from('channel_inbound_events')
      .update({ status: 'processing', last_error: null, processed_at: null, payload: claim })
      .eq('integration_id', input.integrationId)
      .eq('external_event_id', input.providerEventId)
      .eq('status', row.status);
    if (verdict === 'abandoned') {
      const previousClaim = receiptClaimedAt(row);
      reclaim = reclaim.is('message_id', null);
      reclaim = previousClaim
        ? reclaim.eq('payload->>claimed_at', previousClaim)
        : reclaim.is('payload->>claimed_at', null);
    }
    const { data: reclaimed, error: reclaimError } = await reclaim.select('id');
    if (reclaimError) throw new Error(`inbound retry claim failed: ${reclaimError.message}`);
    if (!reclaimed?.length) return { status: 'in_progress' };
    takenOver = true;
    if (verdict === 'abandoned') {
      console.warn('[channels] reclaimed an abandoned inbound event', {
        integrationId: input.integrationId,
        externalEventId: input.providerEventId,
      });
    }
  }

  const finish = async (status: string, detail: Record<string, unknown> = {}) => {
    await sb
      .from('channel_inbound_events')
      .update({ status, processed_at: new Date().toISOString(), ...detail })
      .eq('integration_id', input.integrationId)
      .eq('external_event_id', input.providerEventId);
  };

  try {
    const contactId = await ensureChannelContact(sb, input);
    // Blocked by the workspace: nothing is stored, answered or announced.
    if (contactId && await isVisitorBlocked(config, { workspaceId: input.workspaceId, contactId })) {
      await finish('ignored');
      return { status: 'ignored', contactId };
    }
    input = await inTheirConversation(sb, input, contactId);

    // Profile photo sync — best-effort, never blocks message processing.
    if (contactId && isBotProvider(input.provider)) {
      void import('./telegram/avatarSync.js')
        .then(({ syncTelegramContactAvatar }) =>
          syncTelegramContactAvatar(config, {
            workspaceId: input.workspaceId,
            integrationId: input.integrationId,
            contactId,
            telegramUserId: input.externalUserId,
            provider: input.provider,
          }),
        )
        .catch(() => undefined);
    }
    const { aiOwnsThread, menuTap } = await readInboundBotSettings(config, input);
    const conversation = await ensureChannelConversation(
      config,
      sb,
      input,
      contactId,
      aiOwnsThread ? { ai_state: 'ai_managed', managed_by_ai: true, ai_managed_by_ai: true } : {},
    );


    if (conversation.created) {
      void recordConversationEvent(config, {
        workspaceId: input.workspaceId,
        conversationId: conversation.id,
        eventType: 'created',
        actorType: 'visitor',
        actorId: null,
        payload: { source: input.provider },
      });
    }

    // NOTE: the "awaiting customer reply" resume does NOT happen here. It runs
    // after the message is committed AND after the provider flow has told us
    // whether this was real content or a menu tap — see below.


    let insertedMsg = takenOver ? await storedBefore(sb, conversation.id, input.providerEventId) : null;
    if (!insertedMsg) {
      const { data: insertedRow, error: msgError } = await sb
        .from('conversation_messages')
        .insert({
          conversation_id: conversation.id,
          body: input.text,
          sender_type: 'contact',
          metadata: {
            source: input.provider,
            channel: input.provider,
            channel_chat_id: input.externalChatId,
            channel_user_id: input.externalUserId,
            channel_message_id: input.providerEventId,
            // Guard for the outbound outbox trigger: never echo inbound back.
            channel_inbound: 'true',
            // On their way until the Channels Worker reports (telegram/mediaIngest.ts).
            // The name is kept for the file that does not come: the team is told which one it was.
            attachments: input.attachments?.length
              ? input.attachments.map(({ fileId, kind, fileName, mimeType }) => ({
                  fileId, kind, status: 'pending', ...(fileName ? { fileName } : {}), ...(mimeType ? { mimeType } : {}),
                }))
              : undefined,
            // A menu tap is stored as one (and as seen), so an AI answer on its
            // way to the question before it does not take it for a newer one
            // while the menu's screen is being made. The provider flow's
            // verdict below may correct it.
            ...menuTapMarks(menuTap),
          },
          ...(menuTap ? { seen_at: new Date().toISOString() } : {}),
        })
        .select(INSERTED_COLUMNS)
        .single();
      if (msgError) throw new Error(`message insert failed: ${msgError.message}`);
      insertedMsg = insertedRow as InsertedChannelMessage;
    }
    // The receipt names its message as soon as it exists: a claim abandoned
    // after this point (Core killed mid-way) is never reclaimed, so the
    // message is not stored twice.
    await sb
      .from('channel_inbound_events')
      .update({ message_id: insertedMsg.id })
      .eq('integration_id', input.integrationId)
      .eq('external_event_id', input.providerEventId);

    // "Last message received" on the channel's page: here, where the message
    // of every channel is stored, however it came (a webhook, or X's poll).
    await updateIntegration(config, input.integrationId, { last_inbound_at: new Date().toISOString() })
      .catch((err: Error) => console.warn('[channels] last message time not written:', err.message));

    // NOTE: the conversation `updated_at` bump happens after the provider
    // flow resolves, so pure menu navigation never re-floats the thread in
    // the operator inbox.
    // Guarded: an unchanged contact_id — every later message of the same
    // thread — matches no row and writes nothing, instead of a new row
    // version per inbound message. (contactId is a contacts.id UUID.) Without
    // one (the contact could not be created) the conversation keeps its own.
    if (contactId) {
      await sb
        .from('conversations')
        .update({ contact_id: contactId })
        .eq('id', conversation.id)
        .or(`contact_id.is.null,contact_id.neq.${contactId}`);
    }


    // Media persistence — provider-specific, best-effort, non-fatal. The
    // DOWNLOAD happens in the Channels Worker (Core performs no provider
    // network I/O).
    if (isBotProvider(input.provider) && input.attachments?.length) {
      try {
        const { requestTelegramMediaFetch } = await import('./telegram/mediaIngest.js');
        await requestTelegramMediaFetch(config, {
          provider: input.provider,
          workspaceId: input.workspaceId,
          integrationId: input.integrationId,
          conversationId: conversation.id,
          messageId: insertedMsg.id,
          attachments: input.attachments,
        });
      } catch (mediaErr) {
        console.warn('[channels] media fetch enqueue error:', mediaErr?.message || mediaErr);
      }
    }


    // Telegram-specific: slash commands (/start /help /human /new) get an
    // inline reply and never reach the AI; the handling-mode gate (human_only
    // vs entitlement-gated ai_first) is resolved here too.
    let aiAllowed = true;
    let telegramCommandHandled = false;
    let replyLocale: string | null = input.senderLanguage;
    let menuCommand: string | null = null;
    let aiPromptOverride: string | null = null;
    if (isBotProvider(input.provider)) {
      const flow = await handleTelegramInboundFlow(config, input, conversation.id);
      aiAllowed = flow.aiAllowed;
      telegramCommandHandled = flow.handled;
      replyLocale = flow.locale;
      menuCommand = flow.command ?? null;
      aiPromptOverride = flow.aiPrompt ?? null;
      console.log('[channels] telegram ai gate', {
        workspaceId: input.workspaceId,
        aiAllowed,
        commandHandled: telegramCommandHandled,
        locale: replyLocale,
      });
    }

    // Menu/command taps are navigation, not conversation content. They are
    // flagged (and pre-marked as seen) so they never raise an unread badge,
    // never re-float the thread, and never notify the operator — the Inbox
    // only renders them as a compact activity strip once the thread is open.
    // The insert above marked what it could read; the flow has the last word.
    // A tap the AI answers in the menu's place (its screen could not be sent)
    // is the customer's words, like any question.
    const answeredAsWords = aiOwnsThread && aiAllowed && !telegramCommandHandled && !aiPromptOverride;
    const tap = answeredAsWords ? null : menuCommand;
    if (tap !== menuTap) {
      const { data: now } = input.attachments?.length
        // Its files may have been reported since it was stored.
        ? await sb.from('conversation_messages').select('metadata').eq('id', insertedMsg.id).maybeSingle()
        : { data: null };
      const known = (now as { metadata?: Record<string, unknown> } | null)?.metadata ?? insertedMsg.metadata ?? {};
      const unmarked = Object.fromEntries(Object.entries(known).filter(([key]) => !(key in menuTapMarks('any'))));
      insertedMsg.metadata = { ...unmarked, ...menuTapMarks(tap) };
      insertedMsg.seen_at = menuCommand ? insertedMsg.seen_at ?? new Date().toISOString() : null;
      await sb
        .from('conversation_messages')
        .update({ metadata: insertedMsg.metadata, seen_at: insertedMsg.seen_at })
        .eq('id', insertedMsg.id);
    }

    // Real content touches the thread's updated_at, and the touch returns the
    // status it found (as the widget's does), so the lifecycle below only
    // sends the transition that can apply. A message that landed in a
    // conversation the inactivity close ended while it was on its way (the
    // close committed between the match above and the insert, whose foreign
    // key waited for it) brings that conversation back within the channel
    // grace, and the lifecycle, the AI and routing run from the restored
    // status, as if the close had not happened (migration 286). A menu tap
    // does no touch and brings nothing back.
    let touchedStatus: string | null = null;
    if (!menuCommand) {
      const { data: touched } = await sb
        .from('conversations')
        .update({ updated_at: new Date().toISOString() })
        .eq('id', conversation.id)
        .select('status')
        .maybeSingle();
      touchedStatus = typeof touched?.status === 'string' ? touched.status : null;
      if (touchedStatus === 'closed') {
        const restored = await reopenAfterIdleCloseRace(config, sb, {
          workspaceId: input.workspaceId,
          conversationId: conversation.id,
          messageId: insertedMsg.id,
          graceSeconds: INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS,
        });
        if (restored) touchedStatus = restored;
      }
    }

    // Customer replied on a channel thread parked as "awaiting reply", or on a
    // thread the operator had marked resolved — put it back in the active queue. Runs AFTER the message is committed and AFTER
    // the menu router verdict, so a `/start` or menu-keyboard tap (navigation,
    // not content) can never un-park a thread. Provider status/echo events
    // never reach this far: they are dropped by the normalizers.
    const lifecycle = await applyInboundConversationLifecycle(config, {
      workspaceId: input.workspaceId,
      conversationId: conversation.id,
      source: input.provider,
      messageId: insertedMsg.id,
      knownStatus: touchedStatus,
      message: {
        senderType: insertedMsg.sender_type,
        direction: 'inbound',
        text: input.text,
        attachmentCount: input.attachments?.length ?? 0,
        isMenuEvent: Boolean(menuCommand),
      },
    });


    // Inbox realtime — identical envelope to widget traffic. Menu taps stay
    // silent: no realtime ping, no operator notification.
    if (!menuCommand) {
      publishConversationEvent(
        config,
        input.workspaceId,
        conversation.id,
        buildMessageEnvelope(insertedMsg),
      ).catch(() => {});

      // NATIVE PUSH — canonical, channel-agnostic trigger. Runs only after
      // the message row is committed, is fire-and-forget, never throws, and
      // is idempotent per messageId, so a provider re-delivery of the same
      // event cannot produce a second notification.
      void notifyInboundMessage(config, {
        workspaceId: input.workspaceId,
        conversationId: conversation.id,
        messageId: insertedMsg.id,
        text: input.text,
        senderName: input.senderName || input.senderUsername || null,
        channel: input.provider,
        attachmentCount: input.attachments?.length ?? 0,
      });
    }



    // AI Agent runs through the SAME entry point as the widget, so mode,
    // human-takeover blocking and safety gates behave identically. Telegram
    // additionally requires ai_first (entitlement-gated) mode and skips this
    // for recognized slash commands, which are already answered above. It is
    // asked what the customer wrote, never what the team is told about it.
    const question = aiPromptOverride || sanitizeText(input.ownText ?? input.text, AI_QUESTION_LENGTH);
    if (aiAllowed && !telegramCommandHandled && question) {
      void maybeRunAiAssistantAfterVisitorMessage(config, {
        workspaceId: input.workspaceId,
        conversationId: conversation.id,
        visitorMessageId: insertedMsg.id,
        question,
        locale: replyLocale || undefined,
        menuTap: Boolean(aiPromptOverride),
      })
        .then((r) => {
          if (isBotProvider(input.provider)) console.log(`[channels] ${input.provider} ai result`, r);
        })
        .catch((e) => console.warn('[channels] AI engine error:', e?.message || e));
    }


    // Chat routing: real content on a thread nobody has, which no AI will
    // answer (AI off or suggest-only, Telegram's human-only handling, or
    // auto-reply-when-offline while the team is online), gets an operator
    // now — the same rule as the widget. A menu tap is navigation, not a
    // request for a person; a message the away screen answered is one, and
    // waits for whoever comes first. A message that is nothing but our note
    // to the team (a story, something no chat can show) is theirs.
    if (!menuCommand) {
      void routeHumanBoundConversation(config, {
        workspaceId: input.workspaceId,
        conversationId: conversation.id,
        platformAiOff: aiAllowed && (question || !input.notice) ? undefined : true,
        reopened: lifecycle.transition === 'reopened_resolved',
        fileOnly: !(aiPromptOverride || input.text.trim()),
      });
    }

    await finish('processed', {
      conversation_id: conversation.id,
      contact_id: contactId,
      message_id: insertedMsg.id,
    });

    return {
      status: 'processed',
      conversationId: conversation.id,
      messageId: insertedMsg.id,
      contactId: contactId ?? undefined,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await finish('failed', { last_error: message.slice(0, 500) });
    throw err;
  }
}

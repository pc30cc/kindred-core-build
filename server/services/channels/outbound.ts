/**
 * Outbound delivery intents.
 *
 * DURABILITY MODEL — read this before changing anything here:
 *
 * The delivery intent is created by the DATABASE, inside the same transaction
 * that commits the canonical message (trigger `trg_channel_enqueue_outbound`,
 * migration 049). That is the crash-safe boundary: if the canonical message
 * exists, the `channel_jobs` row exists too. Node can die at any instant
 * without losing a reply, and the operator's request never waits on Telegram.
 * A reply that carries a file is the exception: Core queues it on the request
 * path, with its text as the caption (mediaOutbound.ts, migration 324).
 *
 * This module therefore performs NO enqueue on the request path. It only
 * offers a reconciliation backstop used by tests and by the Super Admin
 * "resend" action for environments where the trigger has not been applied.
 *
 * STOPPED CHANNELS. A channel the plan no longer has (simple billing phase 4,
 * design §6; only while billing locks are on) or that the workspace switched
 * off in Plugins (plugins/pause.ts) sends nothing, its settings kept:
 *   - whoever writes a reply asks `channelOutboundStop` BEFORE writing it: an
 *     operator is refused (403 `plan_locked` or `plugin_paused`), the AI's
 *     message is stored for the team and not queued (ai-agent/responder.ts);
 *   - bot screens ask in providerActions.ts;
 *   - a reply that got past the question is taken back by the reconciliation
 *     below, and what was already waiting when the switch was turned off by
 *     `cancelStoppedDeliveries`. Both say on the message that it never went,
 *     so the chat counts as waiting for an answer again.
 * What cannot be read stops nothing.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { botJobType, cancelWaitingDeliveries, CHAT_OUTBOUND_JOB_TYPES, enqueueChannelJob } from './jobs.js';
import { isBotProvider } from '../../../shared/channels/botProviders.js';
import { channelStopBody, channelStopReason, type ChannelStopReason } from '../plugins/pause.js';
import { publishOperatorEvent } from '../realtime/publish.js';

export type OutboundIntentResult = 'not_a_channel_conversation' | 'already_enqueued' | 'enqueued' | ChannelStopReason;

/**
 * Why a reply in this conversation must not leave the platform: the plan has
 * stopped its channel, or the workspace switched it off. Null when it may. A
 * widget conversation is never stopped. Never throws (fail open).
 */
export async function channelOutboundStop(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; provider?: string | null },
): Promise<ChannelStopReason | null> {
  try {
    let provider: string;
    if (input.provider !== undefined) {
      // The caller already read metadata->>channel: no second read.
      provider = String(input.provider ?? '');
    } else {
      const { data: conversation } = await getServiceClient(config)
        .from('conversations')
        .select('metadata')
        .eq('id', input.conversationId)
        .eq('workspace_id', input.workspaceId)
        .maybeSingle();
      provider = String(((conversation as { metadata?: Record<string, unknown> | null } | null)?.metadata ?? {}).channel ?? '');
    }
    if (!isBotProvider(provider)) return null;
    return await channelStopReason(config, input.workspaceId, provider);
  } catch {
    return null;
  }
}

/** The 403 body a sender answers with when `channelOutboundStop` says so. */
export const channelStoppedBody = channelStopBody;

/** Ids per read or write, so the request stays short however many are waiting. */
const MARK_CHUNK = 100;

function chunksOf<T>(items: T[]): T[][] {
  const chunks: T[][] = [];
  for (let i = 0; i < items.length; i += MARK_CHUNK) chunks.push(items.slice(i, i + MARK_CHUNK));
  return chunks;
}

/** Says on each reply that it never reached the customer, and tells the open panels. */
export async function markRepliesUnsent(
  config: ServerConfig,
  input: { workspaceId: string; messageIds: string[]; reason: ChannelStopReason | 'attachment_fetch_failed' },
): Promise<void> {
  const sb = getServiceClient(config);
  const newestOf = new Map<string, string>();
  for (const ids of chunksOf(input.messageIds)) {
    const { data, error } = await sb
      .from('conversation_messages')
      .select('id, conversation_id, metadata')
      .in('id', ids);
    if (error) throw new Error(error.message);
    for (const row of (data ?? []) as Array<{ id: string; conversation_id: string; metadata: Record<string, unknown> | null }>) {
      const { error: writeError } = await sb
        .from('conversation_messages')
        .update({
          metadata: {
            ...row.metadata,
            channel_delivery: 'failed',
            channel_delivery_error: input.reason,
            channel_delivery_at: new Date().toISOString(),
          },
        })
        .eq('id', row.id);
      if (writeError) throw new Error(writeError.message);
      newestOf.set(row.conversation_id, row.id);
    }
  }
  for (const [conversationId, messageId] of newestOf) {
    void publishOperatorEvent(config, {
      kind: 'conversation_updated',
      conversation_id: conversationId,
      workspace_id: input.workspaceId,
      actor_id: null,
      changes: {},
      reason: 'outbound_delivery_failed',
      message_id: messageId,
      updated_at: new Date().toISOString(),
    });
  }
}

/**
 * Ends what was still on its way out when a bot or a mailbox was switched
 * off. It would otherwise reach the customer after the switch, or all at once
 * the day the plugin is switched on again. A job the worker already holds is
 * the worker's to end: it looks at the switch once more before it sends.
 */
export async function cancelStoppedDeliveries(
  config: ServerConfig,
  input: { workspaceId: string; integrationId: string; reason: ChannelStopReason },
): Promise<void> {
  const sb = getServiceClient(config);
  const cancelled = await cancelWaitingDeliveries(sb, input);
  const idsOf = (jobs: typeof cancelled, key: string): string[] =>
    jobs.map((job) => job.payload?.[key]).filter((id): id is string => typeof id === 'string' && id !== '');

  // Mail first: its payload's `message_id` is the RFC header, not a row of ours.
  for (const ids of chunksOf(idsOf(cancelled, 'email_message_id'))) {
    const { error } = await sb
      .from('email_messages')
      .update({ delivery_status: 'failed', delivery_error: input.reason })
      .eq('workspace_id', input.workspaceId)
      .eq('delivery_status', 'queued')
      .in('id', ids);
    if (error) throw new Error(error.message);
  }
  await markRepliesUnsent(config, {
    workspaceId: input.workspaceId,
    messageIds: idsOf(cancelled.filter((job) => CHAT_OUTBOUND_JOB_TYPES.includes(job.job_type)), 'message_id'),
    reason: input.reason,
  });
}

/**
 * Super Admin's "Retry": failed jobs run again from where they stopped. What
 * went out stays written on the job and is not sent twice. The provider's
 * "no" of the earlier run goes, and so does "not delivered" under the reply:
 * the report of the new run could not replace it, and the team would send
 * the reply again. Returns how many were queued.
 */
export async function requeueFailedJobs(config: ServerConfig, jobIds: string[]): Promise<number> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('channel_jobs').select('id, job_type, payload').in('id', jobIds).eq('status', 'failed');
  if (error) throw new Error(error.message);
  let requeued = 0;
  for (const job of (data ?? []) as Array<{ id: string; job_type: string; payload: Record<string, unknown> | null }>) {
    const payload = { ...job.payload };
    delete payload.outbound_refused;
    if (isChatReply(job.job_type) && payload.message_id) {
      await takeBackUnsent(sb, String(payload.message_id));
    }
    const now = new Date().toISOString();
    const { data: queued, error: writeError } = await sb
      .from('channel_jobs')
      .update({
        status: 'pending',
        payload,
        attempt_count: 0,
        available_at: now,
        claim_token: null,
        claim_expires_at: null,
        last_error: null,
        updated_at: now,
      })
      .eq('id', job.id)
      .eq('status', 'failed')
      .select('id');
    if (writeError) throw new Error(writeError.message);
    requeued += queued?.length ?? 0;
  }
  return requeued;
}

const isChatReply = (jobType: string): boolean => (CHAT_OUTBOUND_JOB_TYPES as readonly string[]).includes(jobType);

async function takeBackUnsent(sb: ReturnType<typeof getServiceClient>, messageId: string): Promise<void> {
  const { data, error } = await sb.from('conversation_messages').select('metadata').eq('id', messageId).maybeSingle();
  if (error) throw new Error(error.message);
  const metadata = { ...(data as { metadata: Record<string, unknown> | null } | null)?.metadata };
  if (metadata.channel_delivery !== 'failed') return;
  delete metadata.channel_delivery;
  delete metadata.channel_delivery_error;
  const { error: writeError } = await sb.from('conversation_messages').update({ metadata }).eq('id', messageId);
  if (writeError) throw new Error(writeError.message);
}

/**
 * Backstop: ensures a delivery intent exists for an already-committed
 * canonical message. Idempotent — the unique index on
 * (payload->>'message_id') makes a duplicate insert a no-op.
 */
export async function ensureOutboundIntent(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; messageId: string; body: string },
): Promise<OutboundIntentResult> {
  const sb = getServiceClient(config);

  const { data: conversation } = await sb
    .from('conversations')
    .select('metadata')
    .eq('id', input.conversationId)
    .maybeSingle();

  const metadata = ((conversation as { metadata?: Record<string, unknown> | null } | null)?.metadata ?? {}) as Record<string, unknown>;
  const provider = String(metadata.channel ?? '');
  if (!isBotProvider(provider)) return 'not_a_channel_conversation';
  const jobType = botJobType(provider, 'outbound_message');

  const integrationId = metadata.channel_integration_id as string | undefined;
  const chatId = metadata.channel_chat_id as string | undefined;
  if (!integrationId || !chatId) return 'not_a_channel_conversation';

  // A stopped channel sends nothing: the intent the trigger queued with the
  // message is cancelled (if the worker has not claimed it yet), none is added.
  const stopped = await channelStopReason(config, input.workspaceId, provider);
  if (stopped) {
    const { data: cancelled } = await sb
      .from('channel_jobs')
      .update({ status: 'cancelled', last_error: stopped, updated_at: new Date().toISOString() })
      .in('job_type', [botJobType(provider, 'outbound_message'), botJobType(provider, 'outbound_media')])
      .filter('payload->>message_id', 'eq', input.messageId)
      .eq('status', 'pending')
      .select('id');
    if (cancelled?.length) {
      await markRepliesUnsent(config, { workspaceId: input.workspaceId, messageIds: [input.messageId], reason: stopped });
    }
    return stopped;
  }

  const { data: existing } = await sb
    .from('channel_jobs')
    .select('id')
    .in('job_type', [botJobType(provider, 'outbound_message'), botJobType(provider, 'outbound_media')])
    .filter('payload->>message_id', 'eq', input.messageId)
    .limit(1)
    .maybeSingle();
  if (existing) return 'already_enqueued';

  try {
    await enqueueChannelJob(sb, {
      provider,
      jobType,
      workspaceId: input.workspaceId,
      integrationId,
      payload: {
        chat_id: chatId,
        text: input.body,
        message_id: input.messageId,
        conversation_id: input.conversationId,
      },
    });
    return 'enqueued';
  } catch (err) {
    // A unique-violation means the DB trigger already created the intent.
    const message = (err as { message?: unknown } | null)?.message;
    if (typeof message === 'string' && message.includes('duplicate key')) return 'already_enqueued';
    throw err;
  }
}

/**
 * Reconciles the durable delivery intent for an operator reply and reports
 * whether the send was ACCEPTED by the transport.
 *
 * Success boundary (per project semantics): a widget conversation has no
 * provider hop, so it is accepted as soon as the message row exists. For a bot
 * channel (Telegram / Bale / WhatsApp / Instagram) acceptance means a durable
 * `channel_jobs` row exists — created by the DB trigger in the message's own
 * transaction, or by this backstop. Actual provider HTTP delivery is the
 * Channels Worker's retrying concern and is deliberately NOT awaited.
 */
export async function dispatchOutboundIfChannelConversation(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; messageId: string; body: string },
): Promise<{ accepted: boolean; result: OutboundIntentResult | 'failed' }> {
  if (!input.body?.trim()) return { accepted: true, result: 'not_a_channel_conversation' };
  try {
    const result = await ensureOutboundIntent(config, input);
    return { accepted: result !== 'plan_locked' && result !== 'plugin_paused', result };
  } catch (err) {
    console.warn('[channels] outbound reconciliation failed:', (err as Error).message);
    return { accepted: false, result: 'failed' };
  }
}


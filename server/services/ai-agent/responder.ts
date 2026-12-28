/**
 * AI Agent — visitor-facing responder.
 *
 * Persists an `ai` sender_type message into conversation_messages and fans
 * it out via the standard realtime envelope. Used by both auto-reply and
 * handoff paths so the wire format stays identical to operator messages.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  publishConversationEvent,
  buildMessageEnvelope,
} from '../realtime/publish.js';
import { channelOutboundStop, ensureOutboundIntent } from '../channels/outbound.js';
import { maybeQueueTelegramOfflineScreen } from '../channels/telegram/offlineDelivery.js';
import { resolveWorkspaceAgentLogoUrl, type AgentSettings } from './settings.js';
import { isHandoffOfflineMessage } from './runtime/templates.js';
import type { OrderStatusCard } from './commerce-tools/orderCard.js';
import { SHOP_META_KEY, type ShopMeta } from '../../../shared/widgetShop.js';

export interface InsertAiMessageInput {
  workspaceId: string;
  conversationId: string;
  body: string;
  source: 'ai_agent' | 'ai_agent_intro' | 'ai_agent_handoff' | 'ai_agent_fallback';
  runId?: string | null;
  mode?: string | null;
  kbArticleIds?: string[];
  qnaIds?: string[];
  confidence?: number | null;
  /** The run's (logRun), not the message's: its row goes to the visitor and the inbox (services/ai/modelNames.ts). */
  provider?: string | null;
  model?: string | null;
  handoff?: boolean;
  agentName?: string | null;
  agentLogoUrl?: string | null;
  /** Answer-strategy decision type — read back by the retrieval query builder. */
  decisionType?: string | null;
  /** The turn was about the business (answerStrategy.ts): the next one reads it here (engine/retrievalStage.ts). */
  requiresBusinessKnowledge?: boolean;
  /**
   * The order this reply answered about (commerce-tools/orderCard.ts). Stored
   * as `metadata.kind = 'order_status'` + `metadata.order`; without one the
   * metadata is exactly what it always was.
   */
  orderCard?: OrderStatusCard | null;
  /** The products and the coupon this reply names (commerce-tools/shopCards.ts), as `metadata.shop`; beside any `kind`. */
  shop?: ShopMeta | null;
  /** The client's id for the request behind this message; unique in its conversation (migration 070). */
  clientMessageId?: string | null;
}

export async function insertAiMessage(
  config: ServerConfig,
  input: InsertAiMessageInput,
): Promise<{
  id: string | null;
  error?: string;
  /** The inserted row, as selected (a caller echoing it: POST /message's intro_message). */
  row?: Record<string, unknown> | null;
  /** The agent's logo link the realtime envelope carried. */
  senderAvatar?: string | null;
}> {
  const sb = getServiceClient(config);
  // A channel the plan stopped or the workspace switched off sends nothing.
  // Its message is stored for the team as not delivered, rather than queued
  // by the outbound trigger only to fail.
  const stopped = await channelOutboundStop(config, {
    workspaceId: input.workspaceId,
    conversationId: input.conversationId,
  });
  const offlineScreenQueued = input.handoff === true && !stopped
    ? await maybeQueueTelegramOfflineScreen(config, {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
          resolvedVisitorBody: input.body,
      }).catch(() => false)
    : false;
  const metadata: Record<string, unknown> = {
    source: input.source,
    run_id: input.runId ?? null,
    mode: input.mode ?? null,
    kb_article_ids: input.kbArticleIds ?? [],
    qna_ids: input.qnaIds ?? [],
    confidence: input.confidence ?? null,
    handoff: !!input.handoff,
    agent_name: input.agentName ?? null,
    // agent_logo_url is deliberately NOT snapshotted into message metadata.
    // It is a provider-specific URL, and a snapshot inside a row would
    // outlive the provider that produced it — the very staleness the
    // key-only model removes. Readers derive the agent's logo from
    // ai_agent_settings.metadata.ai_avatar_storage_key at render time.
    decision_type: input.decisionType ?? null,
    answer_strategy: {
      decision_type: input.decisionType ?? null,
      ...(input.requiresBusinessKnowledge === undefined ? {} : { requires_business_knowledge: input.requiresBusinessKnowledge }),
    },
    // The widget's header stops promising an answer in minutes above it (runtime.js headerPresence).
    ...(isHandoffOfflineMessage(input.body) ? { reason: 'nobody_online' } : {}),
    ...(offlineScreenQueued ? { channel_delivery_skip: 'true', telegram_offline_screen: true } : {}),
    ...(stopped
      ? { channel_delivery_skip: 'true', channel_delivery: 'failed', channel_delivery_error: stopped }
      : {}),
    // Only templates that draw the card read these; every other reader (the
    // default widget, the inbox, channels, the apps) shows the body.
    ...(input.orderCard ? { kind: 'order_status', order: input.orderCard } : {}),
    ...(input.shop ? { [SHOP_META_KEY]: input.shop } : {}),
    ...(input.clientMessageId ? { client_message_id: input.clientMessageId } : {}),
  };

  const { data: row, error } = await sb
    .from('conversation_messages')
    .insert({
      conversation_id: input.conversationId,
      body: input.body,
      sender_type: 'ai',
      metadata,
    })
    .select('id, conversation_id, sender_type, body, created_at, metadata, seen_at')
    .single();

  if (error) {
    console.warn('[ai-agent] insertAiMessage failed:', error.message);
    return { id: null, error: error.message };
  }

  // Bump conversation updated_at so inbox ordering reflects the AI reply.
  await sb
    .from('conversations')
    .update({ updated_at: new Date().toISOString() })
    .eq('id', input.conversationId);

  // The DB trigger is the crash-safe primary path. Reconcile here as a
  // compatibility backstop for deployments whose channel trigger has not yet
  // been migrated to accept sender_type='ai'. The message-id unique index
  // keeps this idempotent when the trigger already created the job.
  if (!offlineScreenQueued && !stopped) {
    try {
      await ensureOutboundIntent(config, {
        workspaceId: input.workspaceId,
        conversationId: input.conversationId,
        messageId: row.id,
        body: input.body,
      });
    } catch (e) {
      console.warn('[ai-agent] outbound reconciliation failed:', e?.message || e);
    }
  }

  // Realtime fan-out: same envelope as operator messages.
  //
  // The envelope MUST carry the sender identity. The widget draws the avatar
  // from `sender_avatar`, and its only fallback is a `metadata.agent_logo_url`
  // snapshot — which this path deliberately no longer writes, because a URL
  // frozen into a row names one storage provider and stops being true the
  // moment a new one is promoted. So the link is DERIVED here from the
  // agent's storage key and put on the envelope, exactly as
  // buildMessageEnvelope's own contract requires of every caller that
  // inserts an agent message. Without it a live AI reply renders with no
  // logo until the visitor reloads and /poll re-enriches it.
  let senderAvatar: string | null = null;
  try {
    senderAvatar = (await resolveWorkspaceAgentLogoUrl(config, input.workspaceId))
      ?? input.agentLogoUrl
      ?? null;
    await publishConversationEvent(
      config,
      input.workspaceId,
      input.conversationId,
      buildMessageEnvelope({
        ...(row as Parameters<typeof buildMessageEnvelope>[0]),
        sender_name: input.agentName ?? null,
        sender_avatar: senderAvatar,
      }),
    );
  } catch (e) {
    console.warn('[ai-agent] publish AI message failed:', e?.message || e);
  }

  return { id: row?.id || null, row: (row as Record<string, unknown> | null) ?? null, senderAvatar };
}

/**
 * The agent's display identity for a reply.
 *
 * `agentLogoUrl` reads the legacy `agent_logo_url` column, which the avatar
 * upload route clears — so it is normally NULL and exists only as a fallback
 * for a workspace that still has an operator-typed value there. The real
 * link is derived from `metadata.ai_avatar_storage_key` at publish time by
 * insertAiMessage(); nothing should treat this field as authoritative.
 */
export function deriveAgentDisplay(settings: AgentSettings): {
  agentName: string;
  agentLogoUrl: string | null;
} {
  return {
    agentName: settings.agent_name || 'AI Assistant',
    agentLogoUrl: settings.agent_logo_url || null,
  };
}

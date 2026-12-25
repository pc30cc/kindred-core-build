/**
 * ASYNC PROVIDER DELIVERY STATUS → canonical message metadata.
 *
 * A NARROW path, deliberately separate from the inbound-message pipeline:
 * a delivery receipt is not a customer turn. It can only ever patch
 * `conversation_messages.metadata` of the OUTBOUND message it names, and it
 * correlates STRICTLY by provider message id (`metadata.channel_message_id`,
 * written by /internal/channels/outbound-result at send time) — never by
 * conversation, contact or "latest message" guessing.
 *
 * Effects it may have:
 *   • move the delivery state up the success ladder (sent → delivered → read);
 *   • mark a terminal async failure, which makes the message stop counting as
 *     a qualified customer-facing answer, so derived Needs Reply comes back.
 * Effects it may NEVER have: opening/resuming a conversation, creating a
 * message, touching operator unread counters, triggering AI routing.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { IN_LIST_CHUNK } from '../../lib/chunkedIn.js';
import { publishOperatorEvent } from '../realtime/publish.js';
import { recordOutboundRefusal } from './integrations.js';
import {
  resolveDeliveryTransition,
  type WhatsAppDeliveryStatus,
} from './whatsapp/deliveryStatus.js';

export type DeliveryStatusOutcome =
  | 'applied'
  | 'terminal_failure'
  | 'ignored_duplicate'
  | 'ignored_out_of_order'
  | 'ignored_already_terminal'
  | 'ignored_not_failable'
  | 'unknown_message';

/** Meta puts at most this many updates in one webhook body. */
const MAX_STATUSES_PER_BODY = 1000;

/** The characters a provider's message id is made of. Anything else names no message of ours. */
const PROVIDER_MESSAGE_ID = /^[\w.:=+/-]{1,512}$/;

type SentMessage = { id: string; conversation_id: string; metadata: Record<string, unknown> | null };

/**
 * This workspace's sent messages by their provider id, in one read. Another
 * workspace's are never returned: a webhook can never be allowed to patch
 * another tenant's data.
 */
async function sentMessagesByProviderId(
  config: ServerConfig,
  workspaceId: string,
  providerMessageIds: string[],
): Promise<Map<string, SentMessage>> {
  const ids = [...new Set(providerMessageIds)].filter((id) => PROVIDER_MESSAGE_ID.test(id));
  if (!ids.length) return new Map();
  // Served by conversation_messages_channel_message_id_idx (migration 382).
  const { data, error } = await getServiceClient(config)
    .from('conversation_messages')
    .select('id, conversation_id, metadata, conversations!inner(workspace_id)')
    .in('metadata->>channel_message_id', ids)
    .eq('conversations.workspace_id', workspaceId);
  if (error) throw new Error(error.message);
  const messages = new Map<string, SentMessage>();
  for (const row of (data ?? []) as unknown as SentMessage[]) {
    const id = String(row.metadata?.channel_message_id ?? '');
    if (!messages.has(id)) messages.set(id, row);
  }
  return messages;
}

/**
 * Applies the receipts of one webhook body, in the order it lists them.
 *
 * Throws, after the rest is applied, when the database did not take one: the
 * caller must not acknowledge the body then. Applying it again is harmless.
 */
export async function applyProviderDeliveryStatuses(
  config: ServerConfig,
  input: {
    provider: string;
    workspaceId: string;
    integrationId: string;
    statuses: WhatsAppDeliveryStatus[];
  },
): Promise<DeliveryStatusOutcome[]> {
  const outcomes: DeliveryStatusOutcome[] = [];
  if (!input.statuses.length) return outcomes;

  const statuses = input.statuses.slice(0, MAX_STATUSES_PER_BODY);
  if (statuses.length < input.statuses.length) {
    console.warn(
      `[channels] integration ${input.integrationId}: a webhook body carried ${input.statuses.length} delivery statuses; only the first ${MAX_STATUSES_PER_BODY} are read`,
    );
  }

  const sb = getServiceClient(config);
  let notSaved = 0;

  // A few at a time, each read right before it is written: a receipt of the
  // same message may be on its way in another body.
  for (let i = 0; i < statuses.length; i += IN_LIST_CHUNK) {
    const chunk = statuses.slice(i, i + IN_LIST_CHUNK);
    // ── Correlation: provider message id only. ──────────────────────────
    let messages: Map<string, SentMessage>;
    try {
      messages = await sentMessagesByProviderId(config, input.workspaceId, chunk.map((status) => status.providerMessageId));
    } catch (err) {
      notSaved += chunk.length;
      console.error('[channels] delivery status lookup failed:', (err as Error).message);
      continue;
    }

    for (const status of chunk) {
      const message = messages.get(status.providerMessageId);
      if (!message) {
        outcomes.push('unknown_message');
        continue;
      }

      try {
        const previousMetadata = message.metadata ?? {};
        const transition = resolveDeliveryTransition(
          previousMetadata.channel_delivery as string | undefined,
          status.status,
        );

        if (transition.apply === false) {
          const reason = transition.reason;
          outcomes.push(
            reason === 'duplicate'
              ? 'ignored_duplicate'
              : reason === 'out_of_order'
                ? 'ignored_out_of_order'
                : reason === 'already_terminal'
                  ? 'ignored_already_terminal'
                  : 'ignored_not_failable',
          );
          continue;
        }

        const metadata = { ...previousMetadata };
        metadata.channel_delivery = transition.status;
        metadata.channel_delivery_at = new Date().toISOString();
        metadata.channel_delivery_source = 'provider_status';
        if (status.occurredAt) metadata.channel_delivery_status_at = status.occurredAt;
        if (transition.terminalFailure && status.errorCode) {
          metadata.channel_delivery_error = status.errorCode;
        } else if (!transition.terminalFailure) {
          delete metadata.channel_delivery_error;
        }

        const { error: writeError } = await sb
          .from('conversation_messages')
          .update({ metadata })
          .eq('id', message.id);
        if (writeError) throw new Error(writeError.message);
        // The body's next receipt of this message starts from here.
        message.metadata = metadata;

        if (transition.terminalFailure) {
          outcomes.push('terminal_failure');
          // Needs Reply is derived on read, so the Inbox only needs to know it
          // must recompute this conversation. Success-ladder moves publish
          // NOTHING: they cannot change Needs Reply and would be realtime noise.
          void publishOperatorEvent(config, {
            kind: 'conversation_updated',
            conversation_id: message.conversation_id,
            workspace_id: input.workspaceId,
            actor_id: null,
            changes: {},
            reason: 'outbound_delivery_failed',
            message_id: message.id,
            updated_at: new Date().toISOString(),
          });
          // The receipt itself is saved; a repeat of the body would find it so.
          await recordOutboundRefusal(config, input.integrationId, `${input.provider}_${status.errorCode}`)
            .catch((err: Error) => console.error('[channels] outbound refusal not recorded:', err.message));
        } else {
          outcomes.push('applied');
        }
      } catch (err) {
        notSaved += 1;
        console.error('[channels] delivery status apply failed:', (err as Error).message);
      }
    }
  }

  if (notSaved) throw new Error(`${notSaved} delivery statuses not saved`);
  return outcomes;
}

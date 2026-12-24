/**
 * Telegram profile-photo sync — CORE SIDE (decision only, NO network).
 *
 * Core decides WHETHER a contact's avatar should be refreshed and queues an
 * `avatar_fetch` provider operation. The Channels Worker downloads the photo
 * on the unrestricted network and streams the bytes back to
 * `POST /internal/channels/media-ingest?kind=avatar`, where Core persists it
 * through the same storage service every other upload uses.
 *
 * Where a message does not say who wrote it (Instagram), the same operation
 * brings the customer's name and username (`applyMessengerProfile`).
 *
 * Hard rules (unchanged):
 * - Nothing derived from the bot token may ever reach a row, a log or a URL.
 * - Never throws: an avatar problem must never affect message processing.
 */

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { botProvider } from '../../../../shared/channels/botProviders.js';
import { publishOperatorEvent } from '../../realtime/publish.js';
import { isBareName, mayTakeMessengerName, messengerName, type NamedByMessenger } from '../customerName.js';
import { isContactBeingFetched, requestProviderOperation } from '../operations.js';
import { MAX_AVATAR_BYTES } from './mediaIngest.js';
import { sanitizeText } from './normalize.js';

/** Re-check the photo at most once per period — Telegram avatars rarely change. */
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A lookup that failed is asked again with a later message, not with each one. */
const RETRY_AFTER_MS = 30 * 60 * 1000;

export type TelegramAvatarSyncInput = {
  /** Bot provider that owns the account (telegram | bale). */
  provider?: string;
  workspaceId: string;
  integrationId: string;
  contactId: string;
  telegramUserId: string | null;
};

/** Never asked, or not for a while. A customer without a photo is not asked for one with every message. */
function isDue(checkedAt: unknown, afterMs = REFRESH_AFTER_MS): boolean {
  const at = typeof checkedAt === 'string' ? Date.parse(checkedAt) : NaN;
  return !Number.isFinite(at) || Date.now() - at > afterMs;
}

export async function syncTelegramContactAvatar(
  config: ServerConfig,
  input: TelegramAvatarSyncInput,
): Promise<void> {
  if (!input.telegramUserId) return;

  try {
    const provider = input.provider || 'telegram';
    const { supportsUserProfilePhotos, messagesNameSender } = botProvider(provider);
    // WhatsApp gives no photos and says the name itself: there is nothing to look up.
    if (!supportsUserProfilePhotos && messagesNameSender) return;
    const sb = getServiceClient(config);
    const { data: contact } = await sb
      .from('contacts')
      .select('id, name, metadata')
      .eq('id', input.contactId)
      // Same ownership scoping as the write side (mediaIngest.persistContactAvatar):
      // the decision to queue a fetch for this contact is made only for the
      // workspace that owns it.
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    if (!contact) return;
    const { name, metadata } = contact as { name: string | null; metadata: Record<string, unknown> | null };
    const photoIsDue = supportsUserProfilePhotos && isDue(metadata?.avatar_synced_at) && isDue(metadata?.avatar_failed_at, RETRY_AFTER_MS);
    // With the photo comes the name; on its own it is asked for only while there is none.
    const nameIsDue = !messagesNameSender && isBareName(name, input.telegramUserId) &&
      isDue(metadata?.channel_profile_at) && isDue(metadata?.channel_profile_failed_at, RETRY_AFTER_MS);
    if (!photoIsDue && !nameIsDue) return;
    if (await isContactBeingFetched(config, input.contactId)) return;

    await requestProviderOperation(config, {
      provider,
      operation: 'avatar_fetch',
      workspaceId: input.workspaceId,
      integrationId: input.integrationId,
      installationId: null,
      request: {
        contact_id: input.contactId,
        telegram_user_id: input.telegramUserId,
        max_bytes: MAX_AVATAR_BYTES,
      },
      maxAttempts: 2,
    });
  } catch (err) {
    // An avatar op of this contact still in flight (unique index) or a queue
    // problem must never disturb message processing.
    console.warn(
      '[telegram-avatar] sync skipped:',
      redactToken(err instanceof Error ? err.message : String(err)),
    );
  }
}

/**
 * Records that the provider reported no usable photo, so we do not hammer the
 * API on every inbound message.
 */
export async function markAvatarChecked(config: ServerConfig, contactId: string): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const { data: contact, error } = await sb.from('contacts').select('metadata').eq('id', contactId).maybeSingle();
    // The whole column is written: never from a row that was not read.
    if (error || !contact) return;
    await sb
      .from('contacts')
      .update({ metadata: { ...(contact.metadata || {}), avatar_synced_at: new Date().toISOString() } })
      .eq('id', contactId);
  } catch {
    /* best effort */
  }
}

/**
 * After the provider was asked, whatever came of it: what is still missing is
 * asked for again after RETRY_AFTER_MS, not with the customer's next message.
 * It is noted as missing, never as looked up.
 */
export async function postponeProfileFetch(
  config: ServerConfig,
  input: { provider: string; workspaceId: string; contactId: string },
): Promise<void> {
  try {
    const contacts = () => getServiceClient(config).from('contacts');
    const { data, error } = await contacts().select('metadata').eq('id', input.contactId).eq('workspace_id', input.workspaceId).maybeSingle();
    if (error || !data) return;
    const known = (data as { metadata: Record<string, unknown> | null }).metadata ?? {};
    const { supportsUserProfilePhotos, messagesNameSender } = botProvider(input.provider);
    const missing = [
      ...(supportsUserProfilePhotos && isDue(known.avatar_synced_at) ? ['avatar_failed_at'] : []),
      ...(!messagesNameSender && isDue(known.channel_profile_at) ? ['channel_profile_failed_at'] : []),
    ];
    if (!missing.length) return;
    const now = new Date().toISOString();
    await contacts()
      .update({ metadata: { ...known, ...Object.fromEntries(missing.map((mark) => [mark, now])) } })
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId);
  } catch {
    /* best effort */
  }
}

/**
 * What the provider said of a customer when it was asked for their photo. The
 * Inbox shows the message by then, without a name; it is told to read again.
 */
export async function applyMessengerProfile(
  config: ServerConfig,
  input: { workspaceId: string; contactId: string; name: unknown; username: unknown },
): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const { data } = await sb
      .from('contacts')
      .select('id, name, metadata')
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    const contact = data as (NamedByMessenger & { id: string }) | null;
    const userId = contact?.metadata?.channel_user_id;
    // Without the messenger's id the contact was made anonymous meanwhile.
    if (!contact || !userId) return;
    const name = sanitizeText(input.name, 120) || null;
    const username = sanitizeText(input.username, 120)?.replace(/^@+/, '') || null;
    const nextName = messengerName(name, username);
    // Nobody could tell: asked again after a while (postponeProfileFetch).
    if (!nextName) return;
    const renamed = mayTakeMessengerName(contact, nextName, String(userId));

    const update = sb
      .from('contacts')
      .update({
        ...(renamed ? { name: nextName } : {}),
        metadata: {
          ...contact.metadata,
          ...(name ? { channel_first_name: name, channel_last_name: null } : {}),
          ...(username ? { channel_username: username } : {}),
          channel_profile_at: new Date().toISOString(),
        },
      })
      .eq('id', contact.id)
      .eq('workspace_id', input.workspaceId);
    // Only over the name that was read: one the team wrote meanwhile stays.
    const { data: saved, error } = await (contact.name === null ? update.is('name', null) : update.eq('name', contact.name)).select('id');
    if (error || !saved?.length || !renamed) return;

    await publishOperatorEvent(config, {
      kind: 'contact_updated', workspace_id: input.workspaceId, conversation_id: '', contact_id: contact.id,
    }, { skipConversationChannel: true });
    const { data: chats } = await sb
      .from('conversations')
      .select('id')
      .eq('workspace_id', input.workspaceId)
      .eq('contact_id', contact.id)
      .in('status', ['open', 'pending', 'resolved'])
      .order('updated_at', { ascending: false })
      .limit(5);
    for (const chat of (chats ?? []) as Array<{ id: string }>) {
      await publishOperatorEvent(config, {
        kind: 'conversation_updated', workspace_id: input.workspaceId, conversation_id: chat.id, reason: 'contact_updated',
      });
    }
  } catch (err) {
    console.warn('[channels] customer profile not saved:', redactToken(err instanceof Error ? err.message : String(err)));
  }
}

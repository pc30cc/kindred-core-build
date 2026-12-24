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
import { mayTakeMessengerName, messengerName, type NamedByMessenger } from '../customerName.js';
import { isContactBeingFetched, requestProviderOperation } from '../operations.js';
import { MAX_AVATAR_BYTES } from './mediaIngest.js';
import { sanitizeText } from './normalize.js';

/** Re-check the photo at most once per period — Telegram avatars rarely change. */
const REFRESH_AFTER_MS = 7 * 24 * 60 * 60 * 1000;
/** A photo that could not be fetched or kept, and a name nobody could tell. */
const TRY_AGAIN_AFTER_MS = 60 * 60 * 1000;

export type TelegramAvatarSyncInput = {
  /** Bot provider that owns the account (telegram | bale). */
  provider?: string;
  workspaceId: string;
  integrationId: string;
  contactId: string;
  telegramUserId: string | null;
};

/** Never asked, or not for a while. A customer without a photo is not asked for one with every message. */
function isDue(checkedAt: unknown): boolean {
  const at = typeof checkedAt === 'string' ? Date.parse(checkedAt) : NaN;
  return !Number.isFinite(at) || Date.now() - at > REFRESH_AFTER_MS;
}

export async function syncTelegramContactAvatar(
  config: ServerConfig,
  input: TelegramAvatarSyncInput,
): Promise<void> {
  if (!input.telegramUserId) return;

  try {
    const provider = input.provider || 'telegram';
    const { supportsUserProfilePhotos, messagesNameSender } = botProvider(provider);
    if (!supportsUserProfilePhotos && messagesNameSender) return;
    const sb = getServiceClient(config);
    const { data: contact } = await sb
      .from('contacts')
      .select('id, metadata')
      .eq('id', input.contactId)
      // Same ownership scoping as the write side (mediaIngest.persistContactAvatar):
      // the decision to queue a fetch for this contact is made only for the
      // workspace that owns it.
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    if (!contact) return;
    const known = (contact as { metadata: Record<string, unknown> | null }).metadata ?? {};
    const photoIsDue = supportsUserProfilePhotos && isDue(known.avatar_synced_at);
    const nameIsDue = !messagesNameSender && isDue(known.channel_profile_at);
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
    // A queue problem must never disturb message processing.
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
    const { data: contact } = await sb.from('contacts').select('metadata').eq('id', contactId).maybeSingle();
    await sb
      .from('contacts')
      .update({
        metadata: { ...((contact?.metadata) || {}), avatar_synced_at: new Date().toISOString() },
      })
      .eq('id', contactId);
  } catch {
    /* best effort */
  }
}

/**
 * After the provider was asked, whatever came of it: what is still missing is
 * asked for again in an hour, not with the customer's next message.
 */
export async function postponeProfileFetch(
  config: ServerConfig,
  input: { provider: string; workspaceId: string; contactId: string },
): Promise<void> {
  try {
    const contacts = () => getServiceClient(config).from('contacts');
    const { data } = await contacts().select('metadata').eq('id', input.contactId).eq('workspace_id', input.workspaceId).maybeSingle();
    if (!data) return;
    const known = (data as { metadata: Record<string, unknown> | null }).metadata ?? {};
    const { supportsUserProfilePhotos, messagesNameSender } = botProvider(input.provider);
    const missing = [
      ...(supportsUserProfilePhotos ? ['avatar_synced_at'] : []),
      ...(messagesNameSender ? [] : ['channel_profile_at']),
    ].filter((mark) => isDue(known[mark]));
    if (!missing.length) return;
    const dueInAnHour = new Date(Date.now() - REFRESH_AFTER_MS + TRY_AGAIN_AFTER_MS).toISOString();
    await contacts()
      .update({ metadata: { ...known, ...Object.fromEntries(missing.map((mark) => [mark, dueInAnHour])) } })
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
    if (!data) return;
    const contact = data as NamedByMessenger & { id: string };
    const name = sanitizeText(input.name, 120) || null;
    const username = sanitizeText(input.username, 120) || null;
    const nextName = messengerName(name, username);
    // Nobody could tell: asked again in an hour (postponeProfileFetch).
    if (!nextName) return;
    const renamed = mayTakeMessengerName(contact, nextName, null);

    const { error } = await sb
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
    if (error || !renamed) return;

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

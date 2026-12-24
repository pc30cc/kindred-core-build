/**
 * Telegram profile-photo sync — CORE SIDE (decision only, NO network).
 *
 * Core decides WHETHER a contact's avatar should be refreshed and queues an
 * `avatar_fetch` provider operation. The Channels Worker downloads the photo
 * on the unrestricted network and streams the bytes back to
 * `POST /internal/channels/media-ingest?kind=avatar`, where Core persists it
 * through the same storage service every other upload uses.
 *
 * Hard rules (unchanged):
 * - Nothing derived from the bot token may ever reach a row, a log or a URL.
 * - Never throws: an avatar problem must never affect message processing.
 */

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { findBotProvider } from '../../../../shared/channels/botProviders.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { isBareChannelName } from '../contactName.js';
import { requestProviderOperation } from '../operations.js';
import { MAX_AVATAR_BYTES } from './mediaIngest.js';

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

/**
 * Asked for once per period, whether or not a photo came of it: the check is
 * recorded either way (persistContactAvatar, markAvatarChecked), so a contact
 * without one does not cost a lookup on every message. One that failed told
 * nothing: it is not a check, and waits a shorter time (markAvatarLookupFailed).
 */
function shouldSync(contact: { name?: string | null; metadata?: Record<string, unknown> | null }, userId: string): boolean {
  if (!isDue(contact.metadata?.avatar_failed_at, RETRY_AFTER_MS)) return false;
  if (isDue(contact.metadata?.avatar_synced_at)) return true;
  // The same lookup answers with the person's name on a channel whose
  // messages carry only a number: asked for until it was looked up once.
  return !!contact.name && isBareChannelName(contact.name, userId) && isDue(contact.metadata?.channel_name_checked_at);
}

function isDue(syncedAt: unknown, afterMs = REFRESH_AFTER_MS): boolean {
  if (typeof syncedAt !== 'string') return true;
  const ts = Date.parse(syncedAt);
  return !Number.isFinite(ts) || Date.now() - ts > afterMs;
}

export async function syncTelegramContactAvatar(
  config: ServerConfig,
  input: TelegramAvatarSyncInput,
): Promise<void> {
  if (!input.telegramUserId) return;
  const provider = input.provider || 'telegram';
  // WhatsApp gives no photos: there is nothing to look up.
  if (findBotProvider(provider)?.supportsUserProfilePhotos === false) return;

  try {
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
    if (!contact || !shouldSync(contact, input.telegramUserId)) return;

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
  await noteOnContact(config, contactId, 'avatar_synced_at');
}

/** Records that the photo (and the name) could not be asked for or kept just now. */
export async function markAvatarLookupFailed(config: ServerConfig, workspaceId: string, contactId: string): Promise<void> {
  await noteOnContact(config, contactId, 'avatar_failed_at', workspaceId);
}

async function noteOnContact(
  config: ServerConfig, contactId: string, key: 'avatar_synced_at' | 'avatar_failed_at', workspaceId?: string,
): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const read = sb.from('contacts').select('metadata').eq('id', contactId);
    const { data: contact, error } = await (workspaceId ? read.eq('workspace_id', workspaceId) : read).maybeSingle();
    // The whole column is written: never from a row that was not read.
    if (error || !contact) return;
    await sb
      .from('contacts')
      .update({
        metadata: { ...(contact.metadata || {}), [key]: new Date().toISOString() },
      })
      .eq('id', contactId);
  } catch {
    /* best effort */
  }
}

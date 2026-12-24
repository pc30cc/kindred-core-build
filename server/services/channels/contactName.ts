/**
 * The name of a messenger contact.
 *
 * The channel names its contacts: the person's name, else their @username,
 * else the number it knows them by. It may correct only what it gave itself;
 * a name the team (or the person, in a form) wrote stays.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { publishOperatorEvent } from '../realtime/publish.js';

type Metadata = Record<string, unknown> | null | undefined;

const text = (value: unknown): string => (typeof value === 'string' || typeof value === 'number' ? String(value) : '')
  .replace(/\s+/g, ' ')
  .trim();

/** Whether all the contact has for a name is the channel's number for them. */
export function isBareChannelName(name: string | null | undefined, channelUserId: unknown): boolean {
  return !text(name) || text(name) === text(channelUserId);
}

/**
 * The name to save when a known sender writes again, or null to leave it.
 * `metadata` is the contact's, from before this message: it says what the
 * channel called them then.
 */
export function refreshedChannelName(input: {
  current: string | null;
  metadata: Metadata;
  channelUserId: string | null;
  incoming: string | null;
}): string | null {
  const { current, metadata, channelUserId, incoming } = input;
  if (!incoming || incoming === current) return null;
  if (isBareChannelName(current, channelUserId)) return incoming;
  // The number is never better than a name.
  if (text(incoming) === text(channelUserId)) return null;
  const gave = text([metadata?.channel_first_name, metadata?.channel_last_name].map(text).filter(Boolean).join(' '));
  const username = text(metadata?.channel_username);
  return [gave, username && `@${username}`].includes(text(current)) ? incoming : null;
}

/**
 * What a profile lookup found, for a contact that has only the number for a
 * name; any other is left as it is. The check is recorded either way, so a
 * person who shows no name does not cost a lookup on every message. For a
 * lookup that was answered only: one that failed found nothing out.
 * Never throws: a name must not cost the photo it came with.
 */
export async function applyLookedUpName(
  config: ServerConfig,
  input: { workspaceId: string; contactId: string; name?: unknown; username?: unknown },
): Promise<void> {
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('contacts')
      .select('name, metadata')
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId)
      .maybeSingle();
    const contact = data as { name: string | null; metadata: Metadata } | null;
    const channelUserId = contact?.metadata?.channel_user_id;
    // Without the number the contact was made anonymous meanwhile.
    if (error || !contact || !channelUserId || !isBareChannelName(contact.name, channelUserId)) return;

    const username = text(input.username).replace(/^@+/, '');
    const name = (text(input.name) || (username && `@${username}`)).slice(0, 120);
    const update = sb
      .from('contacts')
      .update({
        ...(name ? { name } : {}),
        metadata: { ...(contact.metadata || {}), channel_name_checked_at: new Date().toISOString() },
      })
      .eq('id', input.contactId)
      .eq('workspace_id', input.workspaceId);
    // Only over the name that was read: one the team wrote meanwhile stays.
    const { data: saved, error: writeError } = await (contact.name === null ? update.is('name', null) : update.eq('name', contact.name)).select('id');
    if (writeError || !saved?.length || !name) return;
    await publishOperatorEvent(config, {
      kind: 'contact_updated', workspace_id: input.workspaceId, conversation_id: '', contact_id: input.contactId,
    }, { skipConversationChannel: true });
    const { data: conversation } = await sb
      .from('conversations')
      .select('id')
      .eq('workspace_id', input.workspaceId)
      .eq('contact_id', input.contactId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (!conversation?.id) return;
    await publishOperatorEvent(config, {
      kind: 'conversation_updated', workspace_id: input.workspaceId, conversation_id: conversation.id as string,
    });
  } catch (err) {
    console.warn('[channels] contact name not updated:', err instanceof Error ? err.message : err);
  }
}

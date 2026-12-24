/**
 * A customer goes on under another number, or under another id of the
 * messenger, and the messenger says so (WhatsApp does: whatsapp/toBotUpdate.ts).
 * Their contact and the conversations that are not closed take the new
 * address: the next message finds both, and a reply reaches the person.
 *
 * Nothing is written into the conversation, and nobody is notified.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { patchConversationMetadata } from '../conversationMetadata.js';
import { channelThreadKey } from './threadKey.js';

export type AddressChange = {
  /** The number they had. */
  from: string | null;
  /** The messenger's own id of them before the change. */
  fromRef: string | null;
  /** The new number; null when they keep it to themselves. */
  to: string | null;
  toRef: string | null;
};

type Contact = { id: string; metadata: Record<string, unknown> | null };

export async function applyAddressChange(
  config: ServerConfig,
  input: { provider: string; workspaceId: string; integrationId: string; change: AddressChange },
): Promise<'moved' | 'unknown_customer' | 'taken'> {
  const { provider, workspaceId, integrationId, change } = input;
  const sb = getServiceClient(config);
  const contactOf = async (address: string | null, ref: string | null): Promise<Contact | null> => {
    for (const metadata of [
      address && { channel_identity: `${provider}:${address}` },
      ref && { channel: provider, channel_user_ref: ref },
    ]) {
      if (!metadata) continue;
      const { data, error } = await sb.from('contacts').select('id, metadata')
        .eq('workspace_id', workspaceId).contains('metadata', metadata).limit(1).maybeSingle();
      if (error) throw new Error(`contact lookup failed: ${error.message}`);
      if (data) return data as Contact;
    }
    return null;
  };

  const contact = await contactOf(change.from, change.fromRef);
  if (!contact) return 'unknown_customer';
  const holder = await contactOf(change.to, change.toRef);
  // They have written from there already: two contacts, and which is right is for the team to say.
  if (holder && holder.id !== contact.id) return 'taken';

  // Without the new number the id is what reaches them; the old number no longer does.
  const address = change.to ?? change.toRef;

  const { data: running, error: readError } = await sb.from('conversations').select('id')
    .eq('workspace_id', workspaceId)
    .eq('contact_id', contact.id)
    .contains('metadata', { channel_integration_id: integrationId })
    .in('status', ['open', 'pending', 'resolved']);
  if (readError) throw new Error(`conversations of a moved contact not read: ${readError.message}`);
  for (const { id } of (running ?? []) as Array<{ id: string }>) {
    const moved = await patchConversationMetadata(config, id, {
      channel_chat_id: address,
      channel_thread_key: channelThreadKey(provider, integrationId, address),
    }, workspaceId);
    if (!moved) throw new Error('conversation of a moved contact not changed');
  }

  // Last, so that a repeated run still finds them under the old address.
  const { error } = await sb.from('contacts').update({
    metadata: {
      ...contact.metadata,
      channel_identity: `${provider}:${address}`,
      channel_user_id: address,
      channel_chat_id: address,
      ...(change.toRef ? { channel_user_ref: change.toRef } : {}),
    },
  }).eq('id', contact.id);
  if (error) throw new Error(`address of a moved contact not changed: ${error.message}`);
  return 'moved';
}

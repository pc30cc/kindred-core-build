/**
 * What a customer of a messenger is called: by the name they carry there,
 * until somebody of the team writes a better one in Contacts.
 *
 * Every message used to write the messenger's name over the contact's, so a
 * name typed by the team was gone with the customer's next message; and a
 * WhatsApp message that came without a name put the bare number in its place.
 */

import { realContactName } from '../../../shared/contactName.js';

export type NamedByMessenger = { name: string | null; metadata: Record<string, unknown> | null };

/** For comparing two names: the parts were stored apart, each trimmed and cut on its own. */
const comparable = (value: string) => value.replace(/\s+/g, ' ').trim().slice(0, 120);

export function messengerName(name: string | null, username: string | null): string | null {
  return name || (username ? `@${username}` : null);
}

/** Whether the contact has no name of its own: none at all, or only the messenger's number for them. */
export function isBareName(name: string | null | undefined, userId: unknown): boolean {
  return !realContactName(name) || comparable(String(name)) === comparable(String(userId ?? ''));
}

/**
 * Whether `next`, the messenger's name for the contact now, takes the place
 * of the one the contact has: yes for a contact without a name, and for one
 * whose name is what the messenger said before. A bare number or id is no
 * name, and takes the place of none; a username only that of another one.
 */
export function mayTakeMessengerName(contact: NamedByMessenger, next: string | null, userId: string | null): boolean {
  if (!next || next === contact.name) return false;
  const current = realContactName(contact.name);
  if (!current || isBareName(contact.name, userId)) return true;
  if (next === userId || (next.startsWith('@') && !current.startsWith('@'))) return false;

  const said = contact.metadata ?? {};
  // A contact from before these were kept: nobody can tell, so as it was then.
  if (said.channel_first_name === undefined) return true;
  const saidBefore = [
    [said.channel_first_name, said.channel_last_name].filter(Boolean).join(' '),
    said.channel_username ? `@${said.channel_username}` : '',
    String(said.channel_user_id ?? ''),
  ];
  return saidBefore.map(comparable).includes(comparable(current));
}

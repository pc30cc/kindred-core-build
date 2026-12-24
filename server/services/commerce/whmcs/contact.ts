/**
 * Persist signed WHMCS profile data independently of the revocable login grant.
 *
 * What a WHMCS login proves is WHO is signed in: installation + user id. That
 * alone finds a returning customer, on any device; a contact that lost it, or
 * never got it, is found through the user's earlier links (customerLinks.ts).
 * The address in the profile is whatever the user typed there until WHMCS says
 * they have confirmed it, so without that it follows the rules of an address
 * typed in the chat (widget/claimedIdentity.ts): it lands on the visitor's own
 * contact, marked as a claim, and never selects another one.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { insertContactWithVisitorCode } from '../../widget/visitorCode.js';
import {
  isClaimOnly,
  isRemovedByTeam,
  placeUnverifiedIdentifiers,
  resolveProvenIdentifiers,
  unverifiedKey,
} from '../../widget/claimedIdentity.js';
import { CommerceError } from '../../../../shared/commerce/types.js';
import { findContactOfEarlierVisitors } from '../customerLinks.js';

interface Profile {
  workspaceId: string;
  visitorId: string;
  installationId: string;
  /** Where the user's earlier links are looked up. */
  connectionId?: string;
  /** This visitor was linked to this same user before the request. */
  linkedBefore?: boolean;
  userId: string;
  name?: string;
  email?: string;
  /** WHMCS says its user has confirmed `email`. Absent (older addons): not confirmed. */
  emailVerified?: boolean;
}
interface Contact {
  id: string;
  name: string | null;
  email: string | null;
  metadata: Record<string, unknown> | null;
}
const columns = 'id, name, email, metadata';
function checked<T>(result: { data: T; error: { message: string } | null }): T {
  if (result.error) throw new Error(`WHMCS contact sync failed: ${result.error.message}`);
  return result.data;
}
function belongsToThisUser(contact: Contact, p: Profile): boolean {
  const m = contact.metadata || {};
  return m.whmcs_user_id === p.userId && m.whmcs_installation_id === p.installationId;
}
function belongsToAnotherUser(contact: Contact, p: Profile): boolean {
  return !!contact.metadata?.whmcs_user_id && !belongsToThisUser(contact, p);
}
/** The contact this WHMCS user was recognised as before, on whatever device (index: migration 313). */
async function findByUser(sb: SupabaseClient, p: Profile): Promise<Contact | null> {
  return checked(await sb.from('contacts').select(columns).eq('workspace_id', p.workspaceId)
    .eq('metadata->>whmcs_installation_id', p.installationId).eq('metadata->>whmcs_user_id', p.userId)
    .order('created_at', { ascending: true }).limit(1).maybeSingle());
}
/** The contact of a visitor this user was linked to before, when none carries the user id. */
async function findByEarlierLink(sb: SupabaseClient, p: Profile): Promise<Contact | null> {
  if (!p.connectionId) return null;
  return findContactOfEarlierVisitors<Contact>(
    sb, { workspaceId: p.workspaceId, connectionId: p.connectionId, visitorId: p.visitorId, subject: 'external_user_id', value: p.userId },
    columns, contact => !belongsToAnotherUser(contact, p),
  );
}
/** The contact that owns a confirmed address; one that only claimed it gives it up. */
async function findByConfirmedEmail(sb: SupabaseClient, p: Profile, email: string, own: Contact | null): Promise<Contact | null> {
  const { contact: holder } = await resolveProvenIdentifiers(sb, p.workspaceId, email, null, own?.id ?? null);
  if (!holder || holder.id === own?.id) return own;
  return { id: holder.id, name: holder.name ?? null, email: holder.email ?? null, metadata: holder.metadata ?? null };
}
/**
 * What the profile's address changes on the contact. A confirmed one replaces
 * the stored address and ends its claim. An unconfirmed one fills an empty
 * field or corrects an earlier claim, when nobody else holds it (`free`);
 * beside a proven address it is only noted, and one the team took off the
 * contact stays off.
 */
function addressChanges(contact: Contact, email: string, confirmed: boolean, free: boolean): { email?: string; metadata: Record<string, string | null> } {
  const claim = unverifiedKey('email');
  if (confirmed) {
    return { ...(contact.email !== email ? { email } : {}), metadata: contact.metadata?.[claim] ? { [claim]: null } : {} };
  }
  if (contact.email?.trim().toLowerCase() === email || isRemovedByTeam(contact, 'email', email)) return { metadata: {} };
  const replaceable = !contact.email || isClaimOnly(contact, 'email');
  if (replaceable && free) return { email, metadata: { [claim]: email } };
  return { metadata: { [contact.email ? 'other_email' : claim]: email } };
}

/** No writes for an unchanged profile; errors propagate so the loader can retry. */
export async function syncWhmcsContact(sb: SupabaseClient, p: Profile): Promise<{ contactId: string; changed: boolean; conversationIds: string[] } | null> {
  const name = p.name?.trim() || null;
  const email = p.email?.trim().toLowerCase() || null;
  if (!name && !email) return null; // share_contact disabled: never clear stored data
  const sessions = checked(await sb.from('visitor_sessions').select('id, contact_id, identity_state')
    .eq('workspace_id', p.workspaceId).eq('visitor_id', p.visitorId).order('last_seen_at', { ascending: false }));
  const sessionContact = sessions?.find(s => s.contact_id)?.contact_id;
  const visitorContact: Contact | null = sessionContact
    ? checked(await sb.from('contacts').select(columns).eq('workspace_id', p.workspaceId).eq('id', sessionContact).maybeSingle())
    : checked(await sb.from('contacts').select(columns).eq('workspace_id', p.workspaceId)
      .contains('metadata', { visitor_id: p.visitorId }).limit(1).maybeSingle());
  if (visitorContact && belongsToAnotherUser(visitorContact, p)) {
    throw new CommerceError('identity_expired', 'a new visitor is required for a different WHMCS user');
  }
  const own = visitorContact && belongsToThisUser(visitorContact, p) ? visitorContact
    : await findByUser(sb, p)
      || (p.linkedBefore && visitorContact && !visitorContact.metadata?.anonymous ? visitorContact : null)
      || await findByEarlierLink(sb, p) || visitorContact;
  let confirmed = !!email && p.emailVerified === true;
  let byEmail = confirmed && email ? await findByConfirmedEmail(sb, p, email, own) : null;
  if (byEmail && belongsToAnotherUser(byEmail, p)) {
    // It stays that user's contact and keeps the address. This user is still
    // recognised, on their own contact, where the address is only noted.
    byEmail = null;
    confirmed = false;
  }
  // Prefer the contact that owns the confirmed address if there is one. Move only THIS visitor's
  // guest history, never other visitors' conversations or another verified user.
  let contact = byEmail || own;
  let changed = false;
  // An unconfirmed address goes only where no other contact holds it.
  const claimed = email && !confirmed
    ? await placeUnverifiedIdentifiers(sb, p.workspaceId, email, null, contact?.id ?? null)
    : null;
  let free = !!claimed?.email;
  const marker = { whmcs_installation_id: p.installationId, whmcs_user_id: p.userId, anonymous: false };
  if (!contact) {
    const insert = (address: string | null) => insertContactWithVisitorCode(sb, visitorCode => ({
      workspace_id: p.workspaceId, name, email: address, visitor_code: visitorCode,
      metadata: { source: 'widget', visitor_id: p.visitorId, ...marker, ...claimed?.metadata },
    }), columns);
    let result = await insert(claimed ? claimed.email : email);
    if (result.error?.code === '23505' && email) {
      // The address was taken meanwhile: by a concurrent page of this same
      // user, or by the contact that owns it (nobody's, for a claim).
      contact = await findByUser(sb, p) || (confirmed ? await findByConfirmedEmail(sb, p, email, null) : null);
      if (contact ? belongsToAnotherUser(contact, p) : confirmed) throw new Error('WHMCS contact conflict');
      if (!contact) {
        free = false;
        result = await insert(null);
      }
    }
    contact = contact || checked(result);
    if (!contact) throw new Error('WHMCS contact insert returned no row');
    changed = true;
  }
  const metadata = contact.metadata || {};
  const updates: Record<string, unknown> = {};
  if (name && contact.name !== name) updates.name = name;
  const address = email ? addressChanges(contact, email, confirmed, free) : { metadata: {} };
  if (address.email) updates.email = address.email;
  const patch: Record<string, unknown> = { ...marker, ...address.metadata };
  if (Object.entries(patch).some(([key, value]) => metadata[key] !== value)) {
    updates.metadata = { ...metadata, ...patch };
  }
  if (Object.keys(updates).length) {
    let update = sb.from('contacts').update(updates).eq('workspace_id', p.workspaceId).eq('id', contact.id);
    update = metadata.whmcs_user_id
      ? update.eq('metadata->>whmcs_user_id', p.userId).eq('metadata->>whmcs_installation_id', p.installationId)
      : update.is('metadata->>whmcs_user_id', null);
    const updated = checked(await update.select('id'));
    if (!updated?.length) throw new Error('WHMCS contact changed concurrently; retry required');
    changed = true;
  }
  // Repair partial failures on every attempt. Never reset identity on logout.
  for (const session of sessions || []) {
    if (session.contact_id && session.contact_id !== contact.id && session.contact_id !== visitorContact?.id) continue;
    if (session.contact_id === contact.id && session.identity_state === 'identified') continue;
    let query = sb.from('visitor_sessions').update({ contact_id: contact.id, identity_state: 'identified' })
      .eq('workspace_id', p.workspaceId).eq('id', session.id);
    query = session.contact_id ? query.eq('contact_id', session.contact_id) : query.is('contact_id', null);
    checked(await query);
    changed = true;
  }
  const conversations = checked(await sb.from('conversations').select('id, contact_id, metadata')
    .eq('workspace_id', p.workspaceId).contains('metadata', { visitor_id: p.visitorId }));
  if (sessions?.length) {
    const legacy = checked(await sb.from('conversations').select('id, contact_id, metadata')
      .eq('workspace_id', p.workspaceId).in('visitor_session_id', sessions.map(s => s.id)));
    for (const c of legacy || []) {
      // Canonical conversation ownership wins over an old session reference.
      if (c.metadata?.visitor_id && c.metadata.visitor_id !== p.visitorId) continue;
      if (!conversations.some(row => row.id === c.id)) conversations.push(c);
    }
  }
  const conversationIds: string[] = [];
  for (const conversation of conversations || []) {
    if (conversation.contact_id && conversation.contact_id !== contact.id && conversation.contact_id !== visitorContact?.id) continue;
    conversationIds.push(conversation.id);
    if (conversation.contact_id === contact.id) continue;
    // A link is not activity: updated_at (the Inbox's order) stays.
    let query = sb.from('conversations').update({ contact_id: contact.id })
      .eq('workspace_id', p.workspaceId).eq('id', conversation.id);
    query = conversation.contact_id ? query.eq('contact_id', conversation.contact_id) : query.is('contact_id', null);
    checked(await query);
    changed = true;
  }
  return { contactId: contact.id, changed, conversationIds };
}

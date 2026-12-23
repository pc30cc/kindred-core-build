import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { mergeVisitorIdentity, type PreChatIdentityInput } from '../widget/identityMerge.js';
import { isClaimOnly, normalizeEmail, normalizePhone, otherKey, sameIdentifier } from '../widget/claimedIdentity.js';
import { findVisitorContact } from '../widget/visitorContact.js';
import { CommerceError } from '../../../shared/commerce/types.js';

interface StoreContactRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  metadata: Record<string, unknown> | null;
}

/**
 * Gives the visitor's contact the profile the store signed. Only call after
 * verifying the store signature. Never accepts browser profile fields.
 *
 * The visitor's contact is the one their sessions are linked to, on every
 * device the customer signed in on (visitorContact.ts), so a page load after
 * the first writes nothing.
 */
export async function syncStoreContact(
  config: ServerConfig, sb: SupabaseClient, workspaceId: string,
  visitorId: string, identity: PreChatIdentityInput,
): Promise<void> {
  const email = normalizeEmail(identity.email);
  const phone = normalizePhone(identity.phone);
  // A store that shares no profile (an older plugin): nothing to keep.
  if (!identity.name?.trim() && !email && !phone) return;
  const contact = await findVisitorContact<StoreContactRow>(
    sb, workspaceId, visitorId, 'id, name, email, phone, metadata',
  );
  // A shared browser must obtain a fresh visitor before adopting another
  // account. An address the visitor only typed is no account.
  if (contact?.email && email && !isClaimOnly(contact, 'email') && !sameIdentifier('email', contact.email, email)) {
    throw new CommerceError('identity_expired', 'store customer changed; fresh visitor required');
  }
  if (contact && isSettled(contact, { name: identity.name?.trim() || null, email, phone })) return;

  await mergeVisitorIdentity(config, sb, {
    workspaceId, visitorId, identity, method: 'token', verifiedStoreIdentity: true,
  });
}

/** Everything the store signed is on the contact already, as a proven value. */
function isSettled(contact: StoreContactRow, given: { name: string | null; email: string | null; phone: string | null }): boolean {
  if (contact.metadata?.anonymous) return false;
  if (given.name && (!contact.name || contact.name === 'Visitor')) return false;
  if (given.email && (!contact.email || isClaimOnly(contact, 'email'))) return false;
  if (!given.phone) return true;
  // A number another contact owns stays in metadata (claimedIdentity.ts).
  if (sameIdentifier('phone', contact.metadata?.[otherKey('phone')], given.phone)) return true;
  return !!contact.phone && !isClaimOnly(contact, 'phone');
}

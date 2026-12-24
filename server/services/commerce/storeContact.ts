/**
 * The contact of a signed-in store customer (WooCommerce, OpenCart; WHMCS has
 * whmcs/contact.ts, with the same rule).
 *
 * What the store's signature proves is WHICH of its customers is here:
 * installation + customer id. That alone finds a returning customer, on any
 * device: the contact carries it (`metadata["store_customer:<installation>"]`,
 * read through contacts_metadata_lookup_idx, migration 321b). The e-mail and
 * phone of the profile are what the customer typed in the shop, which checks
 * neither, so they follow the rules of an address typed in the chat
 * (widget/claimedIdentity.ts): they land on the visitor's own contact, marked
 * as a claim, and never select another one. An e-mail the store says it has
 * confirmed (`email_verified: true`) is proven.
 *
 * A contact that is another customer's of the same shop is never this
 * customer's, not even on the browser that customer used before.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { mergeVisitorIdentity, type PreChatIdentityInput } from '../widget/identityMerge.js';
import {
  isClaimOnly, isRemovedByTeam, normalizeEmail, normalizePhone, otherKey, resolveProvenIdentifiers, sameIdentifier, unverifiedKey,
  type IdentifierColumn,
} from '../widget/claimedIdentity.js';
import { findVisitorContact } from '../widget/visitorContact.js';
import { CommerceError } from '../../../shared/commerce/types.js';
import { findContactOfEarlierVisitors, linkedSubjectOf } from './customerLinks.js';

export interface StoreCustomer {
  connectionId: string;
  installationId: string;
  /** The store's own id of the signed-in customer. */
  customerId: string;
  /** The customer this visitor's link names so far, null without one. */
  linkedCustomerId: string | null;
  /** The store's pages can ask for a fresh visitor (the direct providers). */
  freshVisitorOnSwitch: boolean;
}

export interface StoreProfile extends PreChatIdentityInput {
  /** The store says its customer has confirmed `email`. Absent: not confirmed. */
  emailVerified?: boolean;
}

interface StoreContactRow {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  metadata: Record<string, unknown> | null;
}
type ContactMeta = { metadata?: Record<string, unknown> | null };
const COLUMNS = 'id, name, email, phone, metadata';

/** Contact metadata key holding the customer id of one connected shop. */
export function storeCustomerKey(installationId: string): string {
  return `store_customer:${installationId}`;
}

/**
 * Gives the signed-in customer's contact the profile the store signed, and
 * this visitor that contact. Only call after verifying the store signature.
 * Never accepts browser profile fields. A page load after the first writes
 * nothing.
 */
export async function syncStoreContact(
  config: ServerConfig, sb: SupabaseClient, workspaceId: string,
  visitorId: string, profile: StoreProfile, customer: StoreCustomer,
): Promise<void> {
  const name = profile.name?.trim() || null;
  const email = normalizeEmail(profile.email);
  const phone = normalizePhone(profile.phone);
  // A store that shares no profile (an older plugin): nothing to keep.
  if (!name && !email && !phone) return;

  const key = storeCustomerKey(customer.installationId);
  const markedFor = (contact: ContactMeta): string | null => {
    const id = contact.metadata?.[key];
    return typeof id === 'string' && id ? id : null;
  };
  /**
   * The customer of this shop a contact is: the id it carries or, on one filed
   * before contacts carried it, the customer the visitor it names was linked to.
   */
  const customerOf = async (contact: ContactMeta): Promise<string | null> => {
    const marked = markedFor(contact);
    if (marked) return marked;
    const named = contact.metadata?.visitor_id;
    if (typeof named !== 'string' || !named) return null;
    return named === visitorId ? customer.linkedCustomerId : linkedSubjectOf(sb, customer.connectionId, named, 'external_customer_id');
  };
  const provesAnotherEmail = (contact: StoreContactRow): boolean =>
    !!email && !!contact.email && !isClaimOnly(contact, 'email') && !sameIdentifier('email', contact.email, email);

  const linked = await findVisitorContact<StoreContactRow>(sb, workspaceId, visitorId, COLUMNS);
  // Whose contact it is instead, when it is not this customer's (`id` null: not known).
  let former: { id: string | null } | null = null;
  // This customer signed in on this browser before, and it is their contact since.
  let kept = false;
  if (linked) {
    const known = await customerOf(linked) ?? customer.linkedCustomerId;
    if (known && known !== customer.customerId) former = { id: known };
    // A contact without the id was also chosen by the profile's address or
    // number: one that proves another address is somebody else's.
    else if (known && !markedFor(linked) && provesAnotherEmail(linked)) former = { id: null };
    else kept = !!known && !linked.metadata?.anonymous;
  }
  if (former && customer.freshVisitorOnSwitch && !customer.linkedCustomerId) {
    throw new CommerceError('identity_expired', 'store customer changed; fresh visitor required');
  }
  const own = former ? null : linked;

  const findCustomer = async (): Promise<StoreContactRow | null> => {
    const { data, error } = await sb.from('contacts').select(COLUMNS)
      .eq('workspace_id', workspaceId).contains('metadata', { [key]: customer.customerId })
      .order('created_at', { ascending: true }).limit(1).maybeSingle();
    if (error) throw new Error(`store customer lookup failed: ${error.message}`);
    return data as unknown as StoreContactRow | null;
  };
  let contact = own && markedFor(own) ? own : await findCustomer()
    || (kept ? own : null)
    || await findContactOfEarlierVisitors<StoreContactRow>(
      sb,
      { workspaceId, connectionId: customer.connectionId, visitorId, subject: 'external_customer_id', value: customer.customerId },
      COLUMNS, (earlier) => !markedFor(earlier) && !provesAnotherEmail(earlier),
    )
    || own;

  let emailVerified = !!email && profile.emailVerified === true;
  if (emailVerified && !(contact && sameIdentifier('email', contact.email, email) && !isClaimOnly(contact, 'email'))) {
    const { contact: holder } = await resolveProvenIdentifiers(sb, workspaceId, email, null, contact?.id ?? null);
    // Another customer's contact keeps the address; it is noted on this one's.
    const theirs = !holder ? null : former && holder.id === linked?.id ? former : { id: await customerOf(holder) ?? customer.customerId };
    if (theirs && theirs.id !== customer.customerId) emailVerified = false;
    else if (holder) contact = { name: null, email: null, phone: null, metadata: null, ...holder } as StoreContactRow;
  }

  // What the team took off the contact stays off; only a proof puts it back.
  const given = {
    name,
    email: !emailVerified && isRemovedByTeam(contact, 'email', email) ? null : email,
    phone: isRemovedByTeam(contact, 'phone', phone) ? null : phone,
  };
  if (contact && contact.id === linked?.id && markedFor(contact) && isSettled(contact, given, emailVerified)) return;

  if (linked && former) await leaveContact(sb, workspaceId, visitorId, linked, former.id ? { [key]: former.id } : {});
  await mergeVisitorIdentity(config, sb, {
    workspaceId, visitorId, identity: given, method: 'token',
    storeCustomer: {
      contactId: contact?.id ?? null,
      metadata: { [key]: customer.customerId },
      emailVerified,
      keepConversations: !!former,
      find: findCustomer,
    },
  });
}

/** Everything the store signed is on the contact already: in its column, or noted beside it. */
function isSettled(
  contact: StoreContactRow,
  given: { name: string | null; email: string | null; phone: string | null },
  emailVerified: boolean,
): boolean {
  if (contact.metadata?.anonymous) return false;
  if (given.name && (!contact.name || contact.name === 'Visitor')) return false;
  const holds = (column: IdentifierColumn): boolean => {
    const value = given[column];
    if (!value) return true;
    const inField = sameIdentifier(column, contact[column], value);
    const noted = (key: string): boolean => sameIdentifier(column, contact.metadata?.[key], value);
    // A proven address is only noted beside another proven one.
    if (column === 'email' && emailVerified) return !isClaimOnly(contact, column) && (inField || (!!contact.email && noted(otherKey(column))));
    return inField || noted(unverifiedKey(column)) || noted(otherKey(column));
  };
  return holds('email') && holds('phone');
}

/**
 * This browser's earlier customer keeps their contact, and it stops naming
 * this visitor. When it was filed before contacts carried the customer, it is
 * given its own (`marker`), so that customer is recognised next time.
 */
async function leaveContact(
  sb: SupabaseClient, workspaceId: string, visitorId: string, contact: StoreContactRow, marker: Record<string, string>,
): Promise<void> {
  const metadata = contact.metadata || {};
  const patch: Record<string, unknown> = { ...marker, ...(metadata.visitor_id === visitorId ? { visitor_id: null } : {}) };
  if (Object.entries(patch).every(([k, v]) => (metadata[k] ?? null) === v)) return;
  const { error } = await sb.from('contacts').update({ metadata: { ...metadata, ...patch } })
    .eq('workspace_id', workspaceId).eq('id', contact.id);
  if (error) throw new Error(`contact_update_failed: ${error.message}`);
}

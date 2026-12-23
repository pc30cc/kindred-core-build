/**
 * The visitors a store customer was linked to before
 * (`commerce_customer_links`, one row per connection and visitor), and the
 * contact of one of them: how a customer is recognised on another device when
 * no contact carries the store's customer id yet, because it was filed before
 * contacts carried it, or lost it since. Once per customer: the sign-in then
 * writes the id on the contact.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { findVisitorContact } from '../widget/visitorContact.js';

/** What names the person: the store's customer, or WHMCS's user (a client account has several). */
export type LinkSubject = 'external_customer_id' | 'external_user_id';

const LINK_ROWS = 50;
const EARLIER_VISITORS = 5;

/** The customer a visitor is linked to on this connection, by the newest link; null when none. */
export async function linkedSubjectOf(
  sb: SupabaseClient, connectionId: string, visitorId: string, subject: LinkSubject,
): Promise<string | null> {
  const { data, error } = await sb.from('commerce_customer_links').select('external_customer_id, external_user_id')
    .eq('connection_id', connectionId).eq('visitor_id', visitorId)
    .order('verified_at', { ascending: false }).limit(1).maybeSingle();
  // Links are kept by uuid: a visitor id of another shape has none.
  if (error && error.code !== '22P02') throw new Error(`customer link read failed: ${error.message}`);
  const value = (data as Partial<Record<LinkSubject, unknown>> | null)?.[subject];
  return value == null || value === '' ? null : String(value);
}

/**
 * The contact of one of the customer's own earlier visitors, newest first
 * (`visitorId`, the one here now, is not asked: the caller knows that
 * visitor's contact): the one their sessions are linked to, since a guest who
 * signed in may have left the one made for that browser behind. It counts
 * when it names a visitor of this customer. A browser another customer has
 * used since is passed over, and so is a contact nobody signed in on
 * (anonymous); `accept` says whether the contact may be this customer's.
 */
export async function findContactOfEarlierVisitors<T extends { id: string; metadata: Record<string, unknown> | null }>(
  sb: SupabaseClient,
  customer: { workspaceId: string; connectionId: string; visitorId: string; subject: LinkSubject; value: string },
  columns: string,
  accept: (contact: T) => boolean,
): Promise<T | null> {
  const { data, error } = await sb.from('commerce_customer_links').select('visitor_id')
    .eq('connection_id', customer.connectionId).eq(customer.subject, customer.value)
    .not('visitor_id', 'is', null)
    .order('verified_at', { ascending: false }).limit(LINK_ROWS);
  if (error) throw new Error(`customer link read failed: ${error.message}`);
  const usedByCustomer = async (visitor: unknown): Promise<boolean> => typeof visitor === 'string' && !!visitor
    && await linkedSubjectOf(sb, customer.connectionId, visitor, customer.subject) === customer.value;
  const visitors = [...new Set(((data || []) as Array<{ visitor_id: string }>).map((l) => l.visitor_id))]
    .filter((id) => id !== customer.visitorId);
  for (const visitorId of visitors.slice(0, EARLIER_VISITORS)) {
    if (!await usedByCustomer(visitorId)) continue;
    const contact = await findVisitorContact<T>(sb, customer.workspaceId, visitorId, columns);
    if (!contact || contact.metadata?.anonymous || !accept(contact)) continue;
    const named = contact.metadata?.visitor_id;
    if (named === visitorId || await usedByCustomer(named)) return contact;
  }
  return null;
}

/**
 * The visitors a store customer was linked to before
 * (`commerce_customer_links`, one row per connection and visitor), and the
 * contact made for one of them: how a customer is recognised on another
 * device when no contact carries the store's customer id yet, because it was
 * filed before contacts carried it, or lost it since. Once per customer: the
 * sign-in then writes the id on the contact.
 */
import type { SupabaseClient } from '@supabase/supabase-js';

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
 * The contact that names one of the customer's own earlier visitors, newest
 * first (`visitorId`, the one here now, is not asked: the caller knows that
 * visitor's contact). A browser another customer has used since is passed
 * over; `accept` says whether the contact may be this customer's.
 */
export async function findContactOfEarlierVisitors<T extends { id: string }>(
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
  const visitors = [...new Set(((data || []) as Array<{ visitor_id: string }>).map((l) => l.visitor_id))]
    .filter((id) => id !== customer.visitorId);
  for (const visitorId of visitors.slice(0, EARLIER_VISITORS)) {
    if (await linkedSubjectOf(sb, customer.connectionId, visitorId, customer.subject) !== customer.value) continue;
    const { data: row, error: contactError } = await sb.from('contacts').select(columns)
      .eq('workspace_id', customer.workspaceId).contains('metadata', { visitor_id: visitorId }).limit(1).maybeSingle();
    if (contactError) throw new Error(`earlier contact read failed: ${contactError.message}`);
    const contact = row as unknown as T | null;
    if (contact && accept(contact)) return contact;
  }
  return null;
}

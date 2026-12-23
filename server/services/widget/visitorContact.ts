/**
 * The contact a widget visitor is known by, in one order for every server
 * path that asks:
 *
 *   1. the contact their visitor sessions are linked to. That link is made
 *      for the visitor's own contact, and moves to an existing one only on a
 *      proof (the store's signed customer id, a verified address, the
 *      signed continuity cookie), so a customer signed in on a second device has it
 *      while the contact's metadata still names the first device;
 *   2. the contact whose metadata carries the visitor id (made before the
 *      visitor had a session row).
 *
 * The visitor id is the SIGNED one, never a request field. A failed read
 * throws: "no contact" makes callers create one.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { ANON_CONTACT_NAME } from './anonymousContact.js';
import { unverifiedKey } from './claimedIdentity.js';

export async function findVisitorContact<T extends { id: string }>(
  sb: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  columns = 'id',
): Promise<T | null> {
  const { data: session, error: sessionError } = await sb
    .from('visitor_sessions')
    .select('contact_id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .not('contact_id', 'is', null)
    .order('last_seen_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (sessionError) throw new Error(`visitor_contact_lookup_failed: ${sessionError.message}`);
  if (session?.contact_id) {
    if (columns === 'id') return { id: session.contact_id } as T;
    const { data, error } = await sb
      .from('contacts')
      .select(columns)
      .eq('workspace_id', workspaceId)
      .eq('id', session.contact_id)
      .maybeSingle();
    if (error) throw new Error(`visitor_contact_lookup_failed: ${error.message}`);
    if (data) return data as unknown as T;
  }

  const { data, error } = await sb
    .from('contacts')
    .select(columns)
    .eq('workspace_id', workspaceId)
    .contains('metadata', { visitor_id: visitorId })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`visitor_contact_lookup_failed: ${error.message}`);
  return (data as unknown as T | null) || null;
}

/**
 * Whether the contact says who the visitor is: a name, an email or a phone,
 * the ones only noted because another contact holds them included. The
 * placeholder every conversation gets (anonymousContact.ts) says nothing. A
 * failed read throws.
 */
export async function contactSaysWho(sb: SupabaseClient, workspaceId: string, contactId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('contacts')
    .select('name, email, phone, metadata')
    .eq('workspace_id', workspaceId)
    .eq('id', contactId)
    .maybeSingle();
  if (error) throw new Error(`contact_read_failed: ${error.message}`);
  if (!data) return false;
  const meta = (data.metadata && typeof data.metadata === 'object' ? data.metadata : {}) as Record<string, unknown>;
  return !!((data.name && data.name !== ANON_CONTACT_NAME) || data.email || data.phone
    || meta[unverifiedKey('email')] || meta[unverifiedKey('phone')]);
}

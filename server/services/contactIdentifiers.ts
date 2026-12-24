/**
 * The e-mail and phone of a contact the team creates, imports or edits
 * (server/routes/contacts.ts): stored in one spelling, and compared the way
 * the unique indexes on contacts compare them.
 *
 * The widget and the store sign-ins store `sara@shop.com` and
 * `+989121234567`; a contact typed as `Sara@Shop.com` or `+98 912 123 4567`
 * is the same customer and is stored the same way.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import { readRows } from '../lib/pagedRows.js';
import { toAsciiDigits } from './phoneVerification/phone.js';

/** An e-mail as stored: no spaces around it, lower case; null when blank. */
export function storedEmail(value: string): string | null {
  return value.trim().toLowerCase() || null;
}

/** What people write between the digits of one number (and the marks that turn it left to right). */
const PHONE_SEPARATORS = /[\s().\-\u2010-\u2015\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/**
 * A phone as stored: Persian and Arabic-Indic digits as ASCII, and one plain
 * number (at most the 15 digits a number can have) as its digits and `+`.
 * Anything more than that — an extension, two numbers in one field — keeps
 * what was typed, because its digits run together would dial somebody else.
 */
export function storedPhone(value: string): string | null {
  const typed = toAsciiDigits(value).trim();
  const number = typed.replace(PHONE_SEPARATORS, '');
  return /^\+?\d{4,15}$/.test(number) ? number : typed || null;
}

export interface ContactIdentifiers {
  email: string | null;
  phone: string | null;
}

/** The keys the unique indexes contacts_workspace_{email,phone}_unique_not_blank give a row. */
function identityKeys(row: ContactIdentifiers): string[] {
  const keys: string[] = [];
  const email = (row.email ?? '').trim().toLowerCase();
  if (email) keys.push(`email:${email}`);
  const phone = (row.phone ?? '').replace(/[^0-9+]/g, '');
  if (phone) keys.push(`phone:${phone}`);
  return keys;
}

/**
 * The rows of an import that are new to the workspace: one whose e-mail or
 * phone a contact of the workspace already has, or an earlier row of the same
 * file, is left out. The contact that is there is not changed.
 */
export async function withoutKnownContacts<T extends ContactIdentifiers>(
  sb: SupabaseClient,
  workspaceId: string,
  rows: T[],
): Promise<{ fresh: T[]; error: { message?: string } | null }> {
  const taken = new Set<string>();
  if (rows.some((row) => identityKeys(row).length > 0)) {
    const { data, error } = await readRows<ContactIdentifiers & { id: string }>((from, to) => sb
      .from('contacts')
      .select('id, email, phone')
      .eq('workspace_id', workspaceId)
      .or('email.not.is.null,phone.not.is.null')
      .order('id', { ascending: true })
      .range(from, to));
    if (error) return { fresh: [], error };
    for (const contact of data) for (const key of identityKeys(contact)) taken.add(key);
  }
  const fresh = rows.filter((row) => {
    const keys = identityKeys(row);
    if (keys.some((key) => taken.has(key))) return false;
    for (const key of keys) taken.add(key);
    return true;
  });
  return { fresh, error: null };
}

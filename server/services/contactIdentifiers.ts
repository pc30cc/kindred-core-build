/**
 * The e-mail and phone of a contact the team creates, imports or edits
 * (server/routes/contacts.ts): stored in one spelling, and compared the way
 * the unique indexes on contacts compare them.
 *
 * The widget and the store sign-ins store `sara@shop.com` and
 * `+989121234567`; a contact typed as `Sara@Shop.com` or `+98 912 123 4567`
 * is the same customer and is stored the same way. A phone without its country
 * code (0912…) is made whole by the platform's edition. Contacts stored before
 * keep their spelling, so the team's contact is compared with every one of it.
 */
import type { SupabaseClient } from '@supabase/supabase-js';
import type { Edition } from '../../shared/edition.js';
import { PHONE_SEPARATORS } from '../../shared/contactRow.js';
import { readRows } from '../lib/pagedRows.js';
import { contactPhoneSpellings, toAsciiDigits, wholeContactPhone } from './phoneVerification/phone.js';
import { findHolders } from './widget/claimedIdentity.js';

/** An e-mail as stored: no spaces around it, lower case; null when blank. */
export function storedEmail(value: string): string | null {
  return value.trim().toLowerCase() || null;
}

/**
 * A phone as stored: Persian and Arabic-Indic digits as ASCII, and one plain
 * number (at most the 15 digits a number can have) whole: its digits and `+`.
 * Anything more than that — an extension, two numbers in one field — keeps
 * what was typed, because its digits run together would dial somebody else.
 */
export function storedPhone(value: string, edition: Edition | null): string | null {
  const typed = toAsciiDigits(value).trim();
  const number = typed.replace(PHONE_SEPARATORS, '');
  return /^(?:\+|00)?\d{4,15}$/.test(number) ? wholeContactPhone(number, edition) : typed || null;
}

/**
 * The phone to store when the team saves a contact that is there: undefined
 * when the number was not touched, which leaves the row's own spelling alone.
 */
export function editedPhone(typed: string | null, held: string | null, edition: Edition | null): string | null | undefined {
  if ((typed ?? '').trim() === (held ?? '').trim()) return undefined;
  return typed === null ? null : storedPhone(typed, edition);
}

/**
 * Whether a contact of the workspace, other than `exceptId`, holds this phone
 * in a spelling the unique index does not take for it (0912… for +98912…).
 */
export async function phoneHeldInOtherSpelling(
  sb: SupabaseClient,
  workspaceId: string,
  phone: string | null | undefined,
  edition: Edition | null,
  exceptId?: string,
): Promise<boolean> {
  if (!phone) return false;
  const others = contactPhoneSpellings(phone, edition).filter((spelling) => spelling !== phone);
  const found = await Promise.all(others.map((spelling) => findHolders(sb, workspaceId, null, spelling)));
  return found.some(({ phone: holder }) => !!holder && holder.id !== exceptId);
}

export interface ContactIdentifiers {
  email: string | null;
  phone: string | null;
}

/**
 * The keys the unique indexes contacts_workspace_{email,phone}_unique_not_blank
 * give a row, with the phone whole: two spellings of one number are one key.
 */
function identityKeys(row: ContactIdentifiers, edition: Edition | null): string[] {
  const keys: string[] = [];
  const email = (row.email ?? '').trim().toLowerCase();
  if (email) keys.push(`email:${email}`);
  const phone = (row.phone ?? '').replace(/[^0-9+]/g, '');
  if (phone) keys.push(`phone:${wholeContactPhone(phone, edition)}`);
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
  edition: Edition | null,
): Promise<{ fresh: T[]; error: { message?: string } | null }> {
  const taken = new Set<string>();
  if (rows.some((row) => identityKeys(row, edition).length > 0)) {
    const { data, error } = await readRows<ContactIdentifiers & { id: string }>((from, to) => sb
      .from('contacts')
      .select('id, email, phone')
      .eq('workspace_id', workspaceId)
      .or('email.not.is.null,phone.not.is.null')
      .order('id', { ascending: true })
      .range(from, to));
    if (error) return { fresh: [], error };
    for (const contact of data) for (const key of identityKeys(contact, edition)) taken.add(key);
  }
  const fresh = rows.filter((row) => {
    const keys = identityKeys(row, edition);
    if (keys.some((key) => taken.has(key))) return false;
    for (const key of keys) taken.add(key);
    return true;
  });
  return { fresh, error: null };
}

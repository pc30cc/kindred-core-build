import { asciiDigits, asciiNumber } from './asciiDigits.js';

/**
 * What a contact the team types or imports may hold. One rule for the server
 * (server/routes/contacts.ts), which refuses a request with anything else in
 * it, and for the panel's import, which leaves such a row out and names it, so
 * one row does not keep the rest of the file out.
 */
export const CONTACT_ROW_LIMITS = {
  email: 320,
  name: 200,
  phone: 64,
  notes: 10_000,
  /** Tags of one contact, and the length of one. */
  tags: 64,
  tag: 64,
  /** Contacts of one import request. */
  rows: 5_000,
} as const;

/** The address check of zod's `.email()`, which the rest of the API uses. */
export const CONTACT_EMAIL = /^(?!\.)(?!.*\.\.)([A-Z0-9_'+\-.]*)[A-Z0-9_+-]@([A-Z0-9][A-Z0-9-]*\.)+[A-Z]{2,}$/i;

/** What people write between the digits of one number (and the marks that turn it left to right). */
export const PHONE_SEPARATORS = /[\s().\-\u2010-\u2015\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;
/** The digits a phone has: the widget's form asks for the same (`isValidPhone`, public/widget/runtime.js). */
const PHONE_DIGITS = { min: 6, max: 20 };

/**
 * Whether what was typed can be a contact's phone, in any script's digits.
 * More than one plain number (an extension, two numbers in one field) is
 * kept as typed, so only its least length counts.
 */
export function isContactPhone(typed: string): boolean {
  const digits = asciiDigits(typed).match(/\d/g)?.length ?? 0;
  if (digits < PHONE_DIGITS.min) return false;
  const one = asciiNumber(typed).replace(PHONE_SEPARATORS, '').replace(/^\+/, '').length === digits;
  return !one || digits <= PHONE_DIGITS.max;
}

export type ContactRowField = 'email' | 'name' | 'phone' | 'tags' | 'notes';

/** The first field of an import row the server would refuse; null when it takes the row. */
export function refusedContactField(row: {
  email?: string; name?: string; phone?: string; tags?: string[]; notes?: string;
}): ContactRowField | null {
  const email = row.email?.trim();
  if (email && (email.length > CONTACT_ROW_LIMITS.email || !CONTACT_EMAIL.test(email))) return 'email';
  if (row.phone?.trim() && !isContactPhone(row.phone)) return 'phone';
  for (const field of ['name', 'phone', 'notes'] as const) {
    if ((row[field]?.length ?? 0) > CONTACT_ROW_LIMITS[field]) return field;
  }
  const tags = row.tags ?? [];
  if (tags.length > CONTACT_ROW_LIMITS.tags || tags.some((tag) => tag.length > CONTACT_ROW_LIMITS.tag)) return 'tags';
  return null;
}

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

export type ContactRowField = 'email' | 'name' | 'phone' | 'tags' | 'notes';

/** The first field of an import row the server would refuse; null when it takes the row. */
export function refusedContactField(row: {
  email?: string; name?: string; phone?: string; tags?: string[]; notes?: string;
}): ContactRowField | null {
  const email = row.email?.trim();
  if (email && (email.length > CONTACT_ROW_LIMITS.email || !CONTACT_EMAIL.test(email))) return 'email';
  for (const field of ['name', 'phone', 'notes'] as const) {
    if ((row[field]?.length ?? 0) > CONTACT_ROW_LIMITS[field]) return field;
  }
  const tags = row.tags ?? [];
  if (tags.length > CONTACT_ROW_LIMITS.tags || tags.some((tag) => tag.length > CONTACT_ROW_LIMITS.tag)) return 'tags';
  return null;
}

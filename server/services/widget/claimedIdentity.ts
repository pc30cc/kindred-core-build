/**
 * Visitor-claimed vs. proven contact identifiers (email / phone).
 *
 * An email address or phone number TYPED into the widget (pre-chat form,
 * `visitor_email` on POST /message, the call widget's pre-call form) is only
 * a claim: anyone can type anyone's address. It must therefore never be used
 * to find an EXISTING contact and attach the visitor to it — doing so linked
 * the visitor's sessions to that contact, issued a continuity cookie for it,
 * and let /identity/me, /identity/history and /message expose the real
 * customer's details and conversations to whoever typed the address.
 *
 * Rules implemented here:
 *  - Unproven identifiers only ever land on the visitor's OWN contact (the
 *    one already tied to their visitor id) or on a brand-new contact.
 *  - If another contact already holds the identifier, the claim is kept only
 *    in metadata on the visitor's own contact, so what was typed is not lost.
 *  - `metadata.unverified_email` / `metadata.unverified_phone` (the claim
 *    marker) says that the contact's column is NOT proven: when an unproven
 *    identifier is written to a column, the marker holds the same value; when
 *    it could not be written, the column is empty and the marker holds what
 *    was typed. A column that carries a marker is never taken for a proven
 *    one, whatever value the marker holds. Only a proof clears the marker.
 *  - A visitor may correct their own claim: the column and its marker change
 *    together, in one write (`claimChanges`). An address typed beside a value
 *    that stays (a proven one, or a claim whose replacement another contact
 *    holds) is kept as `metadata.other_email` / `metadata.other_phone`, and
 *    the marker is left alone.
 *  - A later proven identity (verify/confirm, an e-mail the connected store or
 *    WHMCS says it has confirmed) for an identifier releases it from a contact
 *    that only claimed it instead of adopting that contact.
 *  - Only proven identifiers resolve to an existing contact.
 *  - What the team takes off a contact is gone from its metadata too, and
 *    what a site or a store sends with every page or message does not bring it
 *    back (`removed_email` / `removed_phone`, fingerprints only). The visitor
 *    who types it again does, and so does a proof.
 *  - The e-mail and phone of a signed-in store customer's profile are claims
 *    too: the store signs which customer is here, not that the address is
 *    theirs. Such a customer is found by the store's own id
 *    (commerce/storeContact.ts, commerce/whmcs/contact.ts).
 *
 * "The same address" is what the unique indexes on contacts compare: the
 * e-mail without surrounding spaces and in lower case, the phone as its
 * digits and "+" (contact_identifier_holders, migration 321). A contact may
 * have been typed or imported in any spelling.
 */
import { createHash } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import { toAsciiDigits } from '../phoneVerification/phone.js';

export type IdentifierColumn = 'email' | 'phone';

export const IDENTIFIER_COLUMNS: readonly IdentifierColumn[] = ['email', 'phone'];

/** Metadata key recording that the column value is only a visitor claim. */
export function unverifiedKey(column: IdentifierColumn): 'unverified_email' | 'unverified_phone' {
  return column === 'email' ? 'unverified_email' : 'unverified_phone';
}

/** Metadata key of an address or number this contact also gave, kept beside the column's. */
export function otherKey(column: IdentifierColumn): 'other_email' | 'other_phone' {
  return column === 'email' ? 'other_email' : 'other_phone';
}

/** Metadata key: fingerprints of what the team took off the column, never the values. */
function removedKey(column: IdentifierColumn): 'removed_email' | 'removed_phone' {
  return column === 'email' ? 'removed_email' : 'removed_phone';
}

export function normalizeEmail(v?: string | null): string | null {
  const s = (v || '').trim().toLowerCase();
  return s.length > 0 ? s : null;
}

export function normalizePhone(v?: string | null): string | null {
  if (!v) return null;
  // Persian and Arabic-Indic digits as ASCII (a Persian keyboard types
  // them), then keep + and digits only.
  const s = toAsciiDigits(v).trim().replace(/[^\d+]/g, '');
  return s.length >= 4 ? s : null;
}

/** An address or number as the unique indexes compare it; empty when there is none. */
function compared(column: IdentifierColumn, value: unknown): string {
  if (typeof value !== 'string') return '';
  return column === 'email' ? value.trim().toLowerCase() : value.replace(/[^0-9+]/g, '');
}

/** Whether two spellings are one address or number, as the unique indexes compare them. */
export function sameIdentifier(column: IdentifierColumn, a: unknown, b: unknown): boolean {
  return compared(column, a) !== '' && compared(column, a) === compared(column, b);
}

export interface HolderRow {
  id: string;
  name?: string | null;
  email?: string | null;
  phone?: string | null;
  visitor_code?: string | null;
  metadata?: Record<string, unknown> | null;
}

type Holders = Record<IdentifierColumn, HolderRow | null>;

/** "Function does not exist" (before migration 321): Postgres 42883, the data layer's PGRST202. */
function isMissingFunction(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  return code === '42883' || code === 'PGRST202';
}

/** Before migration 321: the contact holding exactly this spelling. */
async function findExactHolder(
  sb: SupabaseClient,
  workspaceId: string,
  column: IdentifierColumn,
  value: string,
): Promise<HolderRow | null> {
  const { data, error } = await sb
    .from('contacts')
    .select('id, name, email, phone, visitor_code, metadata')
    .eq('workspace_id', workspaceId)
    .eq(column, value)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`contact_holder_lookup_failed: ${error.message}`);
  const row = data as HolderRow | null;
  return row?.id ? row : null;
}

/** The contacts of this workspace that hold the email / the phone, in whatever spelling. */
export async function findHolders(
  sb: SupabaseClient,
  workspaceId: string,
  email: string | null,
  phone: string | null,
): Promise<Holders> {
  const out: Holders = { email: null, phone: null };
  if (!email && !phone) return out;
  const { data, error } = await sb.rpc('contact_identifier_holders', {
    p_workspace_id: workspaceId, p_email: email, p_phone: phone,
  });
  if (error && !isMissingFunction(error)) throw new Error(`contact_holder_lookup_failed: ${error.message}`);
  if (error || !Array.isArray(data)) {
    if (email) out.email = await findExactHolder(sb, workspaceId, 'email', email);
    if (phone) out.phone = await findExactHolder(sb, workspaceId, 'phone', phone);
    return out;
  }
  for (const row of data as Array<HolderRow & { matched?: string }>) {
    if (row?.id && (row.matched === 'email' || row.matched === 'phone')) out[row.matched] = row;
  }
  return out;
}

/**
 * True when the contact's column was only ever claimed, never proven: it
 * carries a claim marker. The marker's own value does not matter (a contact
 * written before the marker and the column changed together may hold two
 * different ones); a proof removes it.
 */
export function isClaimOnly(
  row: { metadata?: Record<string, unknown> | null },
  column: IdentifierColumn,
): boolean {
  const marker = (row.metadata || {})[unverifiedKey(column)];
  return typeof marker === 'string' && marker !== '';
}

/**
 * An address or number this contact gave that is not in its own column
 * (another contact holds it, or the column has another one), or null: what
 * the panel shows as "not confirmed" (getUnconfirmedIdentifier,
 * src/features/contacts/utils.ts).
 */
export function unconfirmedIdentifier(row: OwnContactIdentifiers | null | undefined, column: IdentifierColumn): string | null {
  const meta = row?.metadata || {};
  for (const value of [meta[unverifiedKey(column)], meta[otherKey(column)]]) {
    if (typeof value === 'string' && compared(column, value) && !sameIdentifier(column, value, row?.[column])) return value.trim();
  }
  return null;
}

const fingerprint = (column: IdentifierColumn, value: unknown): string | null => {
  const text = compared(column, value);
  return text ? createHash('sha256').update(text).digest('hex') : null;
};

/** The metadata of a contact whose e-mail or phone the team emptied: what stood there, and the claim that spoke for it, are gone. */
export function metadataWithoutRemoved(
  existing: OwnContactIdentifiers,
  metadata: Record<string, unknown>,
  column: IdentifierColumn,
): Record<string, unknown> {
  const { [unverifiedKey(column)]: claimed, ...next } = metadata;
  const before = Array.isArray(next[removedKey(column)]) ? next[removedKey(column)] as unknown[] : [];
  const removed = new Set([...before, fingerprint(column, claimed), fingerprint(column, existing[column])]);
  removed.delete(null);
  if (removed.has(fingerprint(column, next[otherKey(column)]))) delete next[otherKey(column)];
  return { ...next, [removedKey(column)]: [...removed].slice(-10) };
}

/** Whether the team took this address or number off the contact. */
export function isRemovedByTeam(
  row: { metadata?: Record<string, unknown> | null } | null | undefined,
  column: IdentifierColumn,
  value: unknown,
): boolean {
  const removed = row?.metadata?.[removedKey(column)];
  const print = fingerprint(column, value);
  return !!print && Array.isArray(removed) && removed.includes(print);
}

export interface ProvenIdentifierResolution {
  /** The contact that owns the identity, or null: the caller's own or a new one. */
  contact: HolderRow | null;
  /** The email / phone when that contact may carry it (null: another contact owns it). */
  email: string | null;
  phone: string | null;
}

/**
 * PROVEN identifiers only (verify/confirm, an e-mail the store confirmed): the
 * contact that owns this email/phone. A contact that merely CLAIMED the
 * identifier (typed, never verified) and is not the caller's own contact is
 * released instead — its column is cleared (the claim stays in its metadata
 * for the operator) — so the proven owner never joins a contact somebody
 * else opened with their address, and that address is free for them.
 * `provenEarlier` names a holder the same proof already settled (the contact
 * of this very store user), whatever its marker says.
 */
export async function resolveProvenIdentifiers(
  sb: SupabaseClient,
  workspaceId: string,
  email: string | null,
  phone: string | null,
  ownContactId: string | null,
  provenEarlier: (holder: HolderRow) => boolean = () => false,
): Promise<ProvenIdentifierResolution> {
  const holders = await findHolders(sb, workspaceId, email, phone);
  let contact: HolderRow | null = null;
  for (const column of IDENTIFIER_COLUMNS) {
    const holder = holders[column];
    if (!holder) continue;
    if (holder.id !== ownContactId && isClaimOnly(holder, column) && !provenEarlier(holder)) {
      await releaseClaim(sb, workspaceId, holder, column);
      // One contact may have claimed both: its other column is released next,
      // from what this write left on the row.
      holders[column] = null;
      continue;
    }
    contact ??= holder;
  }
  const mayCarry = (column: IdentifierColumn) => !holders[column] || holders[column]?.id === contact?.id;
  return { contact, email: mayCarry('email') ? email : null, phone: mayCarry('phone') ? phone : null };
}

async function releaseClaim(
  sb: SupabaseClient,
  workspaceId: string,
  holder: HolderRow,
  column: IdentifierColumn,
): Promise<void> {
  const { data: updated, error } = await sb
    .from('contacts')
    .update({ [column]: null, updated_at: new Date().toISOString() })
    .eq('id', holder.id)
    .eq('workspace_id', workspaceId)
    .select('metadata');
  if (error) throw new Error(`claim_release_failed: ${error.message}`);
  // The marker keeps the released value. It is written only when it held
  // another one: the address must not vanish from the contact.
  const value = holder[column];
  const meta = (updated as Array<{ metadata?: Record<string, unknown> | null }> | null)?.[0]?.metadata || holder.metadata || {};
  const marker = meta[unverifiedKey(column)];
  if (!value || sameIdentifier(column, marker, value)) return;
  await sb
    .from('contacts')
    .update({ metadata: { ...meta, [unverifiedKey(column)]: value, [otherKey(column)]: marker } })
    .eq('id', holder.id)
    .eq('workspace_id', workspaceId);
}

export interface UnverifiedIdentifierPlacement {
  /** Value that may be written to `contacts.email` (null → metadata only). */
  email: string | null;
  /** Value that may be written to `contacts.phone` (null → metadata only). */
  phone: string | null;
  /** Metadata recording the claim (`unverified_email` / `unverified_phone`). */
  metadata: Record<string, string>;
}

/**
 * UNPROVEN identifiers: decide where a visitor-typed email/phone may be
 * stored on the visitor's own (or new) contact. Never returns — or links —
 * any other contact. A NEW contact takes the placement as it is; an existing
 * one takes `claimChanges` of it.
 */
export async function placeUnverifiedIdentifiers(
  sb: SupabaseClient,
  workspaceId: string,
  email: string | null,
  phone: string | null,
  ownContactId: string | null,
): Promise<UnverifiedIdentifierPlacement> {
  const out: UnverifiedIdentifierPlacement = { email: null, phone: null, metadata: {} };
  const holders = await findHolders(sb, workspaceId, email, phone);
  const pairs: Array<[IdentifierColumn, string | null]> = [['email', email], ['phone', phone]];
  for (const [column, value] of pairs) {
    if (!value) continue;
    const holder = holders[column];
    if (holder && holder.id === ownContactId) {
      // Already on the visitor's own contact — keep whatever proof status
      // it has (a proven value must not be downgraded to a claim).
      out[column] = value;
      if (isClaimOnly(holder, column)) out.metadata[unverifiedKey(column)] = value;
      continue;
    }
    out.metadata[unverifiedKey(column)] = value;
    if (!holder) out[column] = value;
  }
  return out;
}

export interface OwnContactIdentifiers {
  email?: string | null;
  phone?: string | null;
  metadata?: Record<string, unknown> | null;
}

export interface IdentifierChanges {
  /** Columns to write (`email`, `phone`). */
  columns: Partial<Record<IdentifierColumn, string>>;
  /** Metadata keys to write in the same statement; null clears one. */
  metadata: Record<string, string | null>;
}

/** The placement when another contact took both values since it was decided (a lost unique-index race). */
export function claimsOnly(placement: UnverifiedIdentifierPlacement): UnverifiedIdentifierPlacement {
  return { email: null, phone: null, metadata: placement.metadata };
}

/**
 * What typed values change on the visitor's own EXISTING contact. The marker
 * and the column it speaks for change together or not at all.
 */
export function claimChanges(existing: OwnContactIdentifiers, placement: UnverifiedIdentifierPlacement): IdentifierChanges {
  const out: IdentifierChanges = { columns: {}, metadata: {} };
  const meta = existing.metadata || {};
  for (const column of IDENTIFIER_COLUMNS) {
    const typed = placement.metadata[unverifiedKey(column)];
    if (!typed) continue; // nothing typed, or a value this contact has proven
    const current = existing[column] || null;
    if (!current) {
      if (placement[column]) out.columns[column] = typed;
      out.metadata[unverifiedKey(column)] = typed;
    } else if (sameIdentifier(column, current, typed)) {
      out.metadata[unverifiedKey(column)] = typed;
    } else if (placement[column] && sameIdentifier(column, meta[unverifiedKey(column)], current)) {
      // The visitor's own claim, corrected: nobody holds the new value.
      out.columns[column] = typed;
      out.metadata[unverifiedKey(column)] = typed;
      out.metadata[otherKey(column)] = current;
    } else {
      out.metadata[otherKey(column)] = typed;
    }
  }
  return out;
}

/**
 * What PROVEN values change on the contact they resolved to: a blank column
 * and one that was only claimed take the proven value, and its marker goes.
 * A proven column is never overwritten. `resolution` says which values this
 * contact may carry; one another contact owns is kept in metadata.
 */
export function provenChanges(
  existing: OwnContactIdentifiers,
  identity: { email: string | null; phone: string | null },
  resolution: { email: string | null; phone: string | null },
): IdentifierChanges {
  const out: IdentifierChanges = { columns: {}, metadata: {} };
  const meta = existing.metadata || {};
  for (const column of IDENTIFIER_COLUMNS) {
    const value = identity[column];
    if (!value) continue;
    const current = existing[column] || null;
    const claimed = isClaimOnly(existing, column);
    if (current && sameIdentifier(column, current, value)) {
      if (claimed) out.metadata[unverifiedKey(column)] = null;
    } else if (resolution[column] && (!current || claimed)) {
      out.columns[column] = value;
      if (claimed) out.metadata[unverifiedKey(column)] = null;
      if (current) out.metadata[otherKey(column)] = current;
    } else if (!sameIdentifier(column, meta[otherKey(column)], value)) {
      out.metadata[otherKey(column)] = value;
    }
  }
  return out;
}

/** A unique-index race on email/phone (another request won the insert). */
export function isContactIdentityConflict(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null;
  if (e?.code !== '23505' || typeof e?.message !== 'string') return false;
  return e.message.includes('contacts_workspace_email_unique_not_blank')
    || e.message.includes('contacts_workspace_phone_unique_not_blank');
}

/**
 * The contact of a visitor who left their details in a form of the widget:
 * the leave-a-message form (POST /offline-messages) and a ticket
 * (POST /tickets). It is this visitor's own (their session's, or the one made
 * for their cookie), given what the form collected, or a new one made from
 * ANY of name, email or phone (a visitor who left only a phone must still be
 * called back; until 2026-10 only an email made one).
 *
 * SECURITY (C6): the typed email/phone are UNVERIFIED. They must never attach
 * the conversation to an existing contact that holds them: that filed the
 * visitor's thread (and the operator's replies) under somebody else's contact.
 * Reuse only this visitor's OWN contact; otherwise create one, storing an
 * address or number another contact already holds only as an unverified claim
 * in metadata so the operator still sees it (claimedIdentity.ts).
 */
import type { ServiceClient } from '../../supabase.js';
import { inTurn } from '../../lib/turns.js';
import { toAsciiDigits } from '../phoneVerification/phone.js';
import { ANON_CONTACT_NAME } from './anonymousContact.js';
import {
  claimChanges, claimsOnly, isContactIdentityConflict, placeUnverifiedIdentifiers, type UnverifiedIdentifierPlacement,
} from './claimedIdentity.js';

/**
 * A phone the visitor typed, as stored: Persian and Arabic-Indic digits as
 * ASCII, then + and digits only (identityMerge.ts does the same); null when
 * nothing is left.
 */
export function normalizeVisitorPhone(value?: string | null): string | null {
  if (!value) return null;
  const s = toAsciiDigits(value).trim().replace(/[^\d+]/g, '');
  return s || null;
}

/** The visitor's newest session in the workspace, and the contact it is linked to; both null for one who has none. */
export async function newestVisitorSession(
  sb: ServiceClient, workspaceId: string, visitorId: string | null,
): Promise<{ id: string | null; contactId: string | null }> {
  if (!visitorId) return { id: null, contactId: null };
  const { data: vs } = await sb
    .from('visitor_sessions')
    .select('id, contact_id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .order('last_seen_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return { id: vs?.id || null, contactId: (vs?.contact_id as string | null | undefined) || null };
}

/**
 * Looks for a visitor's contact, and makes one, one request at a time: a
 * double click, or a message and a ticket sent together, would make two.
 */
export const inContactTurn = <T>(workspaceId: string, visitorId: string | null, work: () => Promise<T>): Promise<T> =>
  (visitorId ? inTurn(`contact:${workspaceId}:${visitorId}`, work) : work());

interface OwnContact { id: string; name: string | null; email: string | null; phone: string | null; metadata: Record<string, unknown> | null }

export interface TypedDetails {
  workspaceId: string;
  /** The SIGNED visitor id, or null for a page that keeps no cookie. */
  visitorId: string | null;
  /** The contact known to be theirs (their session's), if any. */
  ownContactId: string | null;
  /** As stored: an e-mail in lower case, a phone as normalizeVisitorPhone gives it (a form's answer is so already). */
  typed: { name: string | null; email: string | null; phone: string | null };
  /** `metadata.source` of a new contact. */
  source: string;
}

/**
 * The visitor's contact with what they typed on it, or a new one; null when
 * they have none and typed nothing, or when none could be made.
 */
export const contactOfTypedDetails = (sb: ServiceClient, details: TypedDetails): Promise<string | null> =>
  inContactTurn(details.workspaceId, details.visitorId, () => placeTypedDetails(sb, details));

async function placeTypedDetails(sb: ServiceClient, input: TypedDetails): Promise<string | null> {
  const { workspaceId, visitorId, ownContactId, typed } = input;
  let own: OwnContact | null = null;
  if (ownContactId) {
    const { data } = await sb
      .from('contacts')
      .select('id, name, email, phone, metadata')
      .eq('workspace_id', workspaceId)
      .eq('id', ownContactId)
      .maybeSingle();
    own = data || null;
  }
  if (!own && visitorId) {
    const { data } = await sb
      .from('contacts')
      .select('id, name, email, phone, metadata')
      .eq('workspace_id', workspaceId)
      .contains('metadata', { visitor_id: visitorId })
      .limit(1)
      .maybeSingle();
    own = data || null;
  }
  const given = !!(typed.email || typed.phone || typed.name);
  const placement: UnverifiedIdentifierPlacement = given
    ? await placeUnverifiedIdentifiers(sb, workspaceId, typed.email, typed.phone, own?.id ?? null)
    : { email: null, phone: null, metadata: {} };

  if (own) {
    const ownRow = own;
    // The typed address and its claim marker change together, so an
    // address typed here before keeps saying it is only a claim.
    const patchFor = (free: UnverifiedIdentifierPlacement): Record<string, unknown> => {
      const changes = claimChanges(ownRow, free);
      return {
        ...(typed.name && (!ownRow.name || ownRow.name === ANON_CONTACT_NAME) ? { name: typed.name } : {}),
        ...changes.columns,
        ...(Object.keys(changes.metadata).length ? { metadata: { ...(ownRow.metadata || {}), ...changes.metadata } } : {}),
      };
    };
    const patch = patchFor(placement);
    if (Object.keys(patch).length) {
      const { error: patchErr } = await sb.from('contacts').update(patch).eq('id', ownRow.id);
      if (patchErr && isContactIdentityConflict(patchErr)) {
        await sb.from('contacts').update(patchFor(claimsOnly(placement))).eq('id', ownRow.id);
      }
    }
    return ownRow.id;
  }
  if (!given) return null;
  const insertContact = (cols: { email: string | null; phone: string | null }) => sb
    .from('contacts')
    .insert({
      workspace_id: workspaceId,
      email: cols.email,
      name: typed.name,
      phone: cols.phone,
      metadata: { source: input.source, visitor_id: visitorId, ...placement.metadata },
    })
    .select('id')
    .single();
  let { data: created, error: createErr } = await insertContact({ email: placement.email, phone: placement.phone });
  if (createErr && isContactIdentityConflict(createErr)) {
    ({ data: created, error: createErr } = await insertContact({ email: null, phone: null }));
  }
  return createErr ? null : created?.id || null;
}

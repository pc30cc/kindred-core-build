/**
 * Identity Merge Service
 * 
 * Handles the transition from anonymous visitor → identified contact.
 * Uses the atomic SQL function `merge_visitor_into_contact` for transactional safety.
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { resolveVisitorGeo } from '../geo/index.js';
import { countryNameFromCode, flagEmojiFromCountryCode, precisionRank } from '../geo/countryNames.js';
import { insertContactWithVisitorCode, backfillVisitorCode } from './visitorCode.js';
import { findLiveVisitorConversation, resolveVisitorConversationScope } from './visitorConversations.js';
import { findVisitorContact } from './visitorContact.js';
import { moveVisitorSubmissions } from './forms/store.js';
import {
  claimChanges,
  claimsOnly,
  isContactIdentityConflict,
  normalizeEmail,
  normalizePhone,
  placeUnverifiedIdentifiers,
  provenChanges,
  resolveProvenIdentifiers,
  type IdentifierChanges,
  type UnverifiedIdentifierPlacement,
} from './claimedIdentity.js';

export interface PreChatIdentityInput {
  name?: string | null;
  email?: string | null;
  phone?: string | null;
}

export interface StoreCustomerContact {
  /** The customer's contact (the visitor's own one included); null: a new one is made. */
  contactId: string | null;
  /** What the customer is found by next time, written on the contact. */
  metadata: Record<string, string>;
  /** The store confirmed `identity.email`: that address is proven. */
  emailVerified: boolean;
  /** The visitor's contact so far is another customer's: its conversations stay with it. */
  keepConversations: boolean;
  /** The customer's contact asked for again: another page may have made it meanwhile. */
  find: () => Promise<{ id: string } | null>;
}

export interface MergeOptions {
  workspaceId: string;
  visitorId: string;
  identity: PreChatIdentityInput;
  /**
   * Only for a verified store assertion (commerce/storeContact.ts). It proves
   * which customer of the store is here, so the contact was found by that,
   * never by `identity.email` / `identity.phone`, which stay claims.
   */
  storeCustomer?: StoreCustomerContact;
  /**
   * Only after the visitor PROVED control of `identity.email` / `identity.phone`
   * (POST /identity/verify/confirm with the delivered code). Without this the
   * identifiers are treated as unverified claims: they never select or link an
   * existing contact — see claimedIdentity.ts.
   */
  verifiedIdentifiers?: boolean;
  method: 'cookie' | 'email' | 'phone' | 'token' | 'prechat' | 'manual';
  ipAddress?: string | null;
  /** Country code from Cloudflare's CF-IPCountry header on THIS request
   * (server/utils/clientIp.ts's getClientCountry) — lets location
   * resolution fall back to a country-level centroid even when no
   * geo_enrichment provider is configured and the cache is cold. */
  cfCountry?: string | null;
}

export interface MergeResult {
  contactId: string;
  visitorId: string;
  conversationsMerged: number;
  isNewContact: boolean;
}

/**
 * Best-effort location for `contacts.metadata` (city/country/country_flag —
 * the fields ContactDetailPage's getLocationFromMetadata() already reads).
 *
 * Two independent signals, both optional, either can supply a result:
 *   1. The visitor's own session ip_hash → resolveVisitorGeo's cache
 *      (geo_ip_cache, warmed by the widget's own /track ingest endpoint)
 *      — precise (city-level) when a real
 *      geo_enrichment provider or maxmind_local is configured.
 *   2. `cfCountry` — Cloudflare's CF-IPCountry header on THIS request —
 *      drives resolveVisitorGeo's country-centroid fallback. This is the
 *      one that actually matters on a deployment with NO geo provider
 *      configured at all (this workspace, at time of writing): without
 *      it, resolveVisitorGeo has no country to fall back to and silently
 *      resolves to source:'none', and neither the cache nor
 *      visitor_sessions.geo_* ever gets populated for anyone (centroid
 *      results, unlike provider ones, are never cached — cheap to redo).
 * Returns {} (nothing to merge) on any miss or failure; never throws,
 * since a missing location must never block identification.
 */
async function resolveContactGeoPatch(
  config: ServerConfig,
  supabase: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  cfCountry: string | null,
): Promise<Record<string, unknown>> {
  try {
    const { data: session } = await supabase
      .from('visitor_sessions')
      .select('ip_hash')
      .eq('workspace_id', workspaceId)
      .eq('visitor_id', visitorId)
      .not('ip_hash', 'is', null)
      .order('last_seen_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    const ipHash = typeof session?.ip_hash === 'string' ? session.ip_hash : undefined;
    if (!ipHash && !cfCountry) return {};

    const geo = await resolveVisitorGeo(config, workspaceId, {
      country: cfCountry, city: null, ip_hash: ipHash ?? null, raw_ip: null,
    });
    const patch: Record<string, unknown> = {};
    if (geo.city) patch.city = geo.city;
    const countryName = geo.country && geo.country.length > 2
      ? geo.country
      : countryNameFromCode(geo.country_code) ?? geo.country ?? null;
    if (countryName) patch.country = countryName;
    if (geo.country_code) patch.country_code = geo.country_code;
    const flag = flagEmojiFromCountryCode(geo.country_code);
    if (flag) patch.country_flag = flag;
    // Precision marker so a later coarse pass (country centroid) can never
    // clobber a city-level result from MaxMind / a configured provider.
    patch.location_precision = geo.source === 'centroid' || geo.source === 'session'
      ? 'centroid'
      : geo.city
        ? 'city'
        : geo.region
          ? 'region'
          : geo.country_code
            ? 'country'
            : 'centroid';
    patch.location_source = geo.source;
    return patch;
  } catch {
    return {};
  }
}

/**
 * Upsert contact and merge visitor sessions/conversations atomically.
 *
 * Rules:
 * - NEVER overwrite existing verified email/phone
 * - Always preserve previously merged history
 * - All merges are audited via identity_merges
 */
export async function mergeVisitorIdentity(
  config: ServerConfig,
  supabase: SupabaseClient,
  opts: MergeOptions
): Promise<MergeResult> {
  const email = normalizeEmail(opts.identity.email);
  const phone = normalizePhone(opts.identity.phone);
  const name = opts.identity.name?.trim() || null;
  // Best-effort — resolved once regardless of new-vs-existing contact so
  // both branches below can fold it into whichever metadata write they
  // already do, instead of a second read/update pass.
  // Privacy gate (Phase 10): the raw IP may only be persisted when the
  // workspace opted in via widget_settings.store_raw_ip, and then in the
  // identity_merges row. The contact itself holds none: its visitor's session
  // does.
  let mayStoreRawIp = false;
  try {
    const { data: wsRow } = await supabase
      .from('widget_settings')
      .select('store_raw_ip')
      .eq('workspace_id', opts.workspaceId)
      .maybeSingle();
    mayStoreRawIp = wsRow?.store_raw_ip === true;
  } catch { /* fail closed */ }
  const persistableIp = mayStoreRawIp ? (opts.ipAddress || null) : null;

  const geoPatch = await resolveContactGeoPatch(
    config, supabase, opts.workspaceId, opts.visitorId, opts.cfCountry ?? null,
  );

  // SECURITY: an email/phone is only allowed to resolve an EXISTING contact
  // when it is proven (verify/confirm code, or an e-mail the store confirmed).
  // Visitor-typed values (pre-chat, call-widget pre-call form) are claims:
  // matching them to an existing contact linked the attacker's visitor to the
  // victim's contact, which then exposed the victim's PII (/identity/me),
  // conversation history (/identity/history) and continuity cookie.
  const store = opts.storeCustomer;
  const verified = {
    email: opts.verifiedIdentifiers || store?.emailVerified ? email : null,
    phone: opts.verifiedIdentifiers ? phone : null,
  };

  // 1. The visitor's own contact (visitor history — most accurate continuation),
  //    or the one the store's customer id found.
  const ownContact = await findVisitorContact<{ id: string }>(supabase, opts.workspaceId, opts.visitorId);
  const known: { id: string } | null = !store ? ownContact : store.contactId ? { id: store.contactId } : null;

  // 2. Proven identity: the contact that owns the identifier wins (the same
  //    person on another device). A contact that only CLAIMED it is released.
  const resolveProven = () => resolveProvenIdentifiers(
    supabase, opts.workspaceId, verified.email, verified.phone, known?.id ?? null,
  );
  let resolution = verified.email || verified.phone ? await resolveProven() : null;
  let contact: { id: string } | null = resolution?.contact ?? known;
  let isNewContact = false;

  // Where unproven identifiers may be written (own/new contact only; a value
  // another contact holds is kept as a metadata claim, never linked).
  const placement: UnverifiedIdentifierPlacement = await placeUnverifiedIdentifiers(
    supabase, opts.workspaceId, verified.email ? null : email, verified.phone ? null : phone, contact?.id ?? null,
  );

  // 3. Create new contact if none exists
  if (!contact) {
    const buildPayloadWith = (cols: { email: string | null; phone: string | null }) =>
      (visitorCode: string | null) => ({
        workspace_id: opts.workspaceId,
        name: name || null,
        email: cols.email,
        phone: cols.phone,
        visitor_code: visitorCode,
        metadata: {
          visitor_id: opts.visitorId,
          source: 'widget',
          first_method: opts.method,
          ...placement.metadata,
          ...store?.metadata,
          ...geoPatch,
        },
      });
    let { data: created, error } = await insertContactWithVisitorCode(
      supabase,
      buildPayloadWith({ email: resolution?.email ?? placement.email, phone: resolution?.phone ?? placement.phone }),
      'id',
    );
    if (error && isContactIdentityConflict(error)) {
      // A concurrent request of the same person made their contact first: the
      // proof, or the store's customer id, resolves it now.
      if (resolution) {
        resolution = await resolveProven();
        contact = resolution.contact;
      }
      if (!contact && store) contact = await store.find();
      if (!contact && !resolution) {
        // Another request took the address after our check — keep the claim in
        // metadata only; never fall back to that contact.
        ({ data: created, error } = await insertContactWithVisitorCode(
          supabase, buildPayloadWith({ email: null, phone: null }), 'id',
        ));
      }
    }
    if (!contact) {
      if (error || !created) {
        throw new Error(`contact_insert_failed: ${(error as { message?: string } | null)?.message || 'unknown'}`);
      }
      contact = created as { id: string };
      isNewContact = true;
    }
  }
  if (!isNewContact) {
    // Update only fields that are currently empty (never overwrite verified data)
    const { data: existing, error: readError } = await supabase
      .from('contacts')
      .select('name, email, phone, metadata, visitor_code')
      .eq('id', contact.id)
      .maybeSingle();
    // `metadata` is written whole below: on a row that was not read, that
    // would replace everything the contact holds. The caller answers an error
    // and the next try finds the same contact.
    if (readError || !existing) throw new Error(`contact_read_failed: ${readError?.message || 'not found'}`);

    // A contact touched before any name was known (e.g. identified by
    // email/phone alone on an earlier visit) has `name: null` — a plain
    // `!existing.name` check already treats that as unset, so a real name
    // typed into pre-chat later gets saved correctly. The `!== 'Visitor'`
    // half of this check only matters for LEGACY rows that still carry the
    // literal placeholder string from before this module wrote null.
    const hasRealName = !!existing.name && existing.name !== 'Visitor';
    const updates: Record<string, unknown> = {};
    if (!hasRealName && name) updates.name = name;

    const meta = (existing.metadata as Record<string, unknown>) || {};
    // The email/phone columns and the claim markers that speak for them
    // change together (claimedIdentity.ts): what an unverified visitor typed,
    // or a proven value, which clears the marker.
    const identifiersFor = (taken: boolean): IdentifierChanges => {
      const proofs = provenChanges(existing, verified, { email: null, phone: null, ...(taken ? null : resolution) });
      const claims = claimChanges(existing, taken ? claimsOnly(placement) : placement);
      return { columns: { ...proofs.columns, ...claims.columns }, metadata: { ...proofs.metadata, ...claims.metadata } };
    };
    let identifiers = identifiersFor(false);
    const metadataChanged = () => Object.entries({ ...identifiers.metadata, ...store?.metadata })
      .some(([k, v]) => (meta[k] ?? null) !== v);
    // Never overwrite a location the contact already has (could be
    // manually edited, or simply more precise than this pass's guess) —
    // only fill in whatever's still blank.
    const metaGeoFill: Record<string, unknown> = {};
    const hasLocation = !!(meta.city || meta.country);
    const incomingRank = precisionRank(geoPatch.location_precision as string | undefined);
    const storedRank = precisionRank(meta.location_precision as string | undefined);
    // Fill blanks always; overwrite an existing location ONLY when this pass
    // is strictly more precise (city > region > country > centroid).
    const mayUpgrade = hasLocation && incomingRank > storedRank;
    const take = (key: string) => !meta[key] || mayUpgrade;
    if (geoPatch.city && take('city')) metaGeoFill.city = geoPatch.city;
    if (geoPatch.country && take('country')) metaGeoFill.country = geoPatch.country;
    if (geoPatch.country_code && take('country_code')) metaGeoFill.country_code = geoPatch.country_code;
    if (geoPatch.country_flag && take('country_flag')) metaGeoFill.country_flag = geoPatch.country_flag;
    if (Object.keys(metaGeoFill).length && geoPatch.location_precision) {
      metaGeoFill.location_precision = geoPatch.location_precision;
      metaGeoFill.location_source = geoPatch.location_source;
    }
    // The visitor just identified themselves — the placeholder contact
    // created at conversation start is no longer anonymous.
    const identified = !!(name || email || phone);
    const withIdentifiers = () => {
      const row: Record<string, unknown> = { ...updates, ...identifiers.columns };
      if (!meta.visitor_id || Object.keys(metaGeoFill).length || (identified && meta.anonymous) || metadataChanged()) {
        row.metadata = {
          ...meta,
          visitor_id: opts.visitorId,
          ...metaGeoFill,
          ...identifiers.metadata,
          ...store?.metadata,
          ...(identified ? { anonymous: false } : {}),
        };
      }
      return row;
    };

    let row = withIdentifiers();
    if (Object.keys(row).length > 0) {
      const contactId = contact.id;
      const write = () => supabase
        .from('contacts').update({ ...row, updated_at: new Date().toISOString() }).eq('id', contactId);
      let { error: updateError } = await write();
      if (updateError && isContactIdentityConflict(updateError)) {
        // Another contact took the address after our check: it is kept in
        // metadata, and the columns stay as they are.
        identifiers = identifiersFor(true);
        row = withIdentifiers();
        ({ error: updateError } = await write());
      }
      if (updateError) throw new Error(`contact_update_failed: ${updateError.message}`);
    }

    // Legacy contact (predates the 021 migration) or one whose earlier
    // insert exhausted its collision-retry budget — backfill lazily, race-
    // safe, same as ensureVisitorContact's lookup of an existing one. Kept
    // as its own statement (not folded into `updates` above) so its
    // `WHERE visitor_code IS NULL` guard never gates the unrelated
    // name/email/phone/metadata fields in the combined update.
    if (!existing.visitor_code) {
      await backfillVisitorCode(supabase, contact.id);
    }
  }

  // Proven identity landed on a different contact than the visitor's own
  // placeholder: move THIS visitor's sessions and their conversations over.
  // (merge_visitor_into_contact only claims sessions/conversations whose
  // contact_id is null or already the target, so without this the visitor
  // would stay pinned to the placeholder.) Unproven input never reaches here.
  if ((resolution || store) && ownContact && ownContact.id !== contact.id) {
    await repointVisitorToContact(
      supabase, opts.workspaceId, opts.visitorId, ownContact.id, contact.id, { conversations: !store?.keepConversations },
    );
  }

  // 4. Atomic merge via SQL function (links sessions + re-links conversations + audit)
  const { data: mergeResult, error: mergeError } = await supabase.rpc('merge_visitor_into_contact', {
    _workspace_id: opts.workspaceId,
    _visitor_id: opts.visitorId,
    _contact_id: contact.id,
    _method: opts.method,
    _metadata: { ip: persistableIp, is_new_contact: isNewContact },
  });

  if (mergeError) throw new Error(`merge_failed: ${mergeError.message}`);

  return {
    contactId: contact.id,
    visitorId: opts.visitorId,
    conversationsMerged: (mergeResult as { conversations_merged?: number } | null)?.conversations_merged || 0,
    isNewContact,
  };
}

/**
 * Link a visitor to the contact a continuity token of ours names: a proof,
 * as a delivered code is, so a contact this device had before (a guest's) is
 * left and its thread comes along. Their session row must exist. Makes no
 * contact and changes none; throws when the link could not be written.
 */
export async function attachVisitorToContact(
  supabase: SupabaseClient,
  opts: { workspaceId: string; visitorId: string; contactId: string },
): Promise<void> {
  const { workspaceId, visitorId, contactId } = opts;
  const own = await findVisitorContact<{ id: string }>(supabase, workspaceId, visitorId);
  if (own && own.id !== contactId) {
    await repointVisitorToContact(supabase, workspaceId, visitorId, own.id, contactId);
  }
  const { error } = await supabase.rpc('merge_visitor_into_contact', {
    _workspace_id: workspaceId,
    _visitor_id: visitorId,
    _contact_id: contactId,
    _method: 'token',
    _metadata: { reattach: true },
  });
  if (error) throw new Error(`merge_failed: ${error.message}`);
}

/**
 * Move a visitor from `fromContactId` (their placeholder) to `toContactId`
 * (the contact a PROVEN identity resolved to): their own sessions, and the
 * conversations started from those sessions that still point at the
 * placeholder (`move`: not when that contact is another customer's), each
 * with its last activity (updated_at) as it was, and what they answered in
 * the workspace's forms. Scoped to this visitor's
 * sessions so no other visitor's data moves.
 */
async function repointVisitorToContact(
  supabase: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  fromContactId: string,
  toContactId: string,
  move: { conversations: boolean } = { conversations: true },
): Promise<void> {
  const { data: sessions, error: readErr } = await supabase
    .from('visitor_sessions')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId);
  // Unread, their conversations would stay behind without a word.
  if (readErr) throw new Error(`session_read_failed: ${readErr.message}`);
  const sessionIds = ((sessions || []) as Array<{ id: string }>).map((s) => s.id);
  const { error: sessErr } = await supabase
    .from('visitor_sessions')
    .update({ contact_id: toContactId })
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .eq('contact_id', fromContactId);
  if (sessErr) throw new Error(`session_repoint_failed: ${sessErr.message}`);
  if (!move.conversations) return;
  await moveVisitorSubmissions(supabase, workspaceId, visitorId, fromContactId, toContactId);
  if (sessionIds.length === 0) return;
  const { error: convErr } = await supabase
    .from('conversations')
    .update({ contact_id: toContactId })
    .eq('workspace_id', workspaceId)
    .eq('contact_id', fromContactId)
    .in('visitor_session_id', sessionIds);
  if (convErr) throw new Error(`conversation_repoint_failed: ${convErr.message}`);
}

/**
 * Smart history continuation (GET /identity/history): the visitor's live
 * conversation — open, pending or resolved (one current conversation per
 * visitor, owner 2026-10-24: visitorConversations.ts) — in the scope every
 * widget request keeps (resolveVisitorConversationScope): of the contact
 * their sessions are linked to (a proven one included, so a verified visitor
 * goes on in their open thread on another device), of their own contact or
 * of the sessions themselves, the newest by updated_at, whatever its age.
 * Never a closed one, another channel's conversation or an unanswered
 * greeting: a visitor whose thread has ended starts afresh, and the widget
 * lists the old one under «گفتگوهای قبلی». Null when there is none.
 */
export async function findContinuableConversation(
  supabase: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  contactId: string | null,
): Promise<{ id: string; updatedAt: string } | null> {
  const scope = await resolveVisitorConversationScope(supabase, workspaceId, visitorId);
  const live = await findLiveVisitorConversation(supabase, workspaceId, {
    ...scope, linkedContactIds: [...(scope.linkedContactIds || []), ...(contactId ? [contactId] : [])],
  });
  return live ? { id: live.id, updatedAt: live.updatedAt || '' } : null;
}

/**
 * Cross-widget visitor identity continuity.
 *
 * The chat widget (pre-chat form) and the call widget (pre-call form) are two
 * separate runtimes on the same page, but they must behave as ONE identity:
 *
 *   - A visitor who completed the chat pre-chat form must not be asked again
 *     by the call widget — the call starts immediately with the same contact.
 *   - A visitor who completed the pre-call form (or a callback request) must
 *     not be asked again by the chat pre-chat form.
 *
 * Both surfaces share the signed `dvsid` visitor cookie and the contact
 * continuity cookie, so this module centralizes the resolution chain:
 *
 *   1. `visitor_sessions.contact_id` for this visitor
 *   2. `contacts.metadata.visitor_id` (row written by mergeVisitorIdentity)
 *   3. the signed continuity cookie (survives cookie partitioning / rotation)
 *
 * Whatever path resolves, the contact is re-pinned on the visitor's sessions
 * and the continuity cookie is refreshed so the next surface resolves on the
 * fastest path.
 */
import type { Request, Response } from 'express';
import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../config.js';
import { enrichVisitorSessionGeo } from '../geo/index.js';
import { getClientCountry, getClientIp, hashIp } from '../../utils/clientIp.js';
import {
  createSignedContactContinuityToken,
  readContinuityCookie,
  resolveContinuityToken,
  setContinuityCookie,
} from './continuity.js';

export interface WidgetContact {
  id: string;
  name: string | null;
  email: string | null;
  phone: string | null;
  avatar_url: string | null;
  /**
   * Canonical key when the avatar is an object we stored. Internal: a
   * serializer derives the public link from it (storage/urlResolver.ts)
   * and must not pass the key itself to a client.
   */
  avatar_storage_key?: string | null;
}

export type IdentitySource = 'chat_widget' | 'call_widget';

async function getContactById(
  sb: SupabaseClient,
  workspaceId: string,
  contactId: string,
): Promise<WidgetContact | null> {
  const { data } = await sb
    .from('contacts')
    .select('id, name, email, phone, avatar_url, avatar_storage_key')
    .eq('workspace_id', workspaceId)
    .eq('id', contactId)
    .maybeSingle();
  return (data as WidgetContact) || null;
}

/**
 * Network identity for the CURRENT request, resolved once and reused by every
 * writer that touches `visitor_sessions`.
 *
 * `ipRaw` is already privacy-gated: it is non-null only when the workspace
 * opted in via `widget_settings.store_raw_ip`. `rawIp` (in-memory only) is
 * the un-gated address, used for geo lookup / hashing within this request and
 * never persisted directly.
 */
export interface SessionNetworkContext {
  /** sha256-derived, safe at rest. Empty string → unknown IP. */
  ipHash: string | null;
  /** Persistable raw IP (null unless store_raw_ip = true). */
  ipRaw: string | null;
  /** In-memory raw IP for geo resolution. Never persist this directly. */
  rawIp: string | null;
  /** Country code from CF-IPCountry, only when behind a trusted proxy. */
  cfCountry: string | null;
}

export async function resolveSessionNetworkContext(
  sb: SupabaseClient,
  req: Request,
  workspaceId: string,
): Promise<SessionNetworkContext> {
  const rawIp = getClientIp(req);
  const ipHash = hashIp(rawIp) || null;
  let storeRawIp = false;
  try {
    const { data } = await sb
      .from('widget_settings')
      .select('store_raw_ip')
      .eq('workspace_id', workspaceId)
      .maybeSingle();
    storeRawIp = data?.store_raw_ip === true;
  } catch { /* fail closed: do not persist raw IP */ }
  return {
    ipHash,
    ipRaw: storeRawIp ? rawIp : null,
    rawIp,
    cfCountry: getClientCountry(req),
  };
}

/** Columns to apply on a visitor_sessions insert/update for this request. */
function networkPatch(net?: SessionNetworkContext | null): Record<string, unknown> {
  if (!net) return {};
  return {
    ...(net.ipHash ? { ip_hash: net.ipHash } : {}),
    // Always written so turning store_raw_ip off clears stale raw IPs.
    ip_raw: net.ipRaw,
  };
}

/**
 * THE single visitor-session writer shared by the chat widget, the call widget
 * and the identity bootstrap. Every surface goes through here so session
 * creation, IP hashing, raw-IP privacy and geo enrichment can never drift
 * apart (they used to: the call widget had its own copy that wrote ip_hash but
 * never enriched geo, so call-only visitors had no country/city at all).
 *
 * Pass `net` (see resolveSessionNetworkContext) so the row is created WITH its
 * network identity, and `opts.config` so the same canonical geo pipeline that
 * /api/widget/track uses runs for this visitor too.
 */
export interface EnsureSessionOptions {
  /** Required to run geo enrichment (fire-and-forget, never blocks). */
  config?: ServerConfig;
  /** Mark the visitor online so they appear in the Visitors list. */
  touchPresence?: boolean;
  /**
   * `pageUrl` is only a fallback — the call widget knows the site's origin,
   * not the page the visitor is on. Use it for a NEW session / presence row,
   * but never overwrite an existing current_page with it: doing so on every
   * call-widget load rewrote a real URL (set by the chat widget's /track)
   * with the bare origin, so the next /track saw a "navigation" and recorded
   * a duplicate page view plus an extra update pair on every reload of a
   * site running both widgets.
   */
  pageUrlOnlyOnCreate?: boolean;
}

export async function ensureVisitorSessionRow(
  sb: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  pageUrl: string | null,
  source: IdentitySource,
  net?: SessionNetworkContext | null,
  opts: EnsureSessionOptions = {},
): Promise<string | null> {
  let sessionId: string | null = null;
  let previousIpHash: string | null = null;
  // Keep call-widget reloads from rewriting the same session and presence.
  // Well below the 240-second database liveness window.
  const now = Date.now();
  const SESSION_TOUCH_MS = 60_000;
  let isNewSession = false;
  try {
    const { data: existing } = await sb
      .from('visitor_sessions')
      .select('id, ip_hash, ip_raw, current_page, last_seen_at')
      .eq('workspace_id', workspaceId)
      .eq('visitor_id', visitorId)
      .order('last_seen_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (existing?.id) {
      previousIpHash = (existing.ip_hash as string | null) ?? null;
      const lastSeenMs = Date.parse(existing.last_seen_at || '');
      const networkChanged = !!net && (
        (net.ipHash && net.ipHash !== existing.ip_hash) ||
        net.ipRaw !== existing.ip_raw
      );
      const pageChanged = !!pageUrl && !opts.pageUrlOnlyOnCreate && pageUrl !== existing.current_page;
      if (!Number.isFinite(lastSeenMs) || now - lastSeenMs >= SESSION_TOUCH_MS ||
          networkChanged || pageChanged) {
        await sb
          .from('visitor_sessions')
          .update({
            last_seen_at: new Date(now).toISOString(),
            ...(pageUrl && !opts.pageUrlOnlyOnCreate ? { current_page: pageUrl } : {}),
            ...networkPatch(net),
          })
          .eq('id', existing.id);
      }
      sessionId = existing.id;
    } else {
      isNewSession = true;
      const { data: created } = await sb
        .from('visitor_sessions')
        .insert({
          workspace_id: workspaceId,
          visitor_id: visitorId,
          current_page: pageUrl,
          metadata: { source },
          ...networkPatch(net),
        })
        .select('id')
        .maybeSingle();
      sessionId = created?.id ?? null;
    }
  } catch {
    return null;
  }
  if (!sessionId) return null;

  if (opts.touchPresence) {
    await upsertVisitorPresence(sb, workspaceId, sessionId, pageUrl, {
      keepExistingPage: !!opts.pageUrlOnlyOnCreate,
    });
  }

  // Same canonical geo pipeline as the chat widget's /track — shared code, not
  // a second implementation — and now the same rule for WHEN it runs: a new
  // session, a changed network identity, or geo not yet resolved. It used to
  // run on every call, i.e. a geo lookup plus a visitor_sessions UPDATE on
  // every call-widget page load for a visitor whose location was long known.
  // Fire-and-forget so no widget request waits on it; a failed read of
  // geo_resolved_at (or a database without the column) means "enrich", as
  // before.
  if (opts.config && net) {
    const geoConfig = opts.config;
    const resolvedSessionId = sessionId;
    const ipChanged = !!previousIpHash && !!net.ipHash && previousIpHash !== net.ipHash;
    void (async () => {
      try {
        if (!isNewSession && !ipChanged) {
          const { data: row, error } = await sb
            .from('visitor_sessions')
            .select('geo_resolved_at')
            .eq('id', resolvedSessionId)
            .maybeSingle();
          if (!error && row?.geo_resolved_at) return;
        }
        await enrichVisitorSessionGeo(geoConfig, {
          sessionId: resolvedSessionId,
          workspaceId,
          ipHash: net.ipHash,
          rawIp: net.rawIp,
          country: net.cfCountry,
          previousIpHash,
        });
      } catch { /* best effort */ }
    })();
  }
  return sessionId;
}

/**
 * Keep a widget visitor visible in the Online Visitors list. Best effort.
 *
 * A session has ONE presence row (unique index, migration 326). Two widgets
 * of one page may start it at the same moment: the one that comes second
 * finds its insert refused and updates the row the other one made.
 */
export async function upsertVisitorPresence(
  sb: SupabaseClient,
  workspaceId: string,
  sessionId: string,
  pageUrl: string | null,
  options: {
    /** Leave an existing row's current_page as it is (see pageUrlOnlyOnCreate). */
    keepExistingPage?: boolean;
    /** The session was made by this very request: insert without looking first. */
    newSession?: boolean;
  } = {},
): Promise<void> {
  // By session, never by row id: it is one row, whoever made it.
  const markOnline = () => sb.from('visitor_presence').update({
    status: 'online',
    ...(options.keepExistingPage ? {} : { current_page: pageUrl }),
    updated_at: new Date().toISOString(),
  }).eq('visitor_session_id', sessionId);
  try {
    if (!options.newSession) {
      const { data: existing, error: readError } = await sb
        .from('visitor_presence')
        .select('id, status, current_page, updated_at')
        .eq('visitor_session_id', sessionId)
        .maybeSingle();
      // A failed read is not "no row": it must not add one.
      if (existing?.id || readError) {
        const lastTouchMs = Date.parse(existing?.updated_at || '');
        if (existing?.status !== 'online' ||
            !Number.isFinite(lastTouchMs) || Date.now() - lastTouchMs >= 60_000 ||
            (!options.keepExistingPage && existing.current_page !== pageUrl)) {
          await markOnline();
        }
        return;
      }
    }
    const { error: insertError } = await sb.from('visitor_presence').insert({
      workspace_id: workspaceId,
      visitor_session_id: sessionId,
      status: 'online',
      current_page: pageUrl,
    });
    if (insertError?.code === '23505' && !options.keepExistingPage) await markOnline();
  } catch { /* best effort */ }
}

/** Pin the contact on every session of this visitor that has none yet. */
export async function pinContactOnVisitorSessions(
  sb: SupabaseClient,
  workspaceId: string,
  visitorId: string,
  contactId: string,
): Promise<void> {
  try {
    await sb
      .from('visitor_sessions')
      .update({ contact_id: contactId })
      .eq('workspace_id', workspaceId)
      .eq('visitor_id', visitorId)
      .is('contact_id', null);
  } catch { /* best effort */ }
}

/** Steps 1 + 2 of the resolution chain (no cookie involved). */
export async function findContactForVisitor(
  sb: SupabaseClient,
  workspaceId: string,
  visitorId: string,
): Promise<WidgetContact | null> {
  const { data: session } = await sb
    .from('visitor_sessions')
    .select('contact_id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .not('contact_id', 'is', null)
    .order('last_seen_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (session?.contact_id) {
    const c = await getContactById(sb, workspaceId, session.contact_id as string);
    if (c) return c;
  }
  // Fallback: the contact row itself remembers the visitor that created it,
  // which covers the case where the pre-chat merge ran before any session
  // row existed for this visitor. Asked as `@>`, the form the index serves
  // (migration 321b).
  const { data: byMeta } = await sb
    .from('contacts')
    .select('id, name, email, phone, avatar_url, avatar_storage_key')
    .eq('workspace_id', workspaceId)
    .contains('metadata', { visitor_id: visitorId })
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  return (byMeta as WidgetContact) || null;
}

/**
 * Refresh the contact continuity cookie.
 *
 * The cookie is a signed, database-independent token
 * (createSignedContactContinuityToken), verified by resolveContinuityToken()
 * without a lookup. This used to ALSO insert a user_continuity_tokens row for
 * a freshly generated random token whenever the cookie was missing — a token
 * that was never returned to anyone, so the row could never be presented,
 * used or revoked: one dead INSERT per identified visitor per browser (per
 * visit where third-party cookies are dropped), in a table whose cleanup
 * only removes revoked rows. The one-time continuity LINK
 * (widgetIdentity.ts) still persists its token, because it hands it out.
 * `sb` and `source` are kept so callers stay unchanged.
 */
export async function issueContinuityCookieForContact(
  _sb: SupabaseClient,
  req: Request,
  res: Response,
  workspaceId: string,
  contactId: string,
  _source: IdentitySource,
): Promise<void> {
  try {
    setContinuityCookie(res, createSignedContactContinuityToken(workspaceId, contactId), req);
  } catch { /* best effort */ }
}

/** Step 3: restore the contact from the continuity cookie and re-link it. */
export async function restoreContactFromContinuity(
  sb: SupabaseClient,
  req: Request,
  workspaceId: string,
  visitorId: string,
  source: IdentitySource,
): Promise<WidgetContact | null> {
  const token = readContinuityCookie(req);
  if (!token) return null;
  try {
    const restored = await resolveContinuityToken(sb, workspaceId, token);
    if (!restored.valid || !restored.contactId) return null;
    await sb.rpc('merge_visitor_into_contact', {
      _workspace_id: workspaceId,
      _visitor_id: visitorId,
      _contact_id: restored.contactId,
      _method: 'token',
      _metadata: { source: `${source}_continuity` },
    });
    return await getContactById(sb, workspaceId, restored.contactId);
  } catch {
    return null;
  }
}

/**
 * Full resolution chain used by both widgets' bootstrap paths. Returns the
 * known contact (or null) and leaves the visitor session + continuity cookie
 * consistent so the *other* widget resolves the same identity instantly.
 */
export async function resolveKnownContact(
  sb: SupabaseClient,
  req: Request,
  res: Response,
  workspaceId: string,
  visitorId: string,
  source: IdentitySource,
): Promise<WidgetContact | null> {
  const contact =
    (await findContactForVisitor(sb, workspaceId, visitorId)) ||
    (await restoreContactFromContinuity(sb, req, workspaceId, visitorId, source));
  if (!contact) return null;
  await pinContactOnVisitorSessions(sb, workspaceId, visitorId, contact.id);
  await issueContinuityCookieForContact(sb, req, res, workspaceId, contact.id, source);
  return contact;
}
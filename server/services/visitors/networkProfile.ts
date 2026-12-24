/**
 * Canonical Visitor Network Profile — THE source of truth for every
 * operator-facing surface that shows a visitor's IP / geo / device.
 *
 * Consumed by: Visitors (list, detail, map), Inbox (conversation sidebar),
 * Call Center (live queue, calls, call detail), Callbacks, Contacts.
 *
 * ── Why this module exists ────────────────────────────────────────────────
 * Before it, three independent readers existed:
 *   - visitors/intelligence.ts re-ran `resolveVisitorGeo()` per row (N+1, and
 *     it ignored the `geo_*` columns that ingestion had already persisted),
 *   - useConversations.ts derived the Inbox flag from the *contact's newest*
 *     session instead of the conversation's own session,
 *   - contacts.ts had its own, weaker, IP permission rule.
 * They could and did disagree. Now they all call in here.
 *
 * ── Read-path precedence (NO provider lookup ever happens here) ───────────
 *   1. persisted `visitor_sessions.geo_*`      → authoritative
 *   2. `geo_ip_cache`      (ip_hash keyed, TTL) → canonical cache
 *   3. `visitor_geo_cache` (ip_hash keyed, TTL) → earlier versions' cache, no longer written
 *   4. legacy `visitor_sessions.country/city`   → compatibility only
 *   5. unavailable
 *
 * Provider resolution belongs exclusively to the WRITE path
 * (`enrichVisitorSessionGeo`, invoked at ingestion). A UI read must never
 * cause an outbound geo lookup — that is what produced N+1 provider calls on
 * every Visitors poll.
 *
 * Caches are keyed on `ip_hash`, so two different visitors only ever share a
 * cache entry when they genuinely share an IP.
 */
import { createHmac } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { platformSigningSecret } from '../../lib/platformSecret.js';
import { getServiceClient } from '../../supabase.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { maskIp } from '../../utils/clientIp.js';
import { countryNameFromCode, toCountryCode } from '../geo/countryNames.js';
import { selectInChunks } from '../../lib/chunkedIn.js';

export type GeoSourceCategory =
  | 'persisted'
  | 'cache'
  | 'provider'
  | 'centroid'
  | 'session'
  | 'none';

export interface VisitorNetworkGeo {
  country_code: string | null;
  country: string | null;
  region: string | null;
  city: string | null;
  latitude: number | null;
  longitude: number | null;
  timezone: string | null;
  /** Coarse category — safe for UI grouping/counters. */
  source: GeoSourceCategory;
  /** Concrete producer, e.g. 'maxmind_local' | 'ipapi' | 'centroid'. */
  provider: string | null;
  accuracy_level: 'city' | 'region' | 'country' | null;
  is_fallback: boolean;
  resolved_at: string | null;
}

/**
 * A `visitor_sessions` row as SESSION_NETWORK_COLUMNS selects it. Every column
 * may be absent (callers and tests hand over partial rows); anything else on
 * the row rides along untouched.
 */
export interface SessionNetworkRow {
  id?: string;
  visitor_id?: string | null;
  workspace_id?: string;
  contact_id?: string | null;
  browser?: string | null;
  device?: string | null;
  os?: string | null;
  country?: string | null;
  city?: string | null;
  ip_hash?: string | null;
  ip_raw?: string | null;
  geo_country_code?: string | null;
  geo_country_name?: string | null;
  geo_region?: string | null;
  geo_city?: string | null;
  geo_latitude?: number | null;
  geo_longitude?: number | null;
  geo_timezone?: string | null;
  geo_source_provider?: string | null;
  geo_accuracy_level?: VisitorNetworkGeo['accuracy_level'];
  geo_is_fallback?: boolean | null;
  geo_resolved_at?: string | null;
  last_seen_at?: string | null;
  [column: string]: unknown;
}

/** A `geo_ip_cache` (or legacy `visitor_geo_cache`) row. */
export interface IpCacheRow {
  ip_hash?: string | null;
  source?: string | null;
  country_code?: string | null;
  country_name?: string | null;
  country?: string | null;
  region?: string | null;
  city?: string | null;
  latitude?: number | null;
  longitude?: number | null;
  timezone?: string | null;
  accuracy_level?: VisitorNetworkGeo['accuracy_level'];
  is_fallback?: boolean | null;
  resolved_at?: string | null;
  expires_at?: string | null;
  [column: string]: unknown;
}

export interface VisitorNetworkIp {
  /** Real address. Non-null ONLY for owner/admin with the plan capability. */
  raw: string | null;
  /** What the UI may render: raw, masked, a stable placeholder, or ''. */
  display: string;
  /** Always null: the stored hash stays on the server. The field stays for clients that name it. */
  hash: null;
  /** true when the plan does not include `contact_ip_visibility`. */
  locked: boolean;
  can_view_raw: boolean;
}

export interface VisitorNetworkProfile {
  visitor_session_id: string;
  visitor_id: string | null;
  workspace_id: string;
  ip: VisitorNetworkIp;
  geo: VisitorNetworkGeo;
  device: { browser: string | null; os: string | null; device: string | null };
  /**
   * When this visitor was last seen, ISO-8601.
   *
   * Already the column every one of these resolvers orders by to decide which
   * session IS the profile, so it costs nothing to say which one it picked —
   * and a contact card that names a country without saying when is a fact
   * with no date on it.
   */
  last_seen_at: string | null;
}

// ────────────────────────────────────────────────────────────────────────────
// IP visibility policy — ONE rule for Visitors, Inbox, Contacts, Call Center.
//
//   plan lacks `contact_ip_visibility` → nothing at all leaves the server
//                                        (no raw, no mask, no hash)
//   entitled + owner/admin             → raw IP when it was persisted,
//                                        else a stable placeholder
//   entitled + any other member        → masked IP ("185.23.xxx.xxx") when raw
//                                        was persisted, else the placeholder
//
// The stored `ip_hash` itself leaves the server for nobody.
//
// `store_raw_ip = false` means no raw IP was ever written, so even an owner
// only ever sees the placeholder. Privacy and entitlement are therefore
// independent gates and both are enforced here, server-side.
// ────────────────────────────────────────────────────────────────────────────

export interface IpVisibilityPolicy {
  entitled: boolean;
  canViewRaw: boolean;
}

export function isAdminWorkspaceRole(role: string | null | undefined): boolean {
  return role === 'owner' || role === 'admin';
}

export async function resolveIpVisibilityPolicy(
  config: ServerConfig,
  workspaceId: string,
  viewerRole: string | null | undefined,
): Promise<IpVisibilityPolicy> {
  let entitled = false;
  try {
    const r = await checkEntitlementFromDB(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      'contact_ip_visibility',
      { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
    );
    entitled = r.allowed === true;
  } catch {
    entitled = false; // fail closed
  }
  return { entitled, canViewRaw: entitled && isAdminWorkspaceRole(viewerRole) };
}

/**
 * Stable placeholder of an address nobody may read (e.g. "a1b2·c3d4"): the
 * same for the same stored hash, derived from it with the platform's secret so
 * it is not a part of the hash, whenever that was written.
 */
export function hashPlaceholder(ipHash: string | null | undefined): string {
  if (!ipHash) return '—';
  const code = createHmac('sha256', platformSigningSecret()).update(`visitor-ip-placeholder:v1|${ipHash}`).digest('hex');
  return `${code.slice(0, 4)}·${code.slice(4, 8)}`;
}

export function buildIpView(
  session: { ip_hash?: string | null; ip_raw?: string | null },
  policy: IpVisibilityPolicy,
): VisitorNetworkIp {
  if (!policy.entitled) {
    return { raw: null, display: '', hash: null, locked: true, can_view_raw: false };
  }
  const raw = session.ip_raw ?? null;
  const hash = session.ip_hash ?? null;
  if (policy.canViewRaw) {
    return {
      raw,
      display: raw ?? hashPlaceholder(hash),
      hash: null,
      locked: false,
      can_view_raw: true,
    };
  }
  return {
    raw: null,
    display: raw ? maskIp(raw) : hashPlaceholder(hash),
    hash: null,
    locked: false,
    can_view_raw: false,
  };
}

// ────────────────────────────────────────────────────────────────────────────
// Geo normalization
// ────────────────────────────────────────────────────────────────────────────

const EMPTY_GEO: VisitorNetworkGeo = {
  country_code: null, country: null, region: null, city: null,
  latitude: null, longitude: null, timezone: null,
  source: 'none', provider: null, accuracy_level: null,
  is_fallback: false, resolved_at: null,
};

export function accuracyOf(g: { city: string | null; region: string | null; country_code: string | null }):
  'city' | 'region' | 'country' | null {
  if (g.city) return 'city';
  if (g.region) return 'region';
  if (g.country_code) return 'country';
  return null;
}

/**
 * Map a stored `geo_source_provider` value onto the coarse UI category.
 * Historical rows stored the category itself ('provider' | 'cache' | ...);
 * newer rows store the concrete provider name ('maxmind_local', 'ipapi', …).
 * Both must land on the same category so the Visitors legend never shows the
 * same resolution two different ways.
 */
export function categorizeGeoSource(
  provider: string | null | undefined,
  isFallback: boolean,
): GeoSourceCategory {
  const p = (provider || '').toLowerCase();
  if (!p) return isFallback ? 'session' : 'none';
  if (p === 'cache') return 'cache';
  if (p === 'centroid') return 'centroid';
  if (p === 'session' || p === 'cf' || p === 'cloudflare') return 'session';
  if (p === 'none' || p === 'disabled') return 'none';
  return isFallback ? 'centroid' : 'provider';
}

/** Country code is normalized here, on the server — never with UI heuristics. */
function normalizeCountry(code: unknown, name: unknown): { code: string | null; name: string | null } {
  const cc = toCountryCode(typeof code === 'string' ? code : null)
    ?? toCountryCode(typeof name === 'string' ? name : null);
  const resolved = countryNameFromCode(cc);
  if (resolved) return { code: cc, name: resolved };
  const fallbackName = typeof name === 'string' && name.trim() && !toCountryCode(name) ? name : null;
  return { code: cc, name: fallbackName };
}

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Step 1 — persisted `geo_*`. Authoritative; never overwritten by a fallback. */
export function geoFromPersistedSession(s: SessionNetworkRow): VisitorNetworkGeo | null {
  const hasAny =
    s.geo_country_code || s.geo_country_name || s.geo_city || s.geo_region ||
    num(s.geo_latitude) !== null || num(s.geo_longitude) !== null;
  if (!hasAny) return null;
  const c = normalizeCountry(s.geo_country_code, s.geo_country_name);
  const isFallback = s.geo_is_fallback === true;
  const geo: VisitorNetworkGeo = {
    country_code: c.code,
    country: c.name,
    region: s.geo_region ?? null,
    city: s.geo_city ?? null,
    latitude: num(s.geo_latitude),
    longitude: num(s.geo_longitude),
    timezone: s.geo_timezone ?? null,
    source: 'persisted',
    provider: s.geo_source_provider ?? null,
    accuracy_level: null,
    is_fallback: isFallback,
    resolved_at: s.geo_resolved_at ?? null,
  };
  geo.accuracy_level = s.geo_accuracy_level ?? accuracyOf(geo);
  return geo;
}

function geoFromIpCache(row: IpCacheRow): VisitorNetworkGeo {
  const c = normalizeCountry(row.country_code, row.country_name ?? row.country);
  const geo: VisitorNetworkGeo = {
    country_code: c.code,
    country: c.name,
    region: row.region ?? null,
    city: row.city ?? null,
    latitude: num(row.latitude),
    longitude: num(row.longitude),
    timezone: row.timezone ?? null,
    source: 'cache',
    provider: row.source ?? 'cache',
    accuracy_level: row.accuracy_level ?? null,
    is_fallback: row.is_fallback === true,
    resolved_at: row.resolved_at ?? null,
  };
  if (!geo.accuracy_level) geo.accuracy_level = accuracyOf(geo);
  return geo;
}

/** Step 4 — legacy `country`/`city` columns. Lowest precedence, by design. */
function geoFromLegacySession(s: SessionNetworkRow): VisitorNetworkGeo | null {
  if (!s.country && !s.city) return null;
  const c = normalizeCountry(s.country, s.country);
  const geo: VisitorNetworkGeo = {
    ...EMPTY_GEO,
    country_code: c.code,
    country: c.name,
    city: s.city ?? null,
    source: 'session',
    provider: null,
    is_fallback: true,
  };
  geo.accuracy_level = accuracyOf(geo);
  return geo;
}

function notExpired(expiresAt: unknown): boolean {
  if (!expiresAt) return true;
  const t = new Date(String(expiresAt)).getTime();
  return Number.isFinite(t) ? t >= Date.now() : true;
}

export const SESSION_NETWORK_COLUMNS =
  'id, visitor_id, workspace_id, contact_id, browser, device, os, country, city, ' +
  'ip_hash, ip_raw, geo_country_code, geo_country_name, geo_region, geo_city, ' +
  'geo_latitude, geo_longitude, geo_timezone, geo_source_provider, ' +
  'geo_accuracy_level, geo_is_fallback, geo_resolved_at, last_seen_at';

/**
 * Build a profile from an already-fetched session row plus (optionally) a
 * cache row for its ip_hash. Pure — no I/O, so it is directly unit-testable.
 */
export function buildNetworkProfile(
  session: SessionNetworkRow,
  policy: IpVisibilityPolicy,
  cacheRow?: IpCacheRow | null,
): VisitorNetworkProfile {
  // An expired cache row is treated as absent here too, not only in the batch
  // query — otherwise a caller passing a stale row would surface old geo.
  const usableCache = cacheRow && notExpired(cacheRow.expires_at) ? cacheRow : null;
  const geo =
    geoFromPersistedSession(session) ??
    (usableCache ? geoFromIpCache(usableCache) : null) ??
    geoFromLegacySession(session) ??
    EMPTY_GEO;
  return {
    visitor_session_id: session.id as string,
    visitor_id: session.visitor_id ?? null,
    workspace_id: session.workspace_id as string,
    ip: buildIpView(session, policy),
    geo,
    device: {
      browser: session.browser ?? null,
      os: session.os ?? null,
      device: session.device ?? null,
    },
    last_seen_at: session.last_seen_at ?? null,
  };
}

/**
 * Batch resolver. One session query + at most two cache queries, regardless of
 * how many sessions are requested — this is what keeps Inbox / Visitors /
 * Calls lists free of N+1 lookups.
 *
 * Always workspace-scoped: a session id belonging to another workspace simply
 * does not come back, so no caller can use it for a cross-workspace read.
 */
export async function resolveNetworkProfiles(
  config: ServerConfig,
  workspaceId: string,
  sessionIds: string[],
  policy: IpVisibilityPolicy,
): Promise<Map<string, VisitorNetworkProfile>> {
  const out = new Map<string, VisitorNetworkProfile>();
  const ids = Array.from(new Set(sessionIds.filter(Boolean)));
  if (!ids.length) return out;
  const sb = getServiceClient(config);
  const rows = await selectInChunks<SessionNetworkRow>(ids, (chunk) =>
    sb
      .from('visitor_sessions')
      .select(SESSION_NETWORK_COLUMNS)
      .eq('workspace_id', workspaceId)
      .in('id', chunk),
  'visitors.networkProfile sessions');
  if (!rows.length) return out;

  // Only sessions WITHOUT persisted geo need a cache lookup.
  const needCache = rows.filter((s) => !geoFromPersistedSession(s) && s.ip_hash);
  const cacheByHash = new Map<string, IpCacheRow>();
  if (needCache.length) {
    const hashes = Array.from(new Set(needCache.map((s) => s.ip_hash as string)));
    const ipCache = await selectInChunks<IpCacheRow>(hashes, (chunk) =>
      sb
        .from('geo_ip_cache')
        .select('ip_hash, source, country_code, country_name, region, city, latitude, longitude, timezone, accuracy_level, is_fallback, resolved_at, expires_at')
        .in('ip_hash', chunk),
    'visitors.networkProfile geo_ip_cache');
    for (const r of ipCache) {
      if (r.ip_hash && notExpired(r.expires_at)) cacheByHash.set(r.ip_hash, r);
    }
    const missing = hashes.filter((h) => !cacheByHash.has(h));
    if (missing.length) {
      const legacyCache = await selectInChunks<IpCacheRow>(missing, (chunk) =>
        sb
          .from('visitor_geo_cache')
          .select('ip_hash, source, country, country_code, region, city, latitude, longitude, resolved_at, expires_at')
          .in('ip_hash', chunk),
      'visitors.networkProfile visitor_geo_cache');
      for (const r of legacyCache) {
        if (r.ip_hash && notExpired(r.expires_at)) cacheByHash.set(r.ip_hash, r);
      }
    }
  }

  for (const s of rows) {
    out.set(s.id as string, buildNetworkProfile(s, policy, s.ip_hash ? cacheByHash.get(s.ip_hash) ?? null : null));
  }
  return out;
}

export async function resolveNetworkProfile(
  config: ServerConfig,
  workspaceId: string,
  sessionId: string,
  policy: IpVisibilityPolicy,
): Promise<VisitorNetworkProfile | null> {
  const map = await resolveNetworkProfiles(config, workspaceId, [sessionId], policy);
  return map.get(sessionId) ?? null;
}

/**
 * The rows of a newest-first read, by the contact (or visitor) they belong to,
 * reaching EVERY key asked for. The data layer stops a read at
 * DATABASE_MAX_ROWS (1000) without a word, and a few busy keys can fill that:
 * each round asks again for the keys no row has come for, and one that brings
 * no new key is the last. A key's first row is its newest; the older ones may
 * be cut off.
 */
async function newestRowsPerKey<T>(
  keys: string[],
  keyOf: (row: T) => string | null | undefined,
  read: Parameters<typeof selectInChunks>[1],
  label: string,
): Promise<Map<string, T[]>> {
  const out = new Map<string, T[]>();
  let pending = Array.from(new Set(keys.filter(Boolean)));
  while (pending.length) {
    for (const row of await selectInChunks<T>(pending, read, label)) {
      const key = keyOf(row);
      if (!key) continue;
      const rows = out.get(key);
      if (rows) rows.push(row);
      else out.set(key, [row]);
    }
    const left = pending.filter((key) => !out.has(key));
    if (left.length === pending.length) break;
    pending = left;
  }
  return out;
}

/** The newest session of each contact (or visitor); with `withIp`, the newest that carries an ip_hash. */
async function newestSessionPer(
  config: ServerConfig,
  workspaceId: string,
  column: 'contact_id' | 'visitor_id',
  keys: string[],
  opts: { withIp?: boolean } = {},
): Promise<Map<string, string>> {
  const sb = getServiceClient(config);
  const rows = await newestRowsPerKey<{ id: string; contact_id?: string | null; visitor_id?: string | null }>(
    keys,
    (row) => row[column],
    (chunk) => {
      const sessions = sb
        .from('visitor_sessions')
        .select('id, contact_id, visitor_id, last_seen_at')
        .eq('workspace_id', workspaceId)
        .in(column, chunk);
      return (opts.withIp ? sessions.not('ip_hash', 'is', null) : sessions)
        .order('last_seen_at', { ascending: false });
    },
    `visitors.networkProfile newest session per ${column}`,
  );
  return new Map(Array.from(rows, ([key, [newest]]) => [key, newest.id]));
}

/**
 * Batch conversation → canonical network profile.
 *
 * Inbox used to do this client-side (a direct `visitor_sessions` read that
 * returned only `country` / `geo_country_code` and no IP at all, which also
 * meant the privacy/entitlement decision was implicitly made in the browser).
 * The mapping now lives here, server-side, and every conversation is resolved
 * through `resolveNetworkProfiles`, so Inbox cannot disagree with Visitors or
 * the Call Center.
 *
 * Session selection is canonical: `conversations.visitor_session_id` — the
 * exact session that produced the thread, never the contact's newest one.
 * The contact-level lookup survives ONLY as a compatibility fallback for
 * legacy rows written before the column existed (those carry no session id at
 * all), and it is batched.
 *
 * Cost: a few batched reads, never one per conversation on the page.
 */
/**
 * Canonical conversation → visitor_session mapping.
 *
 * ONE implementation, shared by the Inbox batch profile resolver and by the
 * call-creation routes that must stamp `call_sessions.visitor_session_id`.
 * Precedence is the same everywhere: the conversation's own
 * `visitor_session_id` first; the contact's newest session ONLY as a legacy
 * compatibility fallback for rows written before that column existed.
 *
 * Cost: a few batched reads, never one per conversation.
 */
export async function resolveConversationSessionIds(
  config: ServerConfig,
  workspaceId: string,
  conversationIds: string[],
): Promise<Map<string, string>> {
  const sessionByConversation = new Map<string, string>();
  const ids = Array.from(new Set(conversationIds.filter(Boolean)));
  if (!ids.length) return sessionByConversation;
  const sb = getServiceClient(config);

  const { data: convos } = await sb
    .from('conversations')
    .select('id, visitor_session_id, contact_id')
    .eq('workspace_id', workspaceId)
    .in('id', ids);
  const rows = (convos ?? []) as Array<{
    id: string; visitor_session_id: string | null; contact_id: string | null;
  }>;
  if (!rows.length) return sessionByConversation;

  for (const c of rows) {
    if (c.visitor_session_id) sessionByConversation.set(c.id, c.visitor_session_id);
  }

  // Legacy compatibility only: conversations with no session link.
  const orphanContactIds = Array.from(
    new Set(
      rows
        .filter((c) => !c.visitor_session_id && c.contact_id)
        .map((c) => c.contact_id as string),
    ),
  );
  if (orphanContactIds.length) {
    const latestByContact = await newestSessionPer(config, workspaceId, 'contact_id', orphanContactIds);
    for (const c of rows) {
      if (c.visitor_session_id || !c.contact_id) continue;
      const sid = latestByContact.get(c.contact_id);
      if (sid) sessionByConversation.set(c.id, sid);
    }
  }
  return sessionByConversation;
}

/** Single-conversation form of {@link resolveConversationSessionIds}. */
export async function resolveConversationSessionId(
  config: ServerConfig,
  workspaceId: string,
  conversationId: string,
): Promise<string | null> {
  const map = await resolveConversationSessionIds(config, workspaceId, [conversationId]);
  return map.get(conversationId) ?? null;
}

export async function resolveConversationNetworkProfiles(
  config: ServerConfig,
  workspaceId: string,
  conversationIds: string[],
  policy: IpVisibilityPolicy,
): Promise<Map<string, VisitorNetworkProfile>> {
  const out = new Map<string, VisitorNetworkProfile>();
  const ids = Array.from(new Set(conversationIds.filter(Boolean)));
  if (!ids.length) return out;
  const sessionByConversation = await resolveConversationSessionIds(config, workspaceId, ids);
  if (!sessionByConversation.size) return out;

  const profiles = await resolveNetworkProfiles(
    config,
    workspaceId,
    Array.from(new Set(sessionByConversation.values())),
    policy,
  );
  for (const [conversationId, sessionId] of sessionByConversation) {
    const p = profiles.get(sessionId);
    if (p) out.set(conversationId, p);
  }
  return out;
}

/**
 * Canonical session pick for a CONTACT (contact detail page).
 *
 * Prefers the newest session that actually carries a network identity
 * (`ip_hash`), then falls back to the newest session at all, so the contact
 * page and the Inbox thread for the same visit resolve through the same
 * profile builder and policy.
 */
export async function resolveContactNetworkProfile(
  config: ServerConfig,
  workspaceId: string,
  contactId: string,
  policy: IpVisibilityPolicy,
): Promise<VisitorNetworkProfile | null> {
  const sb = getServiceClient(config);
  const pick = async (withIp: boolean) => {
    let q = sb
      .from('visitor_sessions')
      .select('id')
      .eq('workspace_id', workspaceId)
      .eq('contact_id', contactId);
    if (withIp) q = q.not('ip_hash', 'is', null);
    const { data } = await q.order('last_seen_at', { ascending: false }).limit(1).maybeSingle();
    return (data as { id?: string } | null)?.id ?? null;
  };
  const sessionId = (await pick(true)) ?? (await pick(false))
    ?? (await resolveUnlinkedContactSessionIds(config, workspaceId, [contactId])).get(contactId)
    ?? null;
  if (!sessionId) return null;
  return resolveNetworkProfile(config, workspaceId, sessionId, policy);
}

/** Newest conversations of a contact whose visit is tried: a visit may be gone, its conversation stays. */
const CONVERSATIONS_TRIED = 5;

/**
 * The session behind a contact that no visitor_session points back to.
 *
 * `visitor_sessions.contact_id` is only stamped on the sessions that exist
 * when the contact is created or matched, so many widget contacts end up
 * with no linked session at all even though their visit is on record. For
 * those, in order:
 *   1. the session of their newest conversation (`conversations.visitor_session_id`,
 *      the same link the Inbox resolves through);
 *   2. the newest session of the widget visitor recorded on the contact
 *      (`contacts.metadata.visitor_id`) — a returning visitor's later
 *      sessions are never stamped with the contact;
 *   3. the session recorded on the contact (`contacts.metadata.session_id`).
 * Every id returned is a session of this workspace.
 */
export async function resolveUnlinkedContactSessionIds(
  config: ServerConfig,
  workspaceId: string,
  contactIds: string[],
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const ids = Array.from(new Set(contactIds.filter(Boolean)));
  if (!ids.length) return out;
  const sb = getServiceClient(config);

  const candidates = new Map<string, string[]>();
  const add = (contactId: string, sessionId: unknown) => {
    if (typeof sessionId !== 'string' || !sessionId) return;
    const list = candidates.get(contactId) ?? [];
    if (!list.includes(sessionId)) list.push(sessionId);
    candidates.set(contactId, list);
  };

  const convos = await newestRowsPerKey<{ contact_id: string; visitor_session_id: string | null }>(
    ids,
    (c) => c.contact_id,
    (chunk) =>
      sb
        .from('conversations')
        .select('contact_id, visitor_session_id, updated_at')
        .eq('workspace_id', workspaceId)
        .in('contact_id', chunk)
        .not('visitor_session_id', 'is', null)
        .order('updated_at', { ascending: false }),
    'visitors.networkProfile conversations per contact',
  );
  for (const [contactId, list] of convos) {
    for (const c of list.slice(0, CONVERSATIONS_TRIED)) add(contactId, c.visitor_session_id);
  }

  const { data: contactsRaw } = await sb
    .from('contacts')
    .select('id, metadata')
    .eq('workspace_id', workspaceId)
    .in('id', ids);
  const contacts = (contactsRaw ?? []) as Array<{ id: string; metadata: Record<string, unknown> | null }>;

  const visitorOf = new Map<string, string>();
  for (const c of contacts) {
    const v = c.metadata?.visitor_id;
    if (typeof v === 'string' && v) visitorOf.set(c.id, v);
  }
  if (visitorOf.size) {
    const newestByVisitor = await newestSessionPer(config, workspaceId, 'visitor_id', Array.from(visitorOf.values()));
    for (const [contactId, visitorId] of visitorOf) add(contactId, newestByVisitor.get(visitorId));
  }
  for (const c of contacts) add(c.id, c.metadata?.session_id);

  const all = Array.from(new Set(Array.from(candidates.values()).flat()));
  if (!all.length) return out;
  const sessions = await selectInChunks<{ id: string }>(all, (chunk) =>
    sb
      .from('visitor_sessions')
      .select('id')
      .eq('workspace_id', workspaceId)
      .in('id', chunk),
  'visitors.networkProfile sessions on record');
  const known = new Set(sessions.map((s) => s.id));
  for (const [contactId, list] of candidates) {
    const first = list.find((id) => known.has(id));
    if (first) out.set(contactId, first);
  }
  return out;
}

/**
 * Batch sibling of {@link resolveContactNetworkProfile} for LIST surfaces
 * (Contacts). Mirrors its "prefer the newest session with an ip_hash, else
 * the newest session at all" preference per contact, but with batched
 * `visitor_sessions` reads across the requested contacts (newestSessionPer)
 * instead of up to two queries PER contact. The actual geo/IP resolution is
 * delegated entirely to resolveNetworkProfiles, so a Contacts row can never
 * disagree with Inbox/Visitors/Call Center about the same visit.
 */
export async function resolveContactsNetworkProfiles(
  config: ServerConfig,
  workspaceId: string,
  contactIds: string[],
  policy: IpVisibilityPolicy,
): Promise<Map<string, VisitorNetworkProfile>> {
  const out = new Map<string, VisitorNetworkProfile>();
  const ids = Array.from(new Set(contactIds.filter(Boolean)));
  if (!ids.length) return out;

  const bestSessionByContact = await newestSessionPer(config, workspaceId, 'contact_id', ids, { withIp: true });
  const withoutIp = ids.filter((cid) => !bestSessionByContact.has(cid));
  for (const [cid, sid] of await newestSessionPer(config, workspaceId, 'contact_id', withoutIp)) bestSessionByContact.set(cid, sid);
  // Contacts no session points back to: their conversation's session, or the one on record.
  const unlinked = ids.filter((cid) => !bestSessionByContact.has(cid));
  if (unlinked.length) {
    const fallback = await resolveUnlinkedContactSessionIds(config, workspaceId, unlinked);
    for (const [cid, sid] of fallback) bestSessionByContact.set(cid, sid);
  }
  const sessionIds = Array.from(new Set(bestSessionByContact.values()));
  if (!sessionIds.length) return out;

  const profiles = await resolveNetworkProfiles(config, workspaceId, sessionIds, policy);
  for (const [contactId, sessionId] of bestSessionByContact) {
    const p = profiles.get(sessionId);
    if (p) out.set(contactId, p);
  }
  return out;
}

/**
 * Collapse the canonical geo onto the legacy `GeoResult.source` union that the
 * Visitors page / map legend already speak. Kept in ONE place so the mapping
 * can never drift between surfaces.
 */
export function legacyGeoSource(
  geo: VisitorNetworkGeo,
): 'cache' | 'provider' | 'centroid' | 'session' | 'none' {
  if (geo.source === 'persisted') {
    const cat = categorizeGeoSource(geo.provider, geo.is_fallback);
    return cat === 'persisted' ? 'provider' : cat;
  }
  return geo.source;
}

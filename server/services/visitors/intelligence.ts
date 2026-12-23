/**
 * Visitor Intelligence service.
 *
 * Builds the normalized, UI-friendly shape consumed by the Visitors page.
 * Merges visitor_presence + visitor_sessions + provider-resolved geo +
 * linked contact / conversation, and applies role-based IP exposure.
 *
 * Privacy contract:
 *   - We never store raw IPs (only ip_hash).
 *   - `ip_display` is a coarse mask we can show to anyone with workspace
 *     access (e.g. "185.23.xxx.xxx"). Because we don't have the raw IP at
 *     read-time, the mask is reconstructed from a stable derivation when
 *     the cache hit doesn't include it — see buildIpDisplay().
 *   - `ip_raw` is reserved for owner/admin and is NEVER populated server-
 *     side today (we don't persist raw IPs). The field exists in the
 *     contract so a future "raw IP capture" toggle can populate it without
 *     a breaking API change. `can_view_raw_ip` reflects the *role* gate.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  VISITOR_LIVENESS_ONLINE_MS,
  VISITOR_LIVENESS_OFFLINE_MS,
} from '../widget/visitorLiveness.js';

import {
  resolveVisitorPresenceForSessions,
  resolveVisitorPresenceMode,
  applyVisitorPresence,
  type VisitorPresenceResolution,
} from './presenceSource.js';
import { listVisitorCandidates } from './candidateIndex.js';
import { hydrateContactAvatars } from '../storage/urlResolver.js';
import { isContactLocked, resolveContactChatLocks } from '../contactChatLocks.js';
import { redactContact, withoutStoredIp } from '../billing/locks/redact.js';

/** The `visitor_sessions` columns this module reads off a joined row. */
type VisitorSessionRow = {
  id: string;
  visitor_id: string;
  workspace_id: string;
  contact_id: string | null;
  current_page: string | null;
  referrer: string | null;
  browser: string | null;
  device: string | null;
  os: string | null;
  country: string | null;
  city: string | null;
  started_at: string | null;
  last_seen_at: string | null;
};

/**
 * Durable candidate horizon used in realtime mode: sessions that produced a
 * durable write (creation, navigation, message) within this window are the
 * pool whose live status realtime is asked about.
 *
 * SEMANTICS: this is a DEGRADED-MODE horizon only. Silent-but-connected
 * visitors are normally discovered through the ephemeral candidate index
 * (`./candidateIndex.ts`), which costs PostgreSQL nothing. This wide window is
 * used solely when no index could answer (no Redis configured in Mode 2/3, or
 * the index is momentarily unreadable), so degraded discovery never silently
 * loses visitors. Neither the liveness heartbeat nor a PostgreSQL "candidacy
 * touch" is coming back.
 */
const CANDIDATE_WINDOW_MS = 6 * 60 * 60_000;



import { type GeoResult } from '../geo/index.js';
import { selectInChunks } from '../../lib/chunkedIn.js';

// The contact columns the visitors panel shows, plus what a billing lock is
// judged on (created_at, is_spam, phone; stripped again before it answers).
const VISITOR_CONTACT_COLUMNS = 'id, name, email, avatar_url, avatar_storage_key, visitor_code, metadata, created_at, is_spam, phone';
const LOCK_ONLY_COLUMNS = ['created_at', 'is_spam', 'phone'] as const;

interface VisitorContactRow {
  id: string;
  name: string | null;
  email: string | null;
  avatar_url: string | null;
  avatar_storage_key: string | null;
  visitor_code: string | null;
  metadata: Record<string, unknown>;
  created_at?: string | null;
  is_spam?: boolean | null;
  phone?: string | null;
  [key: string]: unknown;
}

/**
 * The contacts as the visitors panel may see them: one the plan locks
 * (simple billing phase 4) is redacted as in the contacts list, its stored
 * fields never reaching the browser; the rest, and every contact while the
 * switch is off, exactly as before. Never throws (the lock state fails open).
 */
async function contactsForPanel(config: ServerConfig, workspaceId: string, rows: VisitorContactRow[]): Promise<VisitorContactRow[]> {
  if (!rows.length) return rows;
  const state = await resolveContactChatLocks(config, workspaceId);
  const lockedAny = state.enabled && (state.contact?.locked ?? 0) > 0;
  return rows.map((row) => {
    const shown: Record<string, unknown> = lockedAny && isContactLocked(state, row) ? redactContact(row) : { ...withoutStoredIp(row) };
    for (const key of LOCK_ONLY_COLUMNS) delete shown[key];
    return shown as VisitorContactRow;
  });
}
import {
  resolveNetworkProfiles,
  resolveIpVisibilityPolicy,
  legacyGeoSource,
  type VisitorNetworkProfile,
  type IpVisibilityPolicy,
} from './networkProfile.js';

/**
 * Geo + IP for this page now come from the canonical network-profile service
 * (see ./networkProfile.ts). This module no longer resolves geo itself: the
 * read path uses persisted `geo_*` first and never triggers a provider lookup,
 * which removes the per-row N+1 that used to fire on every Visitors poll.
 */

function toGeoResult(p: VisitorNetworkProfile): GeoResult {
  return {
    country: p.geo.country,
    country_code: p.geo.country_code,
    region: p.geo.region,
    city: p.geo.city,
    latitude: p.geo.latitude,
    longitude: p.geo.longitude,
    timezone: p.geo.timezone,
    source: legacyGeoSource(p.geo),
    provider: p.geo.provider,
  };
}

const EMPTY_GEO_RESULT: GeoResult = {
  country: null, country_code: null, region: null, city: null,
  latitude: null, longitude: null, timezone: null, source: 'none', provider: null,
};

function emptyProfileFallback(policy: IpVisibilityPolicy) {
  return {
    geo: EMPTY_GEO_RESULT,
    ip_display: '',
    ip_raw: null,
    can_view_raw_ip: policy.canViewRaw,
    ip_locked: !policy.entitled,
  };
}

export interface VisitorIntelligenceItem {
  // Identity
  id: string;
  visitor_id: string;
  workspace_id: string;

  // Presence
  status: 'online' | 'idle' | 'offline' | 'unknown';
  current_page: string | null;
  last_activity_at: string;
  started_at: string;

  // Device / browser
  browser: string | null;
  device: string | null;
  os: string | null;
  referrer: string | null;

  // Location (provider-resolved or centroid)
  geo: GeoResult;

  // IP exposure (privacy-aware)
  ip_display: string;            // always present (masked or hash-derived placeholder)
  ip_raw: string | null;         // populated only when can_view_raw_ip AND we have it
  can_view_raw_ip: boolean;      // role-based capability flag
  ip_locked: boolean;            // true when the plan does not include IP visibility

  // Linkage
  contact: { id: string; name: string | null; email: string | null; avatar_url: string | null; visitor_code?: string | null; metadata?: Record<string, unknown> | null } | null;
  conversation: { id: string; status: string | null; subject: string | null } | null;
}

export interface IntelOptions {
  limit?: number;
  includeOffline?: boolean;
  staleMinutes?: number;
  /** Workspace role of the requester — drives IP exposure. */
  viewerRole?: 'owner' | 'admin' | 'agent' | 'billing' | string | null;
}

export function mergeStatus(
  presenceStatus: string | null,
  presenceUpdatedAt: string | null,
  sessionLastSeen: string,
): VisitorIntelligenceItem['status'] {
  const last = presenceUpdatedAt ? new Date(presenceUpdatedAt).getTime() : new Date(sessionLastSeen).getTime();
  const ageMs = Date.now() - last;
  // Thresholds are derived from the coalesced liveness write interval
  // (see server/services/widget/visitorLiveness.ts) so a suppressed
  // heartbeat write can never surface as a false idle/offline.
  //
  // Order matters: offline is evaluated FIRST. Checking the idle rule first
  // pinned any row whose stored status is still 'online' at 'idle' forever,
  // because a stale visitor is (trivially) also past the idle threshold.
  if (ageMs > VISITOR_LIVENESS_OFFLINE_MS) return 'offline';
  if (presenceStatus === 'online' && ageMs > VISITOR_LIVENESS_ONLINE_MS) return 'idle';

  return (presenceStatus as VisitorIntelligenceItem['status']) ?? 'unknown';
}

/**
 * The status of a session on every operator surface (the Visitors list, the
 * visitor's card, the Inbox): realtime first, then the stored status, aged.
 *
 * A stored "online" that ages is "idle" only while realtime cannot tell. Where
 * it can, a visitor who is not connected has left, however old the row is.
 */
export function visitorStatus(
  live: VisitorPresenceResolution,
  sessionId: string,
  stored: { status?: string | null; updated_at?: string | null },
  sessionLastSeen: string | null,
): VisitorIntelligenceItem['status'] {
  const updatedAt = stored.updated_at ?? null;
  const realtimeTells = live.mode === 'realtime' && live.authoritative;
  const status = realtimeTells && stored.status === 'online'
    ? 'online'
    : mergeStatus(stored.status ?? null, updatedAt, sessionLastSeen ?? '');
  return applyVisitorPresence(live, sessionId, status, updatedAt ?? sessionLastSeen);
}


export async function listVisitorIntelligence(
  config: ServerConfig,
  workspaceId: string,
  opts: IntelOptions = {},
): Promise<VisitorIntelligenceItem[]> {
  const sb = getServiceClient(config);
  const limit = Math.min(opts.limit ?? 200, 500);
  // Pull the configured stale window from platform settings so the
  // Visitors page can be tuned without redeploying. Falls back to 30 min.
  let staleMs = (opts.staleMinutes ?? 30) * 60_000;
  try {
    const { getMapGeoSettingsCached } = await import('../geo/settings.js');
    const s = await getMapGeoSettingsCached(config);
    if (s.presence?.stale_after_ms) {
      staleMs = Math.max(15_000, s.presence.stale_after_ms);
    }
  } catch { /* keep default */ }
  const policy = await resolveIpVisibilityPolicy(config, workspaceId, opts.viewerRole ?? null);

  // ── Candidate discovery ─────────────────────────────────────────────────
  //
  // Two disjoint sources, deliberately:
  //
  //   1. PostgreSQL, short `staleMs` window — sessions with RECENT DURABLE
  //      activity (creation, navigation, message). Business data, already
  //      written for business reasons.
  //   2. The EPHEMERAL candidate index (Redis in Mode 2/3, Centrifugo active
  //      channels in Mode 1) — sessions holding a live presence lease but
  //      silent for hours. Nothing periodic is written to PostgreSQL to keep
  //      them discoverable.
  //
  // Realtime then decides the STATUS of that union with one batched
  // presence_stats read. Centrifugo is never asked "who is online?" in a
  // multi-node deployment.
  const presenceMode = await resolveVisitorPresenceMode(config, workspaceId);
  const index =
    presenceMode === 'realtime'
      ? await listVisitorCandidates(config, workspaceId, limit)
      : { backend: 'none' as const, session_ids: [] as string[], authoritative: false };

  // Only when no ephemeral index answered do we widen the durable window, so a
  // deployment without Redis (or with Redis briefly down) degrades to the old
  // behaviour instead of losing silent visitors.
  const needsDurableFallback = presenceMode === 'realtime' && !index.authoritative;
  //
  // FLOOR: durable liveness rows are only refreshed every
  // VISITOR_LIVENESS_REFRESH_MS (coalesced writes), so a discovery window
  // shorter than the offline threshold would drop a visitor whose tab is still
  // open simply because their last write is older than the window. The status
  // itself is still decided by mergeStatus/realtime, never by this window.
  const durableFloorMs = VISITOR_LIVENESS_OFFLINE_MS + 60_000;
  const candidateWindowMs = needsDurableFallback
    ? Math.max(staleMs, CANDIDATE_WINDOW_MS)
    : Math.max(staleMs, durableFloorMs);
  const since = new Date(Date.now() - candidateWindowMs).toISOString();


  const PRESENCE_SELECT = `
      id, status, current_page, updated_at, visitor_session_id, workspace_id,
      visitor_sessions!inner (
        id, visitor_id, workspace_id, contact_id, current_page, referrer, browser, device, os,
        country, city, ip_hash, ip_raw, started_at, last_seen_at
      )
    `;

  const { data: rows, error } = await sb
    .from('visitor_presence')
    .select(PRESENCE_SELECT)
    .eq('workspace_id', workspaceId)
    .gte('updated_at', since)
    .order('updated_at', { ascending: false })
    .limit(limit);

  if (error) {
    console.error('[visitors.intelligence] presence query failed:', error.message);
    return [];
  }

  const durableRows = [...(rows ?? [])];

  // Pull the durable rows for indexed sessions the recency window missed. This
  // read is bounded by the index page (≤ limit ids), never by the workspace.
  const durableById = new Map<string, (typeof durableRows)[number]>();
  for (const r of durableRows) durableById.set(String(r.visitor_session_id), r);
  const missing = index.session_ids.filter((id) => id && !durableById.has(id)).slice(0, limit);
  if (missing.length) {
    const extra = await selectInChunks<(typeof durableRows)[number]>(missing, (chunk) =>
      sb
        .from('visitor_presence')
        .select(PRESENCE_SELECT)
        .eq('workspace_id', workspaceId)
        .in('visitor_session_id', chunk),
    'visitors.intelligence presence');
    for (const row of extra) durableById.set(String(row.visitor_session_id), row);
  }

  // TRUE UNION, then one final limit.
  //
  // The two sets are merged BEFORE truncation and live candidates win the
  // available slots: a visitor holding a presence lease for 8 hours is exactly
  // the row this page exists to show, and must not be pushed out by `limit`
  // rows of merely-recent durable activity. Recent durable rows then fill
  // whatever capacity is left, ordered by recency (the query already sorted
  // them).
  const allRows = [];
  const taken = new Set<string>();
  for (const id of index.session_ids) {
    if (allRows.length >= limit) break;
    const row = durableById.get(id);
    if (!row || taken.has(id)) continue;
    taken.add(id);
    allRows.push(row);
  }
  for (const row of durableRows) {
    if (allRows.length >= limit) break;
    const id = String(row.visitor_session_id);
    if (taken.has(id)) continue;
    taken.add(id);
    allRows.push(row);
  }

  const sessionIds = allRows.map(r => r.visitor_sessions.id).filter(Boolean);

  // Bounded realtime overlay: one batched presence_stats read over exactly
  // these candidates.
  const presence = await resolveVisitorPresenceForSessions(config, workspaceId, sessionIds);

  const convsBySession = new Map<string, { id: string; status: string | null; subject: string | null; contact_id: string | null }>();
  const contactsById = new Map<string, VisitorIntelligenceItem['contact']>() as Map<string, NonNullable<VisitorIntelligenceItem['contact']>>;

  // Collect contact ids that are pinned directly on each visitor_session
  // (this is the canonical link populated by prechat / continuity-token /
  // identity-merge flows — *every* visitor that has typed their name or
  // matched an existing contact has it set here, even before a conversation
  // is created). Looking these up first guarantees the Visitors list shows
  // a real name for those sessions rather than "Unknown visitor".
  const sessionContactIds = allRows
    .map(r => r.visitor_sessions.contact_id)
    .filter(Boolean) as string[];

  if (sessionIds.length) {
    const convs = await selectInChunks<{ id: string; status: string | null; subject: string | null; contact_id: string | null; visitor_session_id: string | null; updated_at: string | null }>(
      sessionIds,
      (chunk) =>
        sb
          .from('conversations')
          .select('id, status, subject, contact_id, visitor_session_id, updated_at')
          .eq('workspace_id', workspaceId)
          .in('visitor_session_id', chunk),
      'visitors.intelligence conversations',
    );
    // Newest first across chunks: the first row per session wins below.
    convs.sort((a, b) => String(b.updated_at ?? '').localeCompare(String(a.updated_at ?? '')));
    for (const c of convs) {
      if (c.visitor_session_id && !convsBySession.has(c.visitor_session_id)) {
        convsBySession.set(c.visitor_session_id, {
          id: c.id, status: c.status, subject: c.subject, contact_id: c.contact_id,
        });
      }
    }
    // Union of contact ids from sessions + their conversations.
    const contactIds = Array.from(new Set([
      ...sessionContactIds,
      ...[...convsBySession.values()].map(c => c.contact_id).filter(Boolean) as string[],
    ]));
    if (contactIds.length) {
      const cts = await selectInChunks<NonNullable<VisitorIntelligenceItem['contact']> & { avatar_storage_key?: string | null }>(
        contactIds,
        (chunk) =>
          sb
            .from('contacts')
            .select(VISITOR_CONTACT_COLUMNS)
            .in('id', chunk),
        'visitors.intelligence contacts',
      );
      // One provider resolution for the page; a contact whose avatar is ours
      // gets a link derived from its key, everyone else keeps the external
      // URL a CRM import supplied.
      const shown = await contactsForPanel(config, workspaceId, (cts ?? []) as unknown as VisitorContactRow[]);
      await hydrateContactAvatars(config, workspaceId, shown);
      for (const c of shown) contactsById.set(c.id, c);
    }
  }

  // ONE batched network-profile resolution for the whole page (no per-row
  // provider lookup, no per-row cache query).
  const profiles = await resolveNetworkProfiles(config, workspaceId, sessionIds, policy);

  const items: VisitorIntelligenceItem[] = [];

  for (const r of allRows) {
    const session = r.visitor_sessions as VisitorSessionRow;
    const profile = profiles.get(session.id) ?? null;
    const net = profile
      ? {
          geo: toGeoResult(profile),
          ip_display: profile.ip.display,
          ip_raw: profile.ip.raw,
          can_view_raw_ip: profile.ip.can_view_raw,
          ip_locked: profile.ip.locked,
        }
      : emptyProfileFallback(policy);
    const conv = convsBySession.get(session.id) ?? null;
    // Prefer the session-pinned contact (set the moment the visitor identified
    // via prechat or matched an existing contact). Fall back to the contact
    // attached to the most recent conversation. This guarantees identified
    // visitors show their real name in the list — without merging two
    // separate visitors that happen to share an IP, because the lookup
    // is keyed on the session row, not the IP.
    const contactId = session.contact_id ?? conv?.contact_id ?? null;
    const contact = contactId ? contactsById.get(contactId) ?? null : null;
    // Realtime membership wins; the DB-derived status is the fallback and the
    // handoff grace window prevents a false offline (see presenceSource.ts).
    const status = visitorStatus(presence, session.id, r, session.last_seen_at ?? null);
    if (!opts.includeOffline && status === 'offline') continue;

    items.push({
      id: session.id,
      visitor_id: session.visitor_id,
      workspace_id: session.workspace_id,
      status,
      current_page: r.current_page ?? session.current_page ?? null,
      last_activity_at: r.updated_at ?? session.last_seen_at,
      started_at: session.started_at,
      browser: session.browser, device: session.device, os: session.os,
      referrer: session.referrer,
      geo: net.geo,
      ip_display: net.ip_display,
      ip_raw: net.ip_raw,
      can_view_raw_ip: net.can_view_raw_ip,
      ip_locked: net.ip_locked,
      contact,
      conversation: conv ? { id: conv.id, status: conv.status, subject: conv.subject } : null,
    });
  }

  return items;
}

export async function getVisitorIntelligence(
  config: ServerConfig,
  workspaceId: string,
  sessionId: string,
  opts: { viewerRole?: string | null } = {},
): Promise<VisitorIntelligenceItem | null> {
  const sb = getServiceClient(config);
  const policy = await resolveIpVisibilityPolicy(config, workspaceId, opts.viewerRole ?? null);
  const netFor = async (sessionId: string) => {
    const p = await resolveNetworkProfiles(config, workspaceId, [sessionId], policy);
    const hit = p.get(sessionId);
    return hit
      ? {
          geo: toGeoResult(hit),
          ip_display: hit.ip.display,
          ip_raw: hit.ip.raw,
          can_view_raw_ip: hit.ip.can_view_raw,
          ip_locked: hit.ip.locked,
        }
      : emptyProfileFallback(policy);
  };

  // Realtime membership first, as in the list: a connected visitor who stays
  // on one page writes nothing to the stored row (presenceSource.ts).
  const live = await resolveVisitorPresenceForSessions(config, workspaceId, [sessionId]);

  const { data: presence } = await sb
    .from('visitor_presence')
    .select(`
      id, status, current_page, updated_at, visitor_session_id, workspace_id,
      visitor_sessions!inner (
        id, visitor_id, workspace_id, contact_id, current_page, referrer, browser, device, os,
        country, city, ip_hash, ip_raw, started_at, last_seen_at
      )
    `)
    .eq('workspace_id', workspaceId)
    .eq('visitor_session_id', sessionId)
    .maybeSingle();

  if (!presence) {
    const { data: session } = await sb
      .from('visitor_sessions')
      .select('*')
      .eq('workspace_id', workspaceId)
      .eq('id', sessionId)
      .maybeSingle();
    if (!session) return null;
    const net = await netFor(session.id);
    // Resolve the session-pinned contact even when the visitor is offline
    // (no presence row) so the detail panel still shows their name.
    let offlineContact: VisitorIntelligenceItem['contact'] = null;
    if (session.contact_id) {
      const { data: c } = await sb
        .from('contacts')
        .select(VISITOR_CONTACT_COLUMNS)
        .eq('id', session.contact_id)
        .maybeSingle();
      if (c) [offlineContact] = await hydrateContactAvatars(config, workspaceId, await contactsForPanel(config, workspaceId, [c as unknown as VisitorContactRow]));
    }
    return {
      id: session.id, visitor_id: session.visitor_id, workspace_id: session.workspace_id,
      status: applyVisitorPresence(live, session.id, 'offline', session.last_seen_at ?? null),
      current_page: session.current_page,
      last_activity_at: session.last_seen_at, started_at: session.started_at,
      browser: session.browser, device: session.device, os: session.os, referrer: session.referrer,
      geo: net.geo,
      ip_display: net.ip_display,
      ip_raw: net.ip_raw,
      can_view_raw_ip: net.can_view_raw_ip,
      ip_locked: net.ip_locked,
      contact: offlineContact, conversation: null,
    };
  }

  // PostgREST types an embedded one-to-one join as an array; at runtime it is
  // the single joined row.
  const session = presence.visitor_sessions as unknown as VisitorSessionRow;
  const net = await netFor(session.id);
  const { data: conv } = await sb
    .from('conversations')
    .select('id, status, subject, contact_id')
    .eq('workspace_id', workspaceId)
    .eq('visitor_session_id', sessionId)
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  let contact: VisitorIntelligenceItem['contact'] = null;
  // Same precedence rule as the list query: session.contact_id wins, then
  // fall back to the most recent conversation's contact_id.
  const resolvedContactId = (session.contact_id as string | null) ?? conv?.contact_id ?? null;
  if (resolvedContactId) {
    const { data: c } = await sb
      .from('contacts')
      .select(VISITOR_CONTACT_COLUMNS)
      .eq('id', resolvedContactId)
      .maybeSingle();
    if (c) [contact] = await hydrateContactAvatars(config, workspaceId, await contactsForPanel(config, workspaceId, [c as unknown as VisitorContactRow]));
  }

  return {
    id: session.id, visitor_id: session.visitor_id, workspace_id: session.workspace_id,
    status: visitorStatus(live, session.id, presence, session.last_seen_at ?? null),
    current_page: presence.current_page ?? session.current_page,
    last_activity_at: presence.updated_at ?? session.last_seen_at,
    started_at: session.started_at,
    browser: session.browser, device: session.device, os: session.os, referrer: session.referrer,
    geo: net.geo,
    ip_display: net.ip_display,
    ip_raw: net.ip_raw,
    can_view_raw_ip: net.can_view_raw_ip,
    ip_locked: net.ip_locked,
    contact,
    conversation: conv ? { id: conv.id, status: conv.status, subject: conv.subject } : null,
  };
}

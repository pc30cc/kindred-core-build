import { Router, Request, Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import { getServiceClient } from '../supabase.js';
import {
  resolveVisitorPresenceForSessions,
  resolveVisitorPresenceMode,
  recordVisitorLivenessWrite,
} from '../services/visitors/presenceSource.js';
import { verifyVisitorPresenceLease } from '../services/visitors/presenceLease.js';

import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import {
  resolveIpVisibilityPolicy,
  resolveNetworkProfile,
  resolveConversationNetworkProfiles,
  resolveNetworkProfiles,
  resolveContactNetworkProfile,
  resolveContactsNetworkProfiles,
} from '../services/visitors/networkProfile.js';
import type { ServerConfig } from '../config.js';
import { routeParam } from '../lib/routeParams.js';
import { wholeNumberIn } from '../lib/pageParams.js';
import { isWorkspaceOriginAllowed } from '../services/widget/public.js';
import { listVisitorIntelligence, getVisitorIntelligence, visitorStatus } from '../services/visitors/intelligence.js';
import { getVisitsToday } from '../services/webAnalytics/visitsToday.js';
import { resolveMapTilesConfig } from '../services/maptiles/index.js';
import { publishVisitorEvent } from '../services/realtime/publish.js';
import { getClientIp, hashIp, getClientCountry } from '../utils/clientIp.js';
import { resolveVisitorGeo, getActiveGeoProvider } from '../services/geo/index.js';
import { enrichVisitorSessionGeo } from '../services/geo/index.js';
import { enforceMaxVisitorsLimitIfNewThisMonth } from '../services/billing/visitorLimit.js';
import { takeNewVisitorSession, readWidgetToken, verifySessionToken } from '../services/widget/security.js';
import { readVisitorCookie } from '../services/widget/visitorIdentity.js';
import { canonicalWorkspaceId } from '../lib/workspaceId.js';
import { recordVisitorPageView } from '../services/webAnalytics/pageViews.js';
import { isListedCrawler } from '../services/botAnalytics/signatures.js';
import { upsertVisitorPresence } from '../services/widget/crossWidgetIdentity.js';
import { isConversationId } from '../services/conversationIds.js';
import { contactLockedBody, lockedContactsOf } from '../services/contactChatLocks.js';

export const visitorRouter = Router();

/**
 * Operator-side router. Mounted under a different prefix in `index.ts`
 * so the standard appCors applies (we don't want widget-origin CORS for
 * authenticated reads coming from the operator panel).
 */
export const visitorsAdminRouter = Router();

// ============================================
// Auth helper for operator-side reads. Delegates to the central first-party
// session-cookie helper (server/lib/workspaceAuth.ts) — identity no longer
// comes from a Supabase Auth Bearer token.
// ============================================
async function authorizeWorkspaceMember(
  req: Request,
  res: Response,
  _config: ServerConfig,
  workspaceId: string,
): Promise<{ userId: string; role: string | null } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  return { userId: auth.userId, role: auth.role };
}

// ============================================
// POST /api/visitors/track
// Visitor tracking ingestion endpoint
// ============================================
const trackSchema = z.object({
  workspace_id: z.string().uuid(),
  visitor_id: z.string().min(1).max(255),
  current_page: z.string().max(2048).optional(),
  referrer: z.string().max(2048).optional(),
  browser: z.string().max(100).optional(),
  device: z.string().max(100).optional(),
  os: z.string().max(100).optional(),
});

visitorRouter.post('/track', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = trackSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid tracking data', details: parsed.error.flatten().fieldErrors });
  }

  // The same rule as POST /api/widget/track: a named crawler is no visitor.
  if (isListedCrawler(req.get('user-agent'))) return res.json({ ok: true, tracked: false });

  const data = parsed.data;
  const supabase = getServiceClient(config);

  // Resolve the real client IP (Cloudflare → XFF → X-Real-IP → socket).
  // We hash it for at-rest storage; the raw IP only lives in this scope and
  // is passed to the geo provider (if configured) for warm-cache enrichment.
  const clientIp = getClientIp(req);
  const ipHash = hashIp(clientIp);

  try {
    // Validate workspace exists and has tracking enabled
    const { data: widget } = await supabase
      .from('widget_settings')
      .select('visitor_tracking_enabled, allowed_domains, allow_subdomains, store_raw_ip')
      .eq('workspace_id', data.workspace_id)
      .single();

    if (!widget || !widget.visitor_tracking_enabled) {
      return res.status(403).json({ error: 'Visitor tracking not enabled' });
    }

    // Privacy gate: only persist raw IP when the workspace explicitly opts in.
    const storeRawIp = (widget as { store_raw_ip?: boolean | null }).store_raw_ip === true;
    const ipRawForStorage = storeRawIp ? clientIp : null;

    const origin = typeof req.headers.origin === 'string'
      ? req.headers.origin
      : typeof req.headers.referer === 'string'
        ? req.headers.referer
        : null;
    if (!(await isWorkspaceOriginAllowed(config, data.workspace_id, origin))) {
      return res.status(403).json({ error: 'Origin not allowed' });
    }

    // Upsert visitor session (update last_seen if exists within last 30 min)
    const thirtyMinAgo = new Date(Date.now() - 30 * 60 * 1000).toISOString();

    const { data: existing } = await supabase
      .from('visitor_sessions')
      // ip_hash comes along so we can detect a mid-session network change
      // (VPN / mobile handover) and re-resolve geo instead of keeping the
      // country that belonged to the previous address.
      .select('id, ip_hash')
      .eq('workspace_id', data.workspace_id)
      .eq('visitor_id', data.visitor_id)
      .gte('last_seen_at', thirtyMinAgo)
      .order('last_seen_at', { ascending: false })
      .limit(1)
      .single();

    let sessionId: string;
    let previousIpHash: string | null = null;

    if (existing) {
      previousIpHash = (existing as { ip_hash?: string | null }).ip_hash ?? null;
      // Update existing session
      await supabase
        .from('visitor_sessions')
        .update({
          current_page: data.current_page,
          last_seen_at: new Date().toISOString(),
          // Keep network identity in sync on every track hit — the row may
          // have been created by another surface without an IP, and the
          // store_raw_ip toggle must take effect immediately (both ways).
          ...(ipHash ? { ip_hash: ipHash } : {}),
          ip_raw: ipRawForStorage,
        })
        .eq('id', existing.id);
      sessionId = existing.id;
    } else {
      // Create new session.
      //
      // `max_visitors` gate: this is the only branch in this route
      // that can produce a true new-this-month visitor. The helper
      // checks whether `(workspace_id, visitor_id)` already has any
      // `visitor_sessions` row in the current UTC month; if so this
      // is a same-month reconnect (30+ minutes since last seen) and
      // the cap is intentionally NOT consumed. Otherwise the shared
      // `requireLimit('max_visitors', usageFnForLimit('max_visitors'))`
      // middleware decides. Reconnect/revisit/update/page-view
      // branches stay ungated.
      // The same new-row budget per (IP, workspace) as POST
      // /api/widget/track: visitor_id is the client's here too.
      if (!takeNewVisitorSession(req, res, canonicalWorkspaceId(data.workspace_id) ?? data.workspace_id)) return;
      const ok = await enforceMaxVisitorsLimitIfNewThisMonth(
        req,
        res,
        supabase,
        data.workspace_id,
        data.visitor_id,
      );
      if (!ok) return;
      const { data: newSession, error } = await supabase
        .from('visitor_sessions')
        .insert({
          workspace_id: data.workspace_id,
          visitor_id: data.visitor_id,
          current_page: data.current_page,
          referrer: data.referrer,
          browser: data.browser,
          device: data.device,
          os: data.os,
          ip_hash: ipHash,
          ip_raw: ipRawForStorage,
        })
        .select('id')
        .single();

      if (error) {
        console.error('Visitor session insert error:', error);
        return res.status(500).json({ error: 'Failed to create session' });
      }
      sessionId = newSession!.id;
    }

    // Best-effort geo enrichment at ingest time. Calls the configured
    // geo_enrichment provider (if any) and warms geo_ip_cache so
    // operator-side reads return precise coords without re-calling the
    // provider on every poll. Failures are silent — the resolver falls
    // back to centroid on the read path.
    const cfCountry = getClientCountry(req);
    if (clientIp || ipHash || cfCountry) {
      // Writes geo_* onto the session AND warms the ip_hash-keyed caches.
      // Works with zero Cloudflare involvement: MaxMind local resolves from
      // the raw IP; cfCountry is only a country-level last resort.
      void enrichVisitorSessionGeo(config, {
        sessionId,
        workspaceId: data.workspace_id,
        ipHash: ipHash || null,
        rawIp: clientIp,
        country: cfCountry,
        previousIpHash,
      });
    }

    // Append a page-view row (best-effort; failures must not block tracking).
    if (data.current_page) {
      await recordVisitorPageView(config, supabase, {
        workspaceId: data.workspace_id,
        sessionId,
        url: data.current_page,
        context: 'visitors.track',
      });
    }

    // Upsert presence (the shared writer: one row per session).
    await upsertVisitorPresence(supabase, data.workspace_id, sessionId, data.current_page ?? null, {
      keepExistingPage: !data.current_page,
    });

    // Realtime push to operator visitors channel — best-effort.
    publishVisitorEvent(config, {
      kind: 'visitor.upsert',
      workspace_id: data.workspace_id,
      session_id: sessionId,
      patch: {
        status: 'online',
        current_page: data.current_page ?? null,
        last_activity_at: new Date().toISOString(),
        visitor_id: data.visitor_id,
      },
      occurred_at: new Date().toISOString(),
    }).catch(() => {});

    res.json({ session_id: sessionId, status: 'tracked' });
  } catch (err) {
    console.error('Visitor tracking error:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * The visitor session a /heartbeat or /disconnect names, when the request
 * proves it is its own (audit widgetapi-9, 2026-11-04): a valid widget
 * session token (X-Widget-Token) names the workspace, the request's Origin
 * is one of that workspace's, and the session belongs to the signed visitor
 * (the dvsid cookie or the X-Widget-Visitor credential) in that workspace.
 * Before, a session id alone marked any visitor offline or rewrote their
 * page and page-view history, pushed live to operators. No widget calls
 * these two routes (the loader's heartbeat is PUT /api/widget/action).
 * Otherwise answers and returns null.
 */
async function ownVisitorSession(
  req: Request,
  res: Response,
  config: ServerConfig,
  sessionId: string,
  bodyWorkspaceId: string | undefined,
): Promise<{ id: string; workspace_id: string; visitor_id: string | null; current_page: string | null } | null> {
  const token = readWidgetToken(req);
  const verified = token ? verifySessionToken(token) : null;
  const workspaceId = verified?.valid ? canonicalWorkspaceId(verified.workspaceId) : null;
  if (!workspaceId) {
    res.status(401).json({ error: 'Widget authentication required' });
    return null;
  }
  if (bodyWorkspaceId && canonicalWorkspaceId(bodyWorkspaceId) !== workspaceId) {
    res.status(403).json({ error: 'Workspace does not match session' });
    return null;
  }
  const origin = typeof req.headers.origin === 'string'
    ? req.headers.origin
    : typeof req.headers.referer === 'string'
      ? req.headers.referer
      : null;
  if (!(await isWorkspaceOriginAllowed(config, workspaceId, origin))) {
    res.status(403).json({ error: 'Origin not allowed' });
    return null;
  }
  let visitorId: string | null = null;
  try { visitorId = readVisitorCookie(req, workspaceId)?.v || null; } catch { visitorId = null; }
  if (!visitorId) {
    res.status(401).json({ error: 'Visitor identity required' });
    return null;
  }
  const { data: session } = await getServiceClient(config)
    .from('visitor_sessions')
    .select('id, workspace_id, visitor_id, current_page')
    .eq('id', sessionId)
    .eq('workspace_id', workspaceId)
    .eq('visitor_id', visitorId)
    .maybeSingle();
  if (!session) {
    res.status(404).json({ error: 'Session not found' });
    return null;
  }
  return session as { id: string; workspace_id: string; visitor_id: string | null; current_page: string | null };
}

// ============================================
// POST /api/visitors/heartbeat
// Presence heartbeat (the visitor's own session: ownVisitorSession)
// ============================================
const heartbeatSchema = z.object({
  workspace_id: z.string().uuid().optional(),
  session_id: z.string().uuid(),
  current_page: z.string().max(2048).optional(),
  status: z.enum(['online', 'idle']).optional().default('online'),
  /** Per-session proof that a realtime presence subscription is open. */
  presence_lease: z.string().max(512).optional(),
});

visitorRouter.post('/heartbeat', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = heartbeatSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid data' });
  }

  const { session_id, current_page, status, workspace_id, presence_lease } = parsed.data;
  const supabase = getServiceClient(config);


  try {
    // The visitor's own session, with the page it was on (a new page-view
    // is appended only on a change).
    const prevSession = await ownVisitorSession(req, res, config, session_id, workspace_id);
    if (!prevSession) return;

    // WRITE DISCIPLINE: liveness is suppressed only when THIS session proves
    // (with a signed presence lease) that its realtime subscription is open.
    // Workspace mode alone is not enough — a visitor whose WebSocket is
    // blocked must keep its database liveness, or operators lose it entirely.
    // Navigation (a page change) is durable business data and always persists.
    const wsIdForMode = prevSession.workspace_id;
    const presenceMode = wsIdForMode
      ? await resolveVisitorPresenceMode(config, wsIdForMode)
      : 'database';
    const hasLease =
      !!wsIdForMode && verifyVisitorPresenceLease(presence_lease, wsIdForMode, session_id);
    const pageChanged = !!current_page && current_page !== (prevSession?.current_page ?? null);
    const realtimeOwns = presenceMode === 'realtime' && hasLease;
    const writeLiveness = !realtimeOwns || pageChanged;


    if (writeLiveness) {
      await supabase
        .from('visitor_sessions')
        .update({
          current_page,
          last_seen_at: new Date().toISOString(),
        })
        .eq('id', session_id);

      await supabase
        .from('visitor_presence')
        .update({
          status,
          current_page,
          updated_at: new Date().toISOString(),
        })
        .eq('visitor_session_id', session_id);
    }
    recordVisitorLivenessWrite(
      writeLiveness ? 'wrote' : realtimeOwns ? 'skipped_lease' : 'coalesced',
      presenceMode,
    );


    // Append a page-view only if the URL changed (avoids spam from heartbeats).
    if (
      prevSession?.workspace_id &&
      current_page &&
      current_page !== prevSession.current_page
    ) {
      await recordVisitorPageView(config, supabase, {
        workspaceId: prevSession.workspace_id,
        sessionId: session_id,
        url: current_page,
        context: 'visitors.heartbeat',
      });
    }

    // Realtime push — best-effort.
    if (prevSession?.workspace_id) {
      publishVisitorEvent(config, {
        kind: 'visitor.upsert',
        workspace_id: prevSession.workspace_id,
        session_id,
        patch: {
          status,
          current_page: current_page ?? null,
          last_activity_at: new Date().toISOString(),
          visitor_id: prevSession.visitor_id ?? undefined,
        },
        occurred_at: new Date().toISOString(),
      }).catch(() => {});
    }

    res.json({ status: 'ok' });
  } catch (err) {
    console.error('Heartbeat error:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

// ============================================
// POST /api/visitors/disconnect
// Mark visitor as offline
// ============================================
const disconnectSchema = z.object({
  session_id: z.string().uuid(),
});

visitorRouter.post('/disconnect', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = disconnectSchema.safeParse(req.body);

  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid data' });
  }

  const supabase = getServiceClient(config);

  try {
    // The visitor's own session (its workspace for the `visitor.remove` event).
    const session = await ownVisitorSession(req, res, config, parsed.data.session_id, undefined);
    if (!session) return;

    await supabase
      .from('visitor_presence')
      .update({ status: 'offline', updated_at: new Date().toISOString() })
      .eq('visitor_session_id', parsed.data.session_id);

    if (session?.workspace_id) {
      publishVisitorEvent(config, {
        kind: 'visitor.remove',
        workspace_id: session.workspace_id,
        session_id: parsed.data.session_id,
        occurred_at: new Date().toISOString(),
      }).catch(() => {});
    }

    res.json({ status: 'ok' });
  } catch (err) {
    console.error('Disconnect error:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

// ============================================
// OPERATOR-SIDE READS (authenticated)
// ============================================

/**
 * GET /api/visitor-intel/live?workspace_id=...&include_offline=0
 *
 * Returns the normalized visitor intelligence list. Backend resolves
 * presence + session + geo + linked contact/conversation in one shot.
 */
visitorsAdminRouter.get('/live', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    const items = await listVisitorIntelligence(config, workspaceId, {
      includeOffline: req.query.include_offline === '1',
      staleMinutes: wholeNumberIn(req.query.stale_minutes, 30, 0, 43_200),
      limit: wholeNumberIn(req.query.limit, 200, 1, 500),
      viewerRole: auth.role,
    });
    res.json({ items });
  } catch (err) {
    console.error('[visitors.live] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/today?workspace_id=...
 *
 * How many visits began today (the dashboard's number). The live list above
 * holds only who was here in the last half hour. 200 { visits }.
 */
visitorsAdminRouter.get('/today', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    res.json({ visits: await getVisitsToday(config, workspaceId) });
  } catch (err) {
    console.error('[visitors.today] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/map?workspace_id=...
 *
 * Returns map markers (subset of live shape: id, status, geo, current_page).
 * Visitors without coordinates are excluded — the list endpoint still has them.
 */
visitorsAdminRouter.get('/map', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    const items = await listVisitorIntelligence(config, workspaceId, {
      includeOffline: false,
      viewerRole: auth.role,
    });
    const markers = items
      .filter(i => i.geo.latitude != null && i.geo.longitude != null)
      .map(i => ({
        id: i.id,
        status: i.status,
        lat: i.geo.latitude,
        lng: i.geo.longitude,
        country: i.geo.country,
        country_code: i.geo.country_code,
        city: i.geo.city,
        current_page: i.current_page,
        source: i.geo.source,
        last_activity_at: i.last_activity_at,
      }));
    const without_location = items.length - markers.length;
    // Geo source breakdown — fuels the header insight chip on the Visitors page.
    // 'cache' counts as 'precise' for UX purposes (cache rows came from a real provider).
    const source_counts = {
      precise: 0, approximate: 0, unavailable: 0, disabled: 0,
    };
    for (const i of items) {
      const s = i.geo.source;
      if (s === 'provider' || s === 'cache') source_counts.precise++;
      else if (s === 'centroid') source_counts.approximate++;
      else if (s === 'disabled') source_counts.disabled++;
      else source_counts.unavailable++;
    }
    res.json({ markers, total: items.length, without_location, source_counts });
  } catch (err) {
    console.error('[visitors.map] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/map-config?workspace_id=...
 *
 * Returns the resolved map_tiles provider config the client should use.
 * Falls back to free OSM tiles when nothing is configured.
 */
visitorsAdminRouter.get('/map-config', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    const cfg = await resolveMapTilesConfig(config, workspaceId);
    // Augment with platform display defaults (height + center/zoom) so the
    // Visitors page can size the map canvas and frame the initial view
    // without an extra round-trip.
    let display = { height_px: 600, fill_viewport: true };
    let default_center: { lat: number; lng: number; zoom: number; mode: 'auto' | 'fixed' } = {
      lat: 0, lng: 0, zoom: 2, mode: 'auto',
    };
    let presence = {
      heartbeat_interval_ms: 15_000,
      live_refresh_ms: 5_000,
      stale_after_ms: 60_000,
    };
    try {
      const { getMapGeoSettingsCached } = await import('../services/geo/settings.js');
      const s = await getMapGeoSettingsCached(config);
      display = {
        height_px: s.display?.height_px ?? 600,
        fill_viewport: s.display?.fill_viewport ?? true,
      };
      default_center = {
        lat: s.behavior?.default_center_lat ?? 0,
        lng: s.behavior?.default_center_lng ?? 0,
        zoom: s.behavior?.default_zoom ?? 2,
        mode: s.behavior?.default_center_mode ?? 'auto',
      };
      presence = {
        heartbeat_interval_ms: (s as { presence?: Partial<typeof presence> }).presence?.heartbeat_interval_ms ?? presence.heartbeat_interval_ms,
        live_refresh_ms: (s as { presence?: Partial<typeof presence> }).presence?.live_refresh_ms ?? presence.live_refresh_ms,
        stale_after_ms: (s as { presence?: Partial<typeof presence> }).presence?.stale_after_ms ?? presence.stale_after_ms,
      };
    } catch { /* best-effort */ }
    res.json({ ...cfg, display, default_center, presence });
  } catch (err) {
    console.error('[visitors.map-config] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/network?workspace_id=...&session_id=…|conversation_id=…|call_session_id=…|callback_id=…|contact_id=…
 *
 * THE single operator-facing read for a visitor's network identity (IP + geo +
 * source + accuracy). Inbox, Call Center, Callbacks, Contacts and the
 * Visitors drawer all call this one endpoint, so they can never show
 * different IPs or countries for the same visitor, and the raw-IP privacy/
 * plan policy is enforced once, server-side (an unauthorized viewer never
 * receives the raw value at all — but `.geo`, including city, is NOT gated
 * by that policy; see buildNetworkProfile in networkProfile.ts).
 *
 * `contact_id` resolves differently from the other handles: a contact has no
 * `visitor_session_id` column of its own (sessions point AT contacts, not the
 * other way around), so it goes through resolveContactNetworkProfile's own
 * "newest session with an ip_hash, else newest session" pick instead of the
 * generic single-column lookup below.
 *
 * Registered BEFORE the generic GET /:id below — Express matches routes in
 * registration order, and `/:id` matches a bare `/network` too (with
 * id === 'network'). `/:id`'s own guard clause used to be the only thing
 * standing between this handler and a wrongly-registered-after-it version
 * of it being permanently unreachable; keep this one ABOVE `/:id`, not
 * just guarded inside it.
 */
visitorsAdminRouter.get('/network', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  const sb = getServiceClient(config);
  try {
    const policy = await resolveIpVisibilityPolicy(config, workspaceId, auth.role);

    if (req.query.contact_id) {
      const contactId = String(req.query.contact_id);
      // Locked by the plan: as GET /api/contacts/:id answers.
      const { locked, state } = await lockedContactsOf(config, workspaceId, [contactId]);
      if (locked.size) return res.status(403).json(contactLockedBody(state));
      const profile = await resolveContactNetworkProfile(config, workspaceId, contactId, policy);
      return res.json({ profile });
    }

    // Resolve whichever handle the caller has into the canonical session id.
    let sessionId = (req.query.session_id as string) || '';
    const lookup = async (table: string, id: string) => {
      const { data } = await sb
        .from(table)
        .select('visitor_session_id')
        .eq('workspace_id', workspaceId)
        .eq('id', id)
        .maybeSingle();
      return (data as { visitor_session_id?: string | null } | null)?.visitor_session_id ?? '';
    };
    if (!sessionId && req.query.conversation_id) {
      sessionId = await lookup('conversations', String(req.query.conversation_id));
    }
    if (!sessionId && req.query.call_session_id) {
      sessionId = await lookup('call_sessions', String(req.query.call_session_id));
    }
    if (!sessionId && req.query.callback_id) {
      sessionId = await lookup('callback_requests', String(req.query.callback_id));
    }
    if (!sessionId) return res.json({ profile: null });

    const profile = await resolveNetworkProfile(config, workspaceId, sessionId, policy);
    return res.json({ profile });
  } catch (err) {
    console.error('[visitors.network] failed:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/presence-by-conversation?workspace_id=&conversation_id=
 *
 * Latest visitor_presence row for the visitor session linked to a
 * conversation. Replaces a direct browser `supabase.from('visitor_presence')`
 * read — that table's RLS requires `auth.uid()`, which the browser client no
 * longer carries under first-party (`gs_session`) auth.
 */
visitorsAdminRouter.get('/presence-by-conversation', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  const conversationId = (req.query.conversation_id as string) || '';
  if (!workspaceId || !conversationId) {
    return res.status(400).json({ error: 'workspace_id and conversation_id required' });
  }
  // A malformed id is a bad request, not a server fault: without this check
  // the uuid cast failed inside PostgREST and the route answered 500.
  if (!isConversationId(conversationId)) {
    return res.status(400).json({ error: 'Invalid conversation_id' });
  }

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  const sb = getServiceClient(config);
  try {
    const { data: conv, error: convErr } = await sb
      .from('conversations')
      .select('visitor_session_id')
      .eq('workspace_id', workspaceId)
      .eq('id', conversationId)
      .maybeSingle();
    if (convErr) throw convErr;
    const sessionId = (conv as { visitor_session_id?: string | null } | null)?.visitor_session_id ?? null;
    if (!sessionId) {
      return res.json({ status: 'unknown', current_page: null, updated_at: null });
    }
    const { data: presence, error: pErr } = await sb
      .from('visitor_presence')
      .select('status, current_page, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('visitor_session_id', sessionId)
      .maybeSingle();
    if (pErr) throw pErr;
    // Route the status through the CENTRAL resolver so this surface agrees
    // with the Visitors list: realtime membership first, stored row as
    // fallback, `unknown` (never a false offline) during the handoff window.
    const resolution = await resolveVisitorPresenceForSessions(config, workspaceId, [sessionId]);
    if (!presence) {
      return res.json({
        status: resolution.online.has(sessionId) ? 'online' : 'unknown',
        current_page: null,
        updated_at: null,
      });
    }
    const presenceRow = presence as { status?: string | null; updated_at?: string | null; current_page?: string | null };
    const updatedAt = presenceRow.updated_at ?? null;
    return res.json({
      status: visitorStatus(resolution, sessionId, presenceRow, null),
      current_page: presenceRow.current_page ?? null,
      updated_at: updatedAt,
    });
  } catch (err) {
    console.error('[visitors.presence-by-conversation] failed:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * POST /api/visitor-intel/network/batch
 * body: { workspace_id, conversation_ids?: string[], session_ids?: string[], contact_ids?: string[] }
 *
 * Batched sibling of GET /network for LIST surfaces (Inbox, Contacts). One
 * call per page of rows — never one per row — and the IP privacy/entitlement
 * policy is applied here, server-side, exactly once for the viewer.
 *
 * A POST route, so it was never actually shadowed by GET /:id (different
 * HTTP method) — registered up here next to GET /network purely so the two
 * stay adjacent as the single/batch pair they are.
 */
visitorsAdminRouter.post('/network/batch', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = z
    .object({
      workspace_id: z.string().uuid(),
      conversation_ids: boundedArray(z.string().uuid(), 500).optional(),
      session_ids: boundedArray(z.string().uuid(), 500).optional(),
      contact_ids: boundedArray(z.string().uuid(), 500).optional(),
    })
    .safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_body' });

  const workspaceId = parsed.data.workspace_id;
  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    const policy = await resolveIpVisibilityPolicy(config, workspaceId, auth.role);
    const byConversation: Record<string, unknown> = {};
    const bySession: Record<string, unknown> = {};
    const byContact: Record<string, unknown> = {};

    const convIds = parsed.data.conversation_ids ?? [];
    if (convIds.length) {
      const map = await resolveConversationNetworkProfiles(config, workspaceId, convIds, policy);
      for (const [id, profile] of map) byConversation[id] = profile;
    }
    const sessIds = parsed.data.session_ids ?? [];
    if (sessIds.length) {
      const map = await resolveNetworkProfiles(config, workspaceId, sessIds, policy);
      for (const [id, profile] of map) bySession[id] = profile;
    }
    // As the database writes an id, so a locked one is recognised in any case.
    const contactIds = (parsed.data.contact_ids ?? []).map((id) => id.toLowerCase());
    if (contactIds.length) {
      // Contacts the plan locks are left out, as their row is in the list.
      const { locked } = await lockedContactsOf(config, workspaceId, contactIds);
      const map = await resolveContactsNetworkProfiles(config, workspaceId, contactIds.filter((id) => !locked.has(id)), policy);
      for (const [id, profile] of map) byContact[id] = profile;
    }
    return res.json({ by_conversation: byConversation, by_session: bySession, by_contact: byContact });
  } catch (err) {
    console.error('[visitors.network.batch] failed:', err);
    return res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/:id?workspace_id=...
 *
 * Detail for a single visitor session — full intelligence shape.
 * Used by the detail drawer.
 */
visitorsAdminRouter.get('/:id', async (req: Request, res: Response) => {
  // Sub-route guard: /:id/page-history is handled below.
  if (
    req.params.id === 'live' || req.params.id === 'map' ||
    req.params.id === 'map-config' || req.params.id === 'network'
  ) {
    return res.status(404).json({ error: 'Not found' });
  }
  const config = serverConfigOf(req);
  const visitorId = routeParam(req.params.id);
  if (!visitorId) return res.status(400).json({ error: 'Invalid visitor id' });
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  try {
    const item = await getVisitorIntelligence(config, workspaceId, visitorId, {
      viewerRole: auth.role,
    });
    if (!item) return res.status(404).json({ error: 'Not found' });
    res.json(item);
  } catch (err) {
    console.error('[visitors.detail] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

/**
 * GET /api/visitor-intel/:id/page-history?workspace_id=...&limit=20
 *
 * Returns ordered (most-recent first) page-view rows for a session.
 */
visitorsAdminRouter.get('/:id/page-history', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  const limit = wholeNumberIn(req.query.limit, 20, 1, 100);
  try {
    const sb = getServiceClient(config);
    // Recent pages (most-recent first) for the timeline.
    const { data, error } = await sb
      .from('visitor_page_views')
      .select('id, url, title, viewed_at')
      .eq('workspace_id', workspaceId)
      .eq('visitor_session_id', req.params.id)
      .order('viewed_at', { ascending: false })
      .limit(limit);
    if (error) throw error;

    // Earliest page-view in this session = the landing/entry page.
    const { data: firstRows } = await sb
      .from('visitor_page_views')
      .select('id, url, title, viewed_at')
      .eq('workspace_id', workspaceId)
      .eq('visitor_session_id', req.params.id)
      .order('viewed_at', { ascending: true })
      .limit(1);

    // Pull session-level entry context (referrer + started_at) so the UI
    // can show "came from X" even if no page-view rows exist yet.
    const { data: sess } = await sb
      .from('visitor_sessions')
      .select('referrer, started_at, current_page')
      .eq('workspace_id', workspaceId)
      .eq('id', req.params.id)
      .maybeSingle();

    const items = data ?? [];
    const firstPage = firstRows?.[0] ?? null;
    const entry = {
      landing_url: firstPage?.url ?? sess?.current_page ?? null,
      landing_title: (firstPage as { title?: string | null } | null)?.title ?? null,
      landed_at: firstPage?.viewed_at ?? sess?.started_at ?? null,
      referrer: sess?.referrer ?? null,
    };
    const current = items[0]
      ? { url: items[0].url, title: (items[0] as { title?: string | null }).title ?? null, viewed_at: items[0].viewed_at }
      : sess?.current_page
        ? { url: sess.current_page, title: null, viewed_at: sess.started_at ?? null }
        : null;

    res.json({ items, entry, current });
  } catch (err) {
    console.error('[visitors.page-history] failed:', err);
    res.status(500).json({ error: 'Internal error' });
  }
});

// ============================================
// POST /api/visitor-intel/warm-geo
// ============================================
/**
 * Re-enriches recent visitor sessions through the currently configured
 * geo_enrichment provider. Bounded by:
 *   - workspace scope (RLS-equivalent via membership check)
 *   - admin/owner role only
 *   - lookback window (default 7 days, max 30)
 *   - row cap (default 100, max 500)
 *   - per-workspace cooldown (60s) to prevent abuse
 *
 * Behavior:
 *   - Skips rows that already have a fresh geo_ip_cache hit unless `force=1`.
 *   - Reuses the existing geo pipeline so cache + TTL + adapter rules apply.
 *   - Failures per row are isolated; result reports per-source counts.
 *   - When provider is 'none' or unconfigured, returns a clear status without
 *     touching anything (centroid fallback continues as-is on read).
 */
const warmCooldown = new Map<string, number>(); // workspaceId → last run epoch ms

/** A number, or one written as text; out of range is brought into it below. */
const numberOrText = z.union([z.number(), z.string().trim().min(1)]).pipe(z.coerce.number());
const warmGeoSchema = z.object({
  lookback_days: numberOrText.nullish(),
  limit: numberOrText.nullish(),
});

visitorsAdminRouter.post('/warm-geo', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = (req.body?.workspace_id as string) || (req.query.workspace_id as string) || '';
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id required' });

  const auth = await authorizeWorkspaceMember(req, res, config, workspaceId);
  if (!auth) return;

  // Admin/owner only. Agents and other roles cannot trigger backfill.
  if (auth.role !== 'owner' && auth.role !== 'admin') {
    return res.status(403).json({ error: 'Admin role required' });
  }

  const now = Date.now();
  const last = warmCooldown.get(workspaceId) ?? 0;
  if (now - last < 60_000) {
    return res.status(429).json({
      error: 'Cooldown active',
      retry_after_ms: 60_000 - (now - last),
    });
  }

  const parsed = warmGeoSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_body' });
  const lookbackDays = Math.min(Math.max(parsed.data.lookback_days ?? 7, 1), 30);
  const limit = wholeNumberIn(parsed.data.limit, 100, 1, 500);
  const force = req.body?.force === true || req.body?.force === '1';

  // Resolve active provider for reporting only — we no longer short-circuit
  // when "unconfigured" because the maxmind_local self-host path is driven by
  // /admin/map-geo settings (not provider_configs). resolveVisitorGeo handles
  // both paths transparently.
  const active = await getActiveGeoProvider(config, workspaceId);

  warmCooldown.set(workspaceId, now);
  const sb = getServiceClient(config);
  const since = new Date(now - lookbackDays * 24 * 60 * 60 * 1000).toISOString();

  try {
    const { data: sessions, error } = await sb
      .from('visitor_sessions')
      .select('id, country, city, ip_hash, ip_raw, last_seen_at, geo_resolved_at')
      .eq('workspace_id', workspaceId)
      .gte('last_seen_at', since)
      .order('last_seen_at', { ascending: false })
      .limit(limit);
    if (error) throw error;

    const counts = { processed: 0, enriched: 0, cached: 0, centroid: 0, skipped: 0, failed: 0 };

    // Cheap pre-pass: read existing cache rows in one query so we can skip
    // already-warm hashes without forcing re-enrichment.
    const hashes = (sessions ?? []).map((s) => s.ip_hash).filter(Boolean) as string[];
    const cachedHashes = new Set<string>();
    if (hashes.length && !force) {
      const { data: cacheRows } = await sb
        .from('geo_ip_cache')
        .select('ip_hash, expires_at')
        .in('ip_hash', hashes);
      for (const row of cacheRows ?? []) {
        if (!row.expires_at || new Date(row.expires_at).getTime() > now) {
          cachedHashes.add(row.ip_hash as string);
        }
      }
    }

    for (const s of sessions ?? []) {
      counts.processed++;
      // Skip only if cache is warm AND the session itself was already enriched.
      // Otherwise we must still write the geo_* columns onto the row.
      if (!force && s.ip_hash && cachedHashes.has(s.ip_hash as string) && (s as { geo_resolved_at?: string | null }).geo_resolved_at) {
        counts.skipped++;
        continue;
      }
      try {
        const result = await resolveVisitorGeo(config, workspaceId, {
          country: s.country,
          city: s.city,
          ip_hash: s.ip_hash,
          // Provider lookups need raw IP. If the workspace doesn't store it,
          // we fall through to centroid — which is still a useful warm op.
          raw_ip: (s as { ip_raw?: string | null }).ip_raw ?? null,
        });
        // Persist geo_* columns onto the session itself so the visitors list
        // and map can render without a per-row resolve.
        await enrichVisitorSessionGeo(config, {
          sessionId: s.id as string,
          workspaceId,
          ipHash: s.ip_hash as string | null,
          rawIp: (s as { ip_raw?: string | null }).ip_raw ?? null,
          onDemand: true,
        });
        if (result.source === 'provider') counts.enriched++;
        else if (result.source === 'cache') counts.cached++;
        else if (result.source === 'centroid') counts.centroid++;
        else counts.skipped++;
      } catch (err) {
        counts.failed++;
        console.warn('[visitors.warm-geo] row failed:', (err as Error).message);
      }
    }

    res.json({
      status: 'ok',
      provider: active.provider_name,
      lookback_days: lookbackDays,
      ...counts,
    });
  } catch (err) {
    console.error('[visitors.warm-geo] failed:', err);
    // Allow retry sooner if the whole batch failed.
    warmCooldown.delete(workspaceId);
    res.status(500).json({ error: 'Internal error' });
  }
});

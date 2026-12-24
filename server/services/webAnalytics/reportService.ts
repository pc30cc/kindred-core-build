/**
 * WEB ANALYTICS — REPORTING LAYER
 *
 * Reads `visitor_sessions` + `visitor_page_views` (populated by the chat
 * widget's tracking snippet, public/widget/loader.js -> POST
 * /api/widget/track, server/routes/widget.ts) — see the header comment of
 * database/migrations/145_web_analytics.sql for why this is a reporting
 * layer over existing data rather than a second tracking pipeline.
 *
 * Every report is computed from a BOUNDED query (ROW_CAP rows per range),
 * aggregated in-process. That is the right tradeoff at this app's traffic
 * scale (a workspace's own site, not ad-tech volume) — a real OLAP rollup
 * pipeline is not warranted for a first version, and this never fabricates
 * data: a truncated result is flagged, never silently padded. What a range
 * holds past the bound is left out at its beginning: the report is then of
 * the latest part of the range, the same part for its visits, page views and
 * events, so its rates stay true.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { readRows, type PagedRowsRead } from '../../lib/pagedRows.js';
import { normalizeDomain } from '../../utils/domain.js';
import { classifyChannel, externalReferrer, referrerDomain, type Channel } from './channels.js';
import { continentForCountry, CONTINENT_NAMES } from './continents.js';
import { analyticsTimeZone, dayReader, rangeBounds, trendDays, type DateRange } from './days.js';
import { getCrawlPages } from '../seo/canonicalRepository.js';
import { resolveVisitorPresenceForSessions, resolveVisitorPresenceMode } from '../visitors/presenceSource.js';
import { CANDIDATE_WINDOW_MS, listVisitorCandidates } from '../visitors/candidateIndex.js';
import { VISITOR_PRESENCE_MAX_CANDIDATES } from '../realtime/types.js';

const ROW_CAP = 20_000;

/**
 * Up to ROW_CAP rows of a range read, page by page, and whether there were
 * more. The data layer caps a single read at DATABASE_MAX_ROWS (1000), so a
 * plain `.limit(ROW_CAP)` returned 1000 rows and never set `truncated`.
 */
export async function readCapped<T>(read: PagedRowsRead<T>, cap: number = ROW_CAP): Promise<{ rows: T[]; truncated: boolean; error: { message?: string } | null }> {
  const { data, error } = await readRows(read, cap + 1);
  return { rows: data.slice(0, cap), truncated: data.length > cap, error };
}

/** The latest rows of a range, up to ROW_CAP, in time order. `read` asks for the newest first. */
export async function readLatest<T>(read: PagedRowsRead<T>): ReturnType<typeof readCapped<T>> {
  const out = await readCapped(read);
  return { ...out, rows: out.rows.reverse() };
}

/**
 * Reads of one range that were each cut at a time of their own (readLatest),
 * from the time on that all of them cover.
 */
export function sincePartReadByAll(...parts: Array<{ truncated: boolean; firstAt: string | undefined }>): (at: string) => boolean {
  const since = Math.max(-Infinity, ...parts.filter((p) => p.truncated && p.firstAt).map((p) => new Date(p.firstAt!).getTime()));
  return since === -Infinity ? () => true : (at) => new Date(at).getTime() >= since;
}

export type { DateRange };

interface SessionRow {
  id: string;
  /** The person: a visitor back after 30 minutes starts another session. */
  visitor_id: string;
  referrer: string | null;
  utm_source: string | null;
  utm_medium: string | null;
  utm_campaign: string | null;
  browser: string | null;
  os: string | null;
  device: string | null;
  language: string | null;
  country: string | null;
  city: string | null;
  geo_country_code: string | null;
  geo_country_name: string | null;
  geo_city: string | null;
  started_at: string;
  last_seen_at: string;
}

interface PageViewRow {
  visitor_session_id: string;
  url: string;
  title: string | null;
  viewed_at: string;
}

export interface LoadedRangeData {
  sessions: SessionRow[];
  pageViews: PageViewRow[];
  /** The range has more than one report reads: these are of its latest part. */
  truncated: boolean;
}

async function loadRangeData(config: ServerConfig, workspaceId: string, range: DateRange): Promise<LoadedRangeData> {
  const sb = getServiceClient(config);
  const { startIso, endIso } = rangeBounds(range, await analyticsTimeZone(config));

  const [sessionsRes, pageViewsRes] = await Promise.all([
    readLatest<SessionRow>((from, to) => sb.from('visitor_sessions')
      .select('id, visitor_id, referrer, utm_source, utm_medium, utm_campaign, browser, os, device, language, country, city, geo_country_code, geo_country_name, geo_city, started_at, last_seen_at')
      .eq('workspace_id', workspaceId)
      .gte('started_at', startIso)
      .lte('started_at', endIso)
      .order('started_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)),
    readLatest<PageViewRow>((from, to) => sb.from('visitor_page_views')
      .select('id, visitor_session_id, url, title, viewed_at')
      .eq('workspace_id', workspaceId)
      .gte('viewed_at', startIso)
      .lte('viewed_at', endIso)
      .order('viewed_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to)),
  ]);
  if (sessionsRes.error) throw new Error(`web_analytics_sessions_query_failed: ${sessionsRes.error.message}`);
  if (pageViewsRes.error) throw new Error(`web_analytics_page_views_query_failed: ${pageViewsRes.error.message}`);

  const covered = sincePartReadByAll(
    { truncated: sessionsRes.truncated, firstAt: sessionsRes.rows[0]?.started_at },
    { truncated: pageViewsRes.truncated, firstAt: pageViewsRes.rows[0]?.viewed_at },
  );
  return {
    sessions: sessionsRes.rows.filter((s) => covered(s.started_at)),
    pageViews: pageViewsRes.rows.filter((pv) => covered(pv.viewed_at)),
    truncated: sessionsRes.truncated || pageViewsRes.truncated,
  };
}

/** The workspace's own sites: its verified domains and those its chat widget is allowed on. */
async function ownDomains(config: ServerConfig, workspaceId: string): Promise<string[]> {
  const sb = getServiceClient(config);
  const [verified, widget] = await Promise.all([
    sb.from('workspace_domains').select('normalized_domain').eq('workspace_id', workspaceId).eq('verified', true),
    sb.from('widget_settings').select('allowed_domains').eq('workspace_id', workspaceId).maybeSingle(),
  ]);
  const error = verified.error || widget.error;
  if (error) throw new Error(`web_analytics_own_domains_query_failed: ${error.message}`);
  const names = [
    ...((verified.data || []) as Array<{ normalized_domain: string | null }>).map((row) => row.normalized_domain),
    ...((widget.data as { allowed_domains: string[] | null } | null)?.allowed_domains || []),
  ];
  // "*.example.com", as older lists have it, is example.com and its subdomains.
  return names.filter((name): name is string => !!name?.trim()).map((name) => normalizeDomain(name.trim().replace(/^\*\./, '')));
}

/** The sessions of a range for a report on where they came from. */
async function loadSourcedRangeData(config: ServerConfig, workspaceId: string, range: DateRange): Promise<LoadedRangeData> {
  const [data, own] = await Promise.all([loadRangeData(config, workspaceId, range), ownDomains(config, workspaceId)]);
  return { ...data, sessions: data.sessions.map((s) => ({ ...s, referrer: externalReferrer(s.referrer, own) })) };
}

function resolveCountryCode(s: SessionRow): string | null {
  return s.geo_country_code || s.country || null;
}
function resolveCountryName(s: SessionRow): string | null {
  return s.geo_country_name || s.country || null;
}
function resolveCity(s: SessionRow): string | null {
  return s.geo_city || s.city || null;
}

function pageviewCountBySession(pageViews: PageViewRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const pv of pageViews) map.set(pv.visitor_session_id, (map.get(pv.visitor_session_id) || 0) + 1);
  return map;
}

/** Normalizes a tracked URL for grouping: strips query/hash and a single trailing slash (except root). */
export function normalizePath(url: string): string {
  const withoutHash = url.split('#')[0] || '/';
  const withoutQuery = withoutHash.split('?')[0] || '/';
  if (withoutQuery.length > 1 && withoutQuery.endsWith('/')) return withoutQuery.slice(0, -1);
  return withoutQuery || '/';
}

export interface BreakdownRow {
  key: string;
  label: string;
  /** A country's ISO code, for its name in the reader's language. */
  code?: string;
  sessions: number;
  pageviews: number;
}

function buildBreakdown(
  sessions: SessionRow[],
  pvBySession: Map<string, number>,
  keyOf: (s: SessionRow) => string | null,
  labelOf: (key: string) => string = (k) => k,
): BreakdownRow[] {
  const buckets = new Map<string, { sessions: number; pageviews: number }>();
  for (const s of sessions) {
    const key = keyOf(s) || '(unknown)';
    const bucket = buckets.get(key) || { sessions: 0, pageviews: 0 };
    bucket.sessions += 1;
    bucket.pageviews += pvBySession.get(s.id) || 0;
    buckets.set(key, bucket);
  }
  return Array.from(buckets.entries())
    .map(([key, v]) => ({ key, label: labelOf(key), sessions: v.sessions, pageviews: v.pageviews }))
    .sort((a, b) => b.sessions - a.sessions);
}

// ─── Overview ────────────────────────────────────────────────────────────

export interface OverviewStats {
  sessions: number;
  pageviews: number;
  avgPagesPerSession: number;
  uniqueVisitors: number;
  /** Percentage (0-100) of sessions with a single pageview. */
  bounceRate: number;
  /**
   * Average time between a session's first and most recent tracked activity.
   * Under realtime presence that activity is the last page opened, so the
   * time spent on that page is not in it (a visit of one page counts as 0).
   */
  avgVisitDurationSeconds: number;
  trend: Array<{ date: string; sessions: number; pageviews: number }>;
  topChannels: BreakdownRow[];
  topPages: Array<{ path: string; views: number }>;
  truncated: boolean;
}

export async function getOverview(config: ServerConfig, workspaceId: string, range: DateRange): Promise<OverviewStats> {
  const { sessions, pageViews, truncated } = await loadSourcedRangeData(config, workspaceId, range);
  const pvBySession = pageviewCountBySession(pageViews);

  const timeZone = await analyticsTimeZone(config);
  const dayOf = dayReader(timeZone);
  const byDate = new Map<string, { sessions: number; pageviews: number }>();
  for (const s of sessions) {
    const day = dayOf(s.started_at);
    const bucket = byDate.get(day) || { sessions: 0, pageviews: 0 };
    bucket.sessions += 1;
    byDate.set(day, bucket);
  }
  for (const pv of pageViews) {
    const day = dayOf(pv.viewed_at);
    const bucket = byDate.get(day) || { sessions: 0, pageviews: 0 };
    bucket.pageviews += 1;
    byDate.set(day, bucket);
  }
  const trend = trendDays(byDate, range, {
    timeZone, truncated, zero: () => ({ sessions: 0, pageviews: 0 }),
  });

  const channelRows = buildBreakdown(sessions, pvBySession, (s) => classifyChannel({ referrer: s.referrer, utmSource: s.utm_source, utmMedium: s.utm_medium }));
  const uniqueVisitors = new Set(sessions.map((s) => s.visitor_id)).size;

  const pageCounts = new Map<string, number>();
  for (const pv of pageViews) {
    const path = normalizePath(pv.url);
    pageCounts.set(path, (pageCounts.get(path) || 0) + 1);
  }
  const topPages = Array.from(pageCounts.entries())
    .map(([path, views]) => ({ path, views }))
    .sort((a, b) => b.views - a.views)
    .slice(0, 5);

  let bouncedSessions = 0;
  let totalDurationSeconds = 0;
  for (const s of sessions) {
    if ((pvBySession.get(s.id) || 0) <= 1) bouncedSessions += 1;
    const start = new Date(s.started_at).getTime();
    const end = new Date(s.last_seen_at).getTime();
    if (Number.isFinite(start) && Number.isFinite(end)) totalDurationSeconds += Math.max(0, (end - start) / 1000);
  }

  return {
    sessions: sessions.length,
    pageviews: pageViews.length,
    avgPagesPerSession: sessions.length > 0 ? Math.round((pageViews.length / sessions.length) * 10) / 10 : 0,
    uniqueVisitors,
    bounceRate: sessions.length > 0 ? Math.round((bouncedSessions / sessions.length) * 1000) / 10 : 0,
    avgVisitDurationSeconds: sessions.length > 0 ? Math.round(totalDurationSeconds / sessions.length) : 0,
    trend,
    topChannels: channelRows.slice(0, 5),
    topPages,
    truncated,
  };
}

/** Cheap count-only query — total sessions started within `range` (from `since` on, when only that part of it was read), used to compute event conversion rates. */
export async function getSessionCount(config: ServerConfig, workspaceId: string, range: DateRange, since?: string): Promise<number> {
  const sb = getServiceClient(config);
  const { startIso, endIso } = rangeBounds(range, await analyticsTimeZone(config));
  const { count, error } = await sb
    .from('visitor_sessions')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .gte('started_at', since ?? startIso)
    .lte('started_at', endIso);
  if (error) throw new Error(`web_analytics_session_count_failed: ${error.message}`);
  return count || 0;
}

const LIVE_VISITOR_WINDOW_MS = 5 * 60 * 1000;

/**
 * Visitors on the site now, by the rule of the Visitors page
 * (docs/VISITOR_PRESENCE_ARCHITECTURE.md). While realtime holds a visitor's
 * presence, last_seen_at moves only when they open another page, so realtime
 * is asked which candidates are connected. Without it the heartbeat keeps
 * last_seen_at moving, and those seen in the last 5 minutes are counted.
 */
export async function getLiveVisitorCount(config: ServerConfig, workspaceId: string): Promise<number> {
  const sb = getServiceClient(config);
  const since = (windowMs: number) => new Date(Date.now() - windowMs).toISOString();
  const seenLately = async (): Promise<number> => {
    const { count, error } = await sb
      .from('visitor_sessions')
      .select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId)
      .gte('last_seen_at', since(LIVE_VISITOR_WINDOW_MS));
    if (error) throw new Error(`web_analytics_live_visitor_count_failed: ${error.message}`);
    return count || 0;
  };
  if ((await resolveVisitorPresenceMode(config, workspaceId)) !== 'realtime') return seenLately();

  const index = await listVisitorCandidates(config, workspaceId);
  const { data, error } = await sb
    .from('visitor_sessions')
    .select('id')
    .eq('workspace_id', workspaceId)
    .gte('last_seen_at', since(index.authoritative ? LIVE_VISITOR_WINDOW_MS : CANDIDATE_WINDOW_MS))
    .order('last_seen_at', { ascending: false })
    .limit(VISITOR_PRESENCE_MAX_CANDIDATES);
  if (error) throw new Error(`web_analytics_live_visitor_count_failed: ${error.message}`);
  const candidates = [...new Set([...index.session_ids, ...((data || []) as Array<{ id: string }>).map((s) => s.id)])];
  if (candidates.length === 0) return 0;

  const presence = await resolveVisitorPresenceForSessions(config, workspaceId, candidates);
  if (presence.mode !== 'realtime') return seenLately();
  // Not every candidate was answered for, or there are more than one read
  // asks about: the connected ones are then the least there are.
  if (!presence.authoritative || candidates.length >= VISITOR_PRESENCE_MAX_CANDIDATES) {
    return Math.max(presence.online.size, await seenLately());
  }
  return presence.online.size;
}

// ─── Traffic sources ────────────────────────────────────────────────────

export type TrafficSourceDimension = 'channel' | 'source' | 'campaign';

const CHANNEL_LABELS: Record<Channel, string> = {
  direct: 'Direct',
  organic_search: 'Organic Search',
  paid_search: 'Paid Search',
  organic_social: 'Organic Social',
  paid_social: 'Paid Social',
  email: 'Email',
  referral: 'Referral',
  other: 'Other',
};

export async function getTrafficSources(
  config: ServerConfig, workspaceId: string, range: DateRange, dimension: TrafficSourceDimension,
): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
  const { sessions, pageViews, truncated } = await loadSourcedRangeData(config, workspaceId, range);
  const pvBySession = pageviewCountBySession(pageViews);

  let rows: BreakdownRow[];
  if (dimension === 'channel') {
    rows = buildBreakdown(
      sessions, pvBySession,
      (s) => classifyChannel({ referrer: s.referrer, utmSource: s.utm_source, utmMedium: s.utm_medium }),
      (k) => CHANNEL_LABELS[k as Channel] || k,
    );
  } else if (dimension === 'source') {
    rows = buildBreakdown(sessions, pvBySession, (s) => s.utm_source || referrerDomain(s.referrer));
  } else {
    rows = buildBreakdown(sessions, pvBySession, (s) => s.utm_campaign);
  }
  return { rows, truncated };
}

// ─── Geography ──────────────────────────────────────────────────────────

export type GeographyDimension = 'continent' | 'country' | 'city' | 'language';

export async function getGeography(
  config: ServerConfig, workspaceId: string, range: DateRange, dimension: GeographyDimension,
): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
  const { sessions, pageViews, truncated } = await loadRangeData(config, workspaceId, range);
  const pvBySession = pageviewCountBySession(pageViews);

  let rows: BreakdownRow[];
  if (dimension === 'continent') {
    rows = buildBreakdown(
      sessions, pvBySession,
      (s) => continentForCountry(resolveCountryCode(s)),
      (k) => CONTINENT_NAMES[k] || k,
    );
  } else if (dimension === 'country') {
    rows = buildBreakdown(sessions, pvBySession, (s) => resolveCountryName(s));
    const codes = new Map<string, string>();
    for (const s of sessions) {
      const name = resolveCountryName(s);
      const code = resolveCountryCode(s);
      if (name && code && /^[a-z]{2}$/i.test(code) && !codes.has(name)) codes.set(name, code.toUpperCase());
    }
    rows = rows.map((row) => (codes.has(row.key) ? { ...row, code: codes.get(row.key) } : row));
  } else if (dimension === 'city') {
    rows = buildBreakdown(sessions, pvBySession, (s) => resolveCity(s));
  } else {
    // A language is one row whatever region the browser adds (en-US, en-GB).
    rows = buildBreakdown(sessions, pvBySession, (s) => (s.language || '').trim().toLowerCase().split(/[-_]/)[0] || null);
  }
  return { rows, truncated };
}

// ─── Browsers & systems ─────────────────────────────────────────────────

export type BrowsersSystemsDimension = 'browser' | 'os' | 'device';

export async function getBrowsersSystems(
  config: ServerConfig, workspaceId: string, range: DateRange, dimension: BrowsersSystemsDimension,
): Promise<{ rows: BreakdownRow[]; truncated: boolean }> {
  const { sessions, pageViews, truncated } = await loadRangeData(config, workspaceId, range);
  const pvBySession = pageviewCountBySession(pageViews);
  const keyOf = dimension === 'browser' ? (s: SessionRow) => s.browser : dimension === 'os' ? (s: SessionRow) => s.os
    // A device is one row however it was written (Mobile, mobile).
    : (s: SessionRow) => (s.device || '').trim().toLowerCase() || null;
  const rows = buildBreakdown(sessions, pvBySession, keyOf);
  return { rows, truncated };
}

// ─── Pages ──────────────────────────────────────────────────────────────

export type PagesKind = 'top' | 'entry' | 'exit' | 'new';

export interface PageRow {
  path: string;
  views: number;
}

export async function getPages(
  config: ServerConfig, workspaceId: string, range: DateRange, kind: PagesKind,
): Promise<{ rows: PageRow[]; truncated: boolean }> {
  const { pageViews, truncated: truncatedRange } = await loadRangeData(config, workspaceId, range);

  if (kind === 'top') {
    const counts = new Map<string, number>();
    for (const pv of pageViews) {
      const path = normalizePath(pv.url);
      counts.set(path, (counts.get(path) || 0) + 1);
    }
    const rows = Array.from(counts.entries()).map(([path, views]) => ({ path, views })).sort((a, b) => b.views - a.views);
    return { rows, truncated: truncatedRange };
  }

  // Entry/exit: group page views by session, take the first/last chronologically.
  const bySession = new Map<string, PageViewRow[]>();
  for (const pv of pageViews) {
    const list = bySession.get(pv.visitor_session_id) || [];
    list.push(pv);
    bySession.set(pv.visitor_session_id, list);
  }

  if (kind === 'entry' || kind === 'exit') {
    const counts = new Map<string, number>();
    for (const list of bySession.values()) {
      const sorted = [...list].sort((a, b) => (a.viewed_at < b.viewed_at ? -1 : 1));
      const target = kind === 'entry' ? sorted[0] : sorted[sorted.length - 1];
      if (!target) continue;
      const path = normalizePath(target.url);
      counts.set(path, (counts.get(path) || 0) + 1);
    }
    const rows = Array.from(counts.entries()).map(([path, views]) => ({ path, views })).sort((a, b) => b.views - a.views);
    return { rows, truncated: truncatedRange };
  }

  // "new": pages whose FIRST EVER view (across all time, not just the
  // range) falls inside the selected range — a real "first seen" signal,
  // computed against the workspace's full page-view history.
  if (pageViews.length === 0) return { rows: [], truncated: truncatedRange };
  const sb = getServiceClient(config);
  const { startIso } = rangeBounds(range, await analyticsTimeZone(config));

  const { rows: earlierViews, truncated: truncatedEarlier, error } = await readCapped<{ url: string }>((from, to) => sb
    .from('visitor_page_views')
    .select('url, viewed_at')
    .eq('workspace_id', workspaceId)
    .lt('viewed_at', startIso)
    .order('viewed_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to));
  if (error) throw new Error(`web_analytics_new_pages_query_failed: ${error.message}`);
  const seenBefore = new Set(earlierViews.map((r) => normalizePath(r.url)));

  const counts = new Map<string, number>();
  for (const pv of pageViews) {
    const path = normalizePath(pv.url);
    if (seenBefore.has(path)) continue;
    counts.set(path, (counts.get(path) || 0) + 1);
  }
  const rows = Array.from(counts.entries()).map(([path, views]) => ({ path, views })).sort((a, b) => b.views - a.views);
  return { rows, truncated: truncatedRange || truncatedEarlier };
}

// ─── Cloned pages ───────────────────────────────────────────────────────

export interface ClonedPageGroup {
  normalizedPath: string;
  totalViews: number;
  variants: Array<{ url: string; views: number }>;
}

/** Groups of raw tracked URLs that normalize to the same path — traffic split across URL variants (trailing slash, casing, duplicate query forms). */
export async function getClonedPages(config: ServerConfig, workspaceId: string, range: DateRange): Promise<{ rows: ClonedPageGroup[]; truncated: boolean }> {
  const { pageViews, truncated: truncatedRange } = await loadRangeData(config, workspaceId, range);

  const groups = new Map<string, Map<string, number>>();
  for (const pv of pageViews) {
    const normalized = normalizePath(pv.url);
    const raw = pv.url;
    const variants = groups.get(normalized) || new Map<string, number>();
    variants.set(raw, (variants.get(raw) || 0) + 1);
    groups.set(normalized, variants);
  }

  const rows: ClonedPageGroup[] = [];
  for (const [normalizedPath, variants] of groups.entries()) {
    if (variants.size < 2) continue;
    const variantRows = Array.from(variants.entries()).map(([url, views]) => ({ url, views })).sort((a, b) => b.views - a.views);
    rows.push({ normalizedPath, totalViews: variantRows.reduce((sum, v) => sum + v.views, 0), variants: variantRows });
  }
  rows.sort((a, b) => b.totalViews - a.totalViews);
  return { rows, truncated: truncatedRange };
}

// ─── Site structure ─────────────────────────────────────────────────────

export interface SiteStructureNode {
  segment: string;
  path: string;
  views: number;
  children: SiteStructureNode[];
}

/**
 * How deep the tree goes and how many nodes it holds. The addresses come from
 * visitors' browsers, so the site itself bounds neither. A page past either
 * bound counts on the last level it has in the tree, and the answer says so
 * (`truncated`).
 */
const MAX_TREE_DEPTH = 12;
const MAX_TREE_NODES = 5_000;

export async function getSiteStructure(config: ServerConfig, workspaceId: string, range: DateRange): Promise<{ root: SiteStructureNode; truncated: boolean }> {
  const { pageViews, truncated: truncatedRange } = await loadRangeData(config, workspaceId, range);

  const viewsByPath = new Map<string, number>();
  for (const pv of pageViews) {
    const path = normalizePath(pv.url);
    viewsByPath.set(path, (viewsByPath.get(path) || 0) + 1);
  }

  const root: SiteStructureNode = { segment: '/', path: '/', views: pageViews.length, children: [] };
  const nodeByPath = new Map<string, SiteStructureNode>();
  let truncated = truncatedRange;

  // The most viewed pages first: they are the ones listed when not all are.
  for (const [pagePath, views] of [...viewsByPath].sort((a, b) => b[1] - a[1])) {
    // Read only as far as the tree goes (twice that, for empty segments).
    const segments = pagePath.split('/', MAX_TREE_DEPTH * 2 + 2).filter(Boolean);
    if (segments.length > MAX_TREE_DEPTH) truncated = true;
    let currentPath = '';
    let parent = root;
    for (const segment of segments.slice(0, MAX_TREE_DEPTH)) {
      currentPath += `/${segment}`;
      let node = nodeByPath.get(currentPath);
      if (!node) {
        if (nodeByPath.size >= MAX_TREE_NODES) {
          truncated = true;
          break;
        }
        node = { segment, path: currentPath, views: 0, children: [] };
        nodeByPath.set(currentPath, node);
        parent.children.push(node);
      }
      node.views += views;
      parent = node;
    }
  }

  const sortChildren = (node: SiteStructureNode) => {
    node.children.sort((a, b) => b.views - a.views);
    node.children.forEach(sortChildren);
  };
  sortChildren(root);

  return { root, truncated };
}

// ─── Possible 404s ──────────────────────────────────────────────────────

export interface Possible404Row {
  path: string;
  views: number;
  httpStatus: number;
}

/**
 * Cross-references tracked page URLs against the workspace's most recent
 * Site Audit crawl (seo_pages.http_status) — reuses real crawl data instead
 * of a second link-checker. Returns an explicit `available: false` when no
 * crawl exists yet, rather than fabricating a result.
 */
export async function getPossible404s(config: ServerConfig, workspaceId: string, range: DateRange): Promise<{ available: boolean; rows: Possible404Row[]; truncated: boolean }> {
  const sb = getServiceClient(config);
  const { data: latestCrawl } = await sb
    .from('seo_crawls')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('status', 'completed')
    .order('finished_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (!latestCrawl) return { available: false, rows: [], truncated: false };

  const crawlPages = await getCrawlPages(config, (latestCrawl as { id: string }).id);
  const statusByPath = new Map<string, number>();
  for (const entry of crawlPages) {
    const status = entry.page.http_status as number | null;
    if (typeof status !== 'number' || status < 400) continue;
    try { statusByPath.set(normalizePath(new URL(entry.url).pathname + new URL(entry.url).search), status); }
    catch { /* skip unparseable crawl URL */ }
  }
  if (statusByPath.size === 0) return { available: true, rows: [], truncated: false };

  const { pageViews, truncated } = await loadRangeData(config, workspaceId, range);
  const counts = new Map<string, number>();
  for (const pv of pageViews) {
    const path = normalizePath(pv.url);
    if (statusByPath.has(path)) counts.set(path, (counts.get(path) || 0) + 1);
  }
  const rows = Array.from(counts.entries())
    .map(([path, views]) => ({ path, views, httpStatus: statusByPath.get(path)! }))
    .sort((a, b) => b.views - a.views);
  return { available: true, rows, truncated };
}

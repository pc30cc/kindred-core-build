/**
 * WEB ANALYTICS — custom events + funnels.
 *
 * Events: one row per firing in `web_analytics_events`, written by the new
 * `POST /api/widget/event` route (server/routes/widget.ts) — the loader
 * snippet exposes `window.gsAnalytics.track(name, properties)` for the
 * workspace's own site code to call. Never auto-fired; a workspace opts in
 * per event by adding the call to their own pages.
 *
 * Funnels: a saved ordered list of steps (pageview-path-match or
 * event-name-match). Results are computed on demand from
 * visitor_page_views + web_analytics_events, never materialized — see
 * database/migrations/145_web_analytics.sql's header comment.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { normalizeDomain } from '../../utils/domain.js';
import { normalizePath, getSessionCount, readLatest, sincePartReadByAll } from './reportService.js';
import { analyticsTimeZone, rangeBounds, type DateRange } from './days.js';

// ─── Ingestion ──────────────────────────────────────────────────────────

const MAX_EVENT_NAME_LEN = 100;
const MAX_PROPERTY_KEYS = 20;
const MAX_PROPERTY_VALUE_LEN = 500;

/** Bounds a client-supplied properties object: fixed key cap, string-ified/truncated values, no nesting. */
function sanitizeProperties(raw: unknown): Record<string, string | number | boolean> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string | number | boolean> = {};
  let count = 0;
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (count >= MAX_PROPERTY_KEYS) break;
    if (typeof key !== 'string' || !key.trim()) continue;
    if (value === null || value === undefined) continue;
    if (typeof value === 'number' || typeof value === 'boolean') {
      out[key.slice(0, 100)] = value;
    } else {
      out[key.slice(0, 100)] = String(value).slice(0, MAX_PROPERTY_VALUE_LEN);
    }
    count += 1;
  }
  return out;
}

export interface TrackEventInput {
  workspaceId: string;
  sessionId: string | null;
  eventName: string;
  properties?: unknown;
  pageUrl?: string | null;
}

export async function trackEvent(config: ServerConfig, input: TrackEventInput): Promise<{ ok: boolean }> {
  const eventName = input.eventName.trim().slice(0, MAX_EVENT_NAME_LEN);
  if (!eventName) return { ok: false };
  // PRODUCT_ANALYTICS_LOGGING — the single writer of web_analytics_events.
  // A suppressed telemetry write is a SUCCESSFUL no-op: the caller still
  // answers 200, because nothing downstream depends on the row existing.
  // Rejecting a malformed event name above stays an error either way.
  if (config.productAnalyticsLoggingEnabled === false) return { ok: true };
  const sb = getServiceClient(config);
  const { error } = await sb.from('web_analytics_events').insert({
    workspace_id: input.workspaceId,
    visitor_session_id: input.sessionId,
    event_name: eventName,
    properties: sanitizeProperties(input.properties),
    page_url: input.pageUrl ? String(input.pageUrl).slice(0, 2048) : null,
  });
  return { ok: !error };
}

// ─── Tracked events / event properties reports ──────────────────────────

interface EventRow {
  visitor_session_id: string | null;
  event_name: string;
  properties: Record<string, unknown>;
  created_at: string;
  /** When the session it fired in began. */
  visitor_session: { started_at: string | null } | null;
}

async function loadEvents(config: ServerConfig, workspaceId: string, range: DateRange, eventName?: string): Promise<{ events: EventRow[]; truncated: boolean }> {
  const sb = getServiceClient(config);
  const { startIso, endIso } = rangeBounds(range, await analyticsTimeZone(config));
  const { rows, truncated, error } = await readLatest<EventRow & { id: string }>((from, to) => {
    let query = sb.from('web_analytics_events')
      .select<string, EventRow & { id: string }>('id, visitor_session_id, event_name, properties, created_at, visitor_session:visitor_sessions(started_at)')
      .eq('workspace_id', workspaceId)
      .gte('created_at', startIso)
      .lte('created_at', endIso);
    if (eventName) query = query.eq('event_name', eventName);
    return query
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(from, to);
  });
  if (error) throw new Error(`web_analytics_events_query_failed: ${error.message}`);
  return { events: rows, truncated };
}

export interface TrackedEventRow {
  eventName: string;
  count: number;
  uniqueSessions: number;
  /**
   * Fraction (0-1) of the range's sessions in which this event fired at least
   * once. A session that began before the range (or before the part of it that
   * was read) is not one of them, also when the event fired in it.
   */
  conversionRate: number;
}

export async function getTrackedEvents(config: ServerConfig, workspaceId: string, range: DateRange): Promise<{ rows: TrackedEventRow[]; truncated: boolean }> {
  const { events, truncated } = await loadEvents(config, workspaceId, range);
  const since = truncated && events[0] ? events[0].created_at : rangeBounds(range, await analyticsTimeZone(config)).startIso;
  const totalSessions = await getSessionCount(config, workspaceId, range, since);
  const sinceMs = new Date(since).getTime();
  const byName = new Map<string, { count: number; sessions: Set<string>; begunSince: Set<string> }>();
  for (const e of events) {
    const bucket = byName.get(e.event_name) || { count: 0, sessions: new Set<string>(), begunSince: new Set<string>() };
    bucket.count += 1;
    if (e.visitor_session_id) {
      bucket.sessions.add(e.visitor_session_id);
      const began = e.visitor_session?.started_at;
      if (began && new Date(began).getTime() >= sinceMs) bucket.begunSince.add(e.visitor_session_id);
    }
    byName.set(e.event_name, bucket);
  }
  const rows = Array.from(byName.entries())
    .map(([eventName, v]) => ({
      eventName,
      count: v.count,
      uniqueSessions: v.sessions.size,
      conversionRate: totalSessions > 0 ? v.begunSince.size / totalSessions : 0,
    }))
    .sort((a, b) => b.count - a.count);
  return { rows, truncated };
}

export interface EventPropertyValueRow {
  value: string;
  count: number;
}

/** Distinct property keys seen on an event, for the property picker. */
export async function getEventPropertyKeys(config: ServerConfig, workspaceId: string, range: DateRange, eventName: string): Promise<string[]> {
  const { events } = await loadEvents(config, workspaceId, range, eventName);
  const keys = new Set<string>();
  for (const e of events) for (const k of Object.keys(e.properties || {})) keys.add(k);
  return Array.from(keys).sort();
}

export async function getEventPropertyBreakdown(
  config: ServerConfig, workspaceId: string, range: DateRange, eventName: string, propertyKey: string,
): Promise<{ rows: EventPropertyValueRow[]; truncated: boolean }> {
  const { events, truncated } = await loadEvents(config, workspaceId, range, eventName);
  const counts = new Map<string, number>();
  for (const e of events) {
    const raw = e.properties?.[propertyKey];
    const value = raw === undefined || raw === null || raw === '' ? '(not set)' : String(raw);
    counts.set(value, (counts.get(value) || 0) + 1);
  }
  const rows = Array.from(counts.entries()).map(([value, count]) => ({ value, count })).sort((a, b) => b.count - a.count);
  return { rows, truncated };
}

// ─── Funnels ────────────────────────────────────────────────────────────

export type FunnelStep =
  | { type: 'pageview'; matcher: 'exact' | 'contains'; value: string; label?: string }
  | { type: 'event'; eventName: string; label?: string };

export interface FunnelRow {
  id: string;
  workspace_id: string;
  name: string;
  steps: FunnelStep[];
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function isValidStep(s: unknown): s is FunnelStep {
  if (!s || typeof s !== 'object') return false;
  const step = s as Record<string, unknown>;
  if (step.type === 'pageview') {
    return (step.matcher === 'exact' || step.matcher === 'contains') && typeof step.value === 'string' && step.value.trim() !== '';
  }
  if (step.type === 'event') {
    return typeof step.eventName === 'string' && step.eventName.trim() !== '';
  }
  return false;
}

export class FunnelValidationError extends Error {
  reason: 'invalid_steps' | 'invalid_name' | 'foreign_address' | 'limit_reached' | 'not_found';
  constructor(reason: FunnelValidationError['reason']) {
    super(reason);
    this.reason = reason;
  }
}

/**
 * The pages of the workspace's own site are tracked by their path, so a step
 * with a full address of it becomes that path; null for another site's
 * address. A workspace that lists no site has nothing to compare with: the
 * address is taken for its own.
 */
function stepOnOwnSite(step: FunnelStep, hosts: string[]): FunnelStep | null {
  if (step.type !== 'pageview') return step;
  const typed = step.value.trim();
  const own = (host: string) => hosts.some((h) => host === h || host.endsWith(`.${h}`));
  const full = /^(https?:)?\/\//i.test(typed);
  // "shop.com/cart", as a browser's address bar shows it, is an address only when it names the site.
  if (!full && (typed.startsWith('/') || !own(normalizeDomain(typed.split(/[/?#]/)[0])))) return step;
  let url: URL;
  try { url = new URL(full ? typed.replace(/^\/\//, 'https://') : `https://${typed}`); } catch { return null; }
  if (full && hosts.length > 0 && !own(normalizeDomain(url.hostname))) return null;
  let value = url.pathname;
  try { value = decodeURI(value); } catch { /* kept as it is */ }
  // The home page alone: every path contains "/".
  return { ...step, value, ...(url.pathname === '/' ? { matcher: 'exact' as const } : {}) };
}

/** What a workspace's page steps count; `foreign` when one names another site. */
async function stepsOnOwnSite(config: ServerConfig, workspaceId: string, steps: FunnelStep[]): Promise<{ steps: FunnelStep[]; foreign: boolean }> {
  // A path (/cart) is the usual step, and needs no look at the sites.
  if (steps.every((s) => s.type !== 'pageview' || /^\/(?!\/)/.test(s.value.trim()))) return { steps, foreign: false };
  const { data, error } = await getServiceClient(config).from('workspace_domains').select('domain').eq('workspace_id', workspaceId);
  if (error) throw new Error(`funnel_sites_failed: ${error.message}`);
  const hosts = ((data || []) as Array<{ domain: string }>).map((d) => normalizeDomain(d.domain)).filter(Boolean);
  const own = steps.map((step) => stepOnOwnSite(step, hosts));
  return { steps: own.map((step, i) => step ?? steps[i]), foreign: own.includes(null) };
}

export async function listFunnels(config: ServerConfig, workspaceId: string): Promise<FunnelRow[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('web_analytics_funnels').select('*').eq('workspace_id', workspaceId).order('created_at', { ascending: false });
  if (error) throw new Error(`list_funnels_failed: ${error.message}`);
  return (data || []) as FunnelRow[];
}

export async function createFunnel(
  config: ServerConfig, args: { workspaceId: string; name: string; steps: unknown[]; userId: string; maxFunnels: number },
): Promise<FunnelRow> {
  const name = args.name.trim().slice(0, 200);
  if (!name) throw new FunnelValidationError('invalid_name');
  if (!Array.isArray(args.steps) || args.steps.length < 2 || args.steps.length > 10 || !args.steps.every(isValidStep)) {
    throw new FunnelValidationError('invalid_steps');
  }
  const { steps, foreign } = await stepsOnOwnSite(config, args.workspaceId, args.steps);
  if (foreign) throw new FunnelValidationError('foreign_address');
  const sb = getServiceClient(config);
  // Counted and written under the workspace's lock (migration 388), so
  // funnels saved at once stay within the plan too.
  const { data, error } = await sb.rpc('web_analytics_funnel_create', {
    p_workspace_id: args.workspaceId,
    p_name: name,
    p_steps: steps,
    p_created_by: args.userId,
    p_max_funnels: args.maxFunnels,
  });
  const answer = data as { verdict?: string; funnel?: FunnelRow } | null;
  if (answer?.verdict === 'limit_reached') throw new FunnelValidationError('limit_reached');
  if (error || !answer?.funnel) throw new Error(`create_funnel_failed: ${error?.message}`);
  return answer.funnel;
}

export async function deleteFunnel(config: ServerConfig, workspaceId: string, funnelId: string): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.from('web_analytics_funnels').delete().eq('workspace_id', workspaceId).eq('id', funnelId);
  if (error) throw new Error(`delete_funnel_failed: ${error.message}`);
}

export interface FunnelStepResult {
  label: string;
  sessions: number;
  conversionFromPrevious: number;
  conversionFromStart: number;
}

/**
 * A page as people read and type it: without its query string, its last slash
 * and percent-encoding. The browser reports /%D9%85..., the panel shows /م...
 */
function readablePath(url: string): string {
  const path = normalizePath(url);
  try { return decodeURI(path); } catch { return path; }
}

/** Whether a page (its readablePath) is the one a step names, written with or without its last slash. */
function pageStepMatcher(step: Extract<FunnelStep, { type: 'pageview' }>): (path: string) => boolean {
  const typed = step.value.trim().split(/[?#]/)[0];
  if (!typed) return () => false;
  const asked = readablePath(typed);
  if (step.matcher === 'exact') return (path) => path === asked;
  // "/blog/" is /blog and the pages under it, not /blogger.
  if (typed.length > 1 && typed.endsWith('/')) return (path) => `${path}/`.includes(`${asked}/`);
  return (path) => path.includes(asked);
}

export async function computeFunnel(
  config: ServerConfig, workspaceId: string, funnelId: string, range: DateRange,
): Promise<{ funnel: FunnelRow; results: FunnelStepResult[]; truncated: boolean } | null> {
  const sb = getServiceClient(config);
  const { data: funnelRow, error: funnelError } = await sb
    .from('web_analytics_funnels').select('*').eq('workspace_id', workspaceId).eq('id', funnelId).maybeSingle();
  if (funnelError) throw new Error(`get_funnel_failed: ${funnelError.message}`);
  if (!funnelRow) return null;
  const funnel = funnelRow as FunnelRow;
  // A funnel saved with a full address before is read as its path too.
  const { steps } = await stepsOnOwnSite(config, workspaceId, funnel.steps);

  const { startIso, endIso } = rangeBounds(range, await analyticsTimeZone(config));
  const [pageViewsRes, eventsRes] = await Promise.all([
    readLatest<{ visitor_session_id: string; url: string; viewed_at: string }>((from, to) => sb.from('visitor_page_views')
      .select('id, visitor_session_id, url, viewed_at').eq('workspace_id', workspaceId).gte('viewed_at', startIso).lte('viewed_at', endIso)
      .order('viewed_at', { ascending: false }).order('id', { ascending: false }).range(from, to)),
    readLatest<{ visitor_session_id: string | null; event_name: string; created_at: string }>((from, to) => sb.from('web_analytics_events')
      .select('id, visitor_session_id, event_name, created_at').eq('workspace_id', workspaceId).gte('created_at', startIso).lte('created_at', endIso)
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(from, to)),
  ]);
  if (pageViewsRes.error) throw new Error(`funnel_page_views_query_failed: ${pageViewsRes.error.message}`);
  if (eventsRes.error) throw new Error(`funnel_events_query_failed: ${eventsRes.error.message}`);

  // Of the part of the range both reads cover: a page without the event that
  // came before it would be a visit that never took that step.
  const covered = sincePartReadByAll(
    { truncated: pageViewsRes.truncated, firstAt: pageViewsRes.rows[0]?.viewed_at },
    { truncated: eventsRes.truncated, firstAt: eventsRes.rows[0]?.created_at },
  );
  type TimelineEntry = { type: 'pageview' | 'event'; value: string; at: string };
  const bySession = new Map<string, TimelineEntry[]>();
  for (const pv of pageViewsRes.rows) {
    if (!covered(pv.viewed_at)) continue;
    const list = bySession.get(pv.visitor_session_id) || [];
    list.push({ type: 'pageview', value: readablePath(pv.url), at: pv.viewed_at });
    bySession.set(pv.visitor_session_id, list);
  }
  for (const e of eventsRes.rows) {
    if (!e.visitor_session_id || !covered(e.created_at)) continue;
    const list = bySession.get(e.visitor_session_id) || [];
    list.push({ type: 'event', value: e.event_name, at: e.created_at });
    bySession.set(e.visitor_session_id, list);
  }
  for (const list of bySession.values()) list.sort((a, b) => (a.at < b.at ? -1 : 1));

  const stepMatchers = steps.map((step): ((entry: TimelineEntry) => boolean) => {
    const matches = step.type === 'event' ? (name: string) => name === step.eventName.trim() : pageStepMatcher(step);
    return (entry) => entry.type === step.type && matches(entry.value);
  });

  const stepSessionCounts: number[] = new Array(steps.length).fill(0);
  for (const timeline of bySession.values()) {
    let cursor = -1;
    let matchedThrough = 0;
    for (let i = 0; i < steps.length; i++) {
      const foundIndex = timeline.findIndex((entry, idx) => idx > cursor && stepMatchers[i](entry));
      if (foundIndex === -1) break;
      cursor = foundIndex;
      matchedThrough = i + 1;
    }
    for (let i = 0; i < matchedThrough; i++) stepSessionCounts[i] += 1;
  }

  const startCount = stepSessionCounts[0] || 0;
  const results: FunnelStepResult[] = steps.map((step, i) => ({
    label: step.label || (step.type === 'event' ? step.eventName : step.value),
    sessions: stepSessionCounts[i],
    conversionFromPrevious: i === 0 ? 100 : stepSessionCounts[i - 1] > 0 ? Math.round((stepSessionCounts[i] / stepSessionCounts[i - 1]) * 1000) / 10 : 0,
    conversionFromStart: startCount > 0 ? Math.round((stepSessionCounts[i] / startCount) * 1000) / 10 : 0,
  }));

  return { funnel, results, truncated: pageViewsRes.truncated || eventsRes.truncated };
}

import type { Request } from 'express';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { extractHostname, isOriginAllowed, normalizeDomain } from '../../utils/domain.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { canonicalWorkspaceId } from '../../lib/workspaceId.js';
import { getPlatformHosts, invalidatePlatformHosts, isPlatformHostIn } from '../platformHosts.js';

const CACHE_TTL = 60_000;
/** Negative (host → no workspace) answers expire faster: a customer that just
 *  added a domain must not wait a full TTL, and an attacker probing random
 *  hosts must not be able to pin long-lived entries. */
const NEGATIVE_CACHE_TTL = 15_000;
/** Origin rules built while the plan could not be read are asked again soon. */
const UNREADABLE_PLAN_TTL = 5_000;

/**
 * These two caches are keyed by request-derived values (hostname / workspace
 * id), so without a bound they grow with the number of DISTINCT hosts a
 * caller sends — including hosts an attacker can invent. Both are hard-capped
 * with a TTL sweep, then oldest-first eviction (Map preserves insertion
 * order).
 *
 * Invalidation is explicit-first, TTL-as-fallback:
 *  - a workspace's rules are dropped by id when its domains/widget settings
 *    change (`invalidateWorkspaceOriginCache`);
 *  - the exact host of an added/removed domain is dropped by key;
 *  - cached NEGATIVE host answers carry the domain-mutation generation, so a
 *    newly added domain (whose host may have been cached as "unknown", incl.
 *    subdomains we cannot enumerate) is re-resolved on the next request.
 *
 * Other backend processes receive the same primitives through the cache bus
 * (lib/cacheBus.ts scopes `origin:<workspace>` and `host:<domain>`).
 */
const CACHE_MAX_ENTRIES = 1000;

type HostEntry = { workspaceId: string | null; ts: number; gen: number };

const workspaceByHostCache = new Map<string, HostEntry>();
const originRulesCache = new Map<string, { domains: string[]; allowSubdomains: boolean; ts: number }>();

/** Bumped on every domain/allow-list mutation; invalidates cached negatives. */
let domainGeneration = 0;

function boundCache(cache: Map<string, { ts: number }>): void {
  if (cache.size <= CACHE_MAX_ENTRIES) return;
  const now = Date.now();
  for (const [key, value] of cache) {
    if (now - value.ts >= CACHE_TTL) cache.delete(key);
  }
  let excess = cache.size - CACHE_MAX_ENTRIES;
  if (excess <= 0) return;
  for (const key of cache.keys()) {
    if (excess-- <= 0) break;
    cache.delete(key);
  }
}

function isFresh(ts: number) {
  return Date.now() - ts < CACHE_TTL;
}

function isHostEntryFresh(entry: HostEntry): boolean {
  if (entry.workspaceId === null) {
    return entry.gen === domainGeneration && Date.now() - entry.ts < NEGATIVE_CACHE_TTL;
  }
  return isFresh(entry.ts);
}

/** Drop the cached origin rules of one workspace (domain/settings mutation). */
export function invalidateWorkspaceOriginCache(workspaceId: string): void {
  workspaceId = canonicalWorkspaceId(workspaceId) ?? workspaceId;
  originRulesCache.delete(workspaceId);
  domainGeneration += 1;
  // Its domains may make it, or stop it being, the platform's own workspace.
  invalidatePlatformHosts();
  for (const [host, entry] of workspaceByHostCache) {
    if (entry.workspaceId === workspaceId) workspaceByHostCache.delete(host);
  }
}

/** Drop the cached host → workspace answer for one exact domain. */
export function invalidateOriginHostCache(domain: string): void {
  const host = normalizeDomain(domain);
  if (host) workspaceByHostCache.delete(host);
  domainGeneration += 1;
}

/** Drop every cached origin decision. */
function clearAllOriginCaches(): void {
  workspaceByHostCache.clear();
  originRulesCache.clear();
  domainGeneration += 1;
  invalidatePlatformHosts();
}

/** Test-only: wipe every cached origin decision. */
export function __resetWidgetOriginCaches(): void {
  clearAllOriginCaches();
}

// The same primitives, applied when another backend process publishes the
// change (lib/cacheBus.ts). 'all' (key null) drops everything.
onInvalidate('origin', (workspaceId) => (workspaceId ? invalidateWorkspaceOriginCache(workspaceId) : clearAllOriginCaches()));
onInvalidate('host', (domain) => (domain ? invalidateOriginHostCache(domain) : clearAllOriginCaches()));

/**
 * Bounded list of hostname suffixes that could match a stored domain.
 * `store.eu.example.com` → ['store.eu.example.com','example.com','eu.example.com'].
 *
 * The list is capped so a pathological 100-label host cannot turn one request
 * into 100 index probes. The cap is applied FROM THE RIGHT: a registered
 * customer domain is always near the public suffix, so the apex-ward
 * candidates (`example.com`, `g.example.com`, …) are the ones that must never
 * be dropped. Previously the cap kept the most specific (leftmost) suffixes,
 * which meant a deeply nested host such as
 * `a.b.c.d.e.f.g.example.com` never probed the registered `example.com` and
 * silently failed to resolve. The exact host is always included as well, so
 * an exact match can never be lost either.
 */
const MAX_SUFFIX_LABELS = 6;

export function hostSuffixCandidates(host: string): string[] {
  const labels = host.split('.').filter(Boolean);
  if (labels.length < 2) return labels.length === 1 ? [host] : [];
  const out: string[] = [host];
  // Shortest (apex-ward) first: 2 labels, 3 labels, … up to MAX_SUFFIX_LABELS.
  for (let size = 2; size <= Math.min(MAX_SUFFIX_LABELS, labels.length); size += 1) {
    out.push(labels.slice(labels.length - size).join('.'));
  }
  return Array.from(new Set(out));
}



function uniqueStrings(values: Array<string | null | undefined>) {
  return Array.from(new Set(values.filter((value): value is string => !!value && value.trim().length > 0)));
}

export function getRequestOrigin(req: Request): string | null {
  const origin = req.headers.origin;
  return typeof origin === 'string' && origin.length > 0 ? origin : null;
}

export function getBootstrapOrigin(req: Request): string | null {
  const queryOrigin = typeof req.query.origin === 'string' ? req.query.origin : null;
  if (queryOrigin) return queryOrigin;

  const requestOrigin = getRequestOrigin(req);
  if (requestOrigin) return requestOrigin;

  const referer = req.headers.referer;
  return typeof referer === 'string' && referer.length > 0 ? referer : null;
}

export function getLoaderAssetBase(req: Request): string | null {
  if (typeof req.query.loader_origin === 'string') {
    return normalizeBaseUrl(req.query.loader_origin);
  }

  if (typeof req.query.asset_base === 'string') {
    return normalizeBaseUrl(req.query.asset_base);
  }

  return null;
}

/**
 * Is the immediate peer a proxy Express is configured to trust?
 * Mirrors Express' own `trust proxy fn` so we never honour
 * `X-Forwarded-Proto` / `X-Forwarded-Host` sent by a direct client.
 */
function isTrustedProxyHop(req: Request): boolean {
  try {
    const trust = req.app?.get('trust proxy fn');
    if (typeof trust !== 'function') return false;
    return !!trust(req.socket?.remoteAddress, 0);
  } catch {
    return false;
  }
}

export function getRequestBaseUrl(req: Request): string {
  const trusted = isTrustedProxyHop(req);

  const forwardedProto = trusted ? req.headers['x-forwarded-proto'] : undefined;
  const forwardedHost = trusted ? req.headers['x-forwarded-host'] : undefined;

  const proto =
    (Array.isArray(forwardedProto) ? forwardedProto[0] : forwardedProto?.split(',')[0])?.trim() ||
    req.protocol;
  const host =
    (Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost?.split(',')[0])?.trim() ||
    req.get('host') ||
    'localhost';

  return `${proto}://${host}`.replace(/\/$/, '');
}

export function normalizeBaseUrl(input: string | null | undefined): string | null {
  if (!input) return null;

  try {
    const url = new URL(input.trim());
    // A stored value that is no web address counts as none.
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return `${url.protocol}//${url.host}${url.pathname}`.replace(/\/$/, '');
  } catch {
    return null;
  }
}

export function resolveWidgetAssetBase(options: {
  widgetBaseUrl?: string | null;
  widgetLoaderBaseUrl?: string | null;
  widgetPublicBaseUrl?: string | null;
  assetBaseUrl?: string | null;
  loaderAssetBase?: string | null;
}) {
  return normalizeBaseUrl(options.widgetBaseUrl)
    || normalizeBaseUrl(options.widgetLoaderBaseUrl)
    || normalizeBaseUrl(options.widgetPublicBaseUrl)
    || normalizeBaseUrl(options.loaderAssetBase)
    || normalizeBaseUrl(options.assetBaseUrl)
    || null;
}

export function resolveWidgetApiBase(options: {
  widgetApiBaseUrl?: string | null;
  platformApiBaseUrl?: string | null;
  requestBaseUrl?: string | null;
  allowRequestFallback?: boolean;
}) {
  return normalizeBaseUrl(options.widgetApiBaseUrl)
    || normalizeBaseUrl(options.platformApiBaseUrl)
    || (options.allowRequestFallback ? normalizeBaseUrl(options.requestBaseUrl) : null)
    || null;
}

/**
 * Origin → workspace resolution.
 *
 * SCALE CONTRACT: the work done here is bounded by the LENGTH OF THE
 * REQUESTED HOSTNAME, never by the number of customer domains on the
 * platform. We generate at most `MAX_SUFFIX_CANDIDATES` normalized hostname
 * candidates and probe them with one indexed `IN (...)` query against
 * `workspace_domains.normalized_domain` (partial index on `verified`).
 * A full-table read (the previous behaviour) is never performed.
 */
export async function resolveWorkspaceIdFromOrigin(config: ServerConfig, origin: string | null): Promise<string | null> {
  if (!origin) return null;

  const originHost = extractHostname(origin);
  if (!originHost) return null;

  const normalizedHost = normalizeDomain(originHost);
  const cached = workspaceByHostCache.get(normalizedHost);
  if (cached && isHostEntryFresh(cached)) {
    return cached.workspaceId;
  }

  const rememberHost = (workspaceId: string | null) => {
    workspaceByHostCache.set(normalizedHost, { workspaceId, ts: Date.now(), gen: domainGeneration });
    boundCache(workspaceByHostCache);
    return workspaceId;
  };

  const candidates = hostSuffixCandidates(normalizedHost);
  if (!candidates.length) return rememberHost(null);

  const supabase = getServiceClient(config);
  const { data: domainRows, error } = await supabase
    .from('workspace_domains')
    .select('workspace_id, normalized_domain')
    .eq('verified', true)
    .in('normalized_domain', candidates);

  if (error) throw error;

  const allRows = ((domainRows || []) as Array<{ workspace_id: string; normalized_domain: string | null }>).map((row) => ({
    workspace_id: row.workspace_id as string,
    domain: String(row.normalized_domain || '').toLowerCase(),
  }));

  /**
   * PLATFORM HOSTS ARE THE PLATFORM'S (services/platformHosts.ts). A verified
   * row naming `api.<brand>`, `app.<brand>` or any other platform host counts
   * only for the platform's own workspace (found with the hosts, not from
   * this probe). Any other such row, however it was written (the signup
   * website trigger, a Super Admin edit, an import, SQL), is ignored, so it
   * can neither beat the platform's suffix match nor own a platform host on
   * its own. While no platform workspace is known (nothing configured, or
   * not read yet), nothing is ignored. (Read only when there is a row to
   * judge; the hosts are cached for a minute.)
   */
  if (!allRows.length) return rememberHost(null);
  const platform = await getPlatformHosts(config);
  const rows = platform.workspaceId
    ? allRows.filter((row) => row.workspace_id === platform.workspaceId || !isPlatformHostIn(platform, row.domain))
    : allRows;

  /**
   * AMBIGUITY IS FAIL-CLOSED. A verified domain may belong to exactly one
   * workspace (enforced by the partial unique index
   * `workspace_domains_verified_domain_uniq`). If the data ever violates that
   * invariant — legacy rows, a direct SQL insert, a race that slipped past
   * the index — we must NOT pick a row with `find(...)`: that would route a
   * visitor's origin to a nondeterministic tenant. We resolve to `null`
   * instead, which makes origin-only resolution deny. The explicit
   * `workspace_id + origin` widget flow is unaffected: it never calls this
   * function to choose the tenant, it only asks whether the origin is allowed
   * FOR THAT workspace.
   */
  const uniqueOwner = (matches: Array<{ workspace_id: string; domain: string }>): string | null => {
    const owners = new Set(matches.map((row) => row.workspace_id));
    if (owners.size === 1) return matches[0].workspace_id;
    console.warn(
      `[widget-origin] ambiguous domain ownership for "${normalizedHost}" (${owners.size} workspaces) — denying origin-only resolution`,
    );
    return null;
  };

  const exactMatches = rows.filter((row) => row.domain === normalizedHost);
  if (exactMatches.length) return rememberHost(uniqueOwner(exactMatches));

  const suffixMatches = rows.filter((row) => normalizedHost.endsWith(`.${row.domain}`));
  if (!suffixMatches.length) return rememberHost(null);

  // Subdomain matches only count when the owning workspace opted in.
  const workspaceIds = Array.from(new Set(suffixMatches.map((row) => row.workspace_id)));
  const { data: widgetRows, error: widgetError } = await supabase
    .from('widget_settings')
    .select('workspace_id, allow_subdomains')
    .in('workspace_id', workspaceIds);

  if (widgetError) throw widgetError;

  const allowSubdomainMap = new Map(
    ((widgetRows || []) as Array<{ workspace_id: string; allow_subdomains: boolean | null }>)
      .map((row) => [row.workspace_id as string, !!row.allow_subdomains]),
  );
  const eligible = suffixMatches.filter((row) => allowSubdomainMap.get(row.workspace_id));
  if (!eligible.length) return rememberHost(null);

  // Most specific registered suffix wins; ties across tenants are ambiguous.
  const longest = Math.max(...eligible.map((row) => row.domain.length));
  const winners = eligible.filter((row) => row.domain.length === longest);

  return rememberHost(uniqueOwner(winners));
}


export async function getWorkspaceOriginRules(config: ServerConfig, workspaceId: string) {
  // One entry per workspace whatever the spelling (lib/workspaceId.ts).
  workspaceId = canonicalWorkspaceId(workspaceId) ?? workspaceId;
  const cached = originRulesCache.get(workspaceId);
  if (cached && isFresh(cached.ts)) {
    return { domains: cached.domains, allowSubdomains: cached.allowSubdomains };
  }

  const supabase = getServiceClient(config);
  const [{ data: widgetData, error: widgetError }, { data: domainData, error: domainError }] = await Promise.all([
    supabase
      .from('widget_settings')
      .select('allowed_domains, allow_subdomains')
      .eq('workspace_id', workspaceId)
      .maybeSingle(),
    supabase
      .from('workspace_domains')
      .select('domain, verified')
      .eq('workspace_id', workspaceId)
      .eq('verified', true),
  ]);

  if (widgetError) throw widgetError;
  if (domainError) throw domainError;

  // Plan gate: when the plan does not include the embed domain allowlist the
  // workspace list is ignored entirely (the feature is off, not enforced).
  // Only a plan that was read can say so: while it cannot be, the stored list
  // stays in force, for seconds, and the plan is asked again.
  let allowlistGranted = true;
  let planUnreadable = false;
  try {
    const { resolveWidgetCapability } = await import('./entitlements.js');
    const granted = await resolveWidgetCapability(
      config, workspaceId, 'widget_domain_allowlist', () => { planUnreadable = true; },
    );
    allowlistGranted = granted || planUnreadable;
  } catch {
    planUnreadable = true;
  }

  // The allow-list is the one Widget → Domains shows. Only while it names a
  // site do the workspace's verified domains (Settings → Domains, e.g. the
  // site registered at signup) join it, as the tab lists them: an empty
  // list, or a plan without the allowlist, lets any site show the widget,
  // as the tab says, and a verified domain never restricts it unseen.
  const ownList = allowlistGranted
    ? uniqueStrings((widgetData?.allowed_domains as string[] | null) || [])
    : [];
  const domains = ownList.length
    ? uniqueStrings([
      ...ownList,
      ...(((domainData || []) as Array<{ domain: string | null }>).map((row) => row.domain)),
    ])
    : [];


  const result = {
    domains,
    allowSubdomains: allowlistGranted ? (widgetData?.allow_subdomains ?? false) : false,
  };


  originRulesCache.set(workspaceId, {
    ...result,
    ts: planUnreadable ? Date.now() - CACHE_TTL + UNREADABLE_PLAN_TTL : Date.now(),
  });
  boundCache(originRulesCache);
  return result;
}

export async function isWorkspaceOriginAllowed(config: ServerConfig, workspaceId: string, origin: string | null) {
  if (!origin) return true;

  const { domains, allowSubdomains } = await getWorkspaceOriginRules(config, workspaceId);
  return !domains.length || isOriginAllowed(origin, domains, allowSubdomains);
}
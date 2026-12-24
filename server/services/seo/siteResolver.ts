/**
 * SEO — workspace-site resolution.
 *
 * The ONLY authorization-relevant lookup in the whole SEO feature: given a
 * `workspaceId` (already proven to be one the caller belongs to, by
 * `authorizeWorkspaceAccess`) and a `siteId`, resolve the row in
 * `workspace_domains` — scoped by BOTH `id` AND `workspace_id` in the same
 * query, exactly like `loadDomainForWorkspace` in server/routes/workspaces.ts
 * — and build the canonical URL from the DB, never from client input.
 *
 * No domain-ownership verification is performed here (explicit V1 scope
 * decision): a site simply existing in the workspace is sufficient
 * authorization to crawl it. `verified`/`is_primary` are informational only.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { normalizeHost } from '../ai-agent/crawler/urlRules.js';

export type SiteResolutionErrorCode = 'site_not_found' | 'invalid_site_domain';

export class SiteResolutionError extends Error {
  code: SiteResolutionErrorCode;
  constructor(code: SiteResolutionErrorCode, message?: string) {
    super(message || code);
    this.code = code;
  }
}

export interface ResolvedSite {
  id: string;
  workspaceId: string;
  /** Raw value as stored in workspace_domains.domain — never used to build the crawl URL directly. */
  domain: string;
  /** Lowercased, www-stripped host — the crawl's authorization boundary (see isSameDomain). */
  canonicalHost: string;
  /** The ONLY URL the crawler is ever given. Always https, always server-derived. */
  canonicalUrl: string;
  verified: boolean;
  isPrimary: boolean;
}

/** Parses a free-text `workspace_domains.domain` value (may or may not carry a scheme/path) into a bare hostname. */
/** Longer than any real hostname/URL could legitimately be (DNS caps a hostname at 253 chars) — rejected before any parsing. */
const MAX_DOMAIN_INPUT_LEN = 2048;

export function extractHostname(input: string): string | null {
  const trimmed = (input || '').trim();
  if (!trimmed || trimmed.length > MAX_DOMAIN_INPUT_LEN) return null;
  const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const hostname = new URL(withScheme).hostname.toLowerCase();
    return hostname || null;
  } catch {
    return null;
  }
}

/**
 * Resolves and validates that `siteId` belongs to `workspaceId`, then derives
 * the canonical crawl URL. Throws `SiteResolutionError('site_not_found')` for
 * both "doesn't exist" and "belongs to a different workspace" — the caller
 * must never be able to distinguish the two.
 */
export async function resolveWorkspaceSite(
  config: ServerConfig,
  workspaceId: string,
  siteId: string,
): Promise<ResolvedSite> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_domains')
    .select('id, workspace_id, domain, verified, is_primary')
    .eq('id', siteId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new Error(`site_lookup_failed: ${error.message}`);
  if (!data) throw new SiteResolutionError('site_not_found');

  const row = data as { id: string; workspace_id: string; domain: string; verified: boolean; is_primary: boolean };
  const hostname = extractHostname(row.domain);
  if (!hostname) throw new SiteResolutionError('invalid_site_domain');
  const canonicalHost = normalizeHost(hostname);

  return {
    id: row.id,
    workspaceId: row.workspace_id,
    domain: row.domain,
    canonicalHost,
    canonicalUrl: `https://${canonicalHost}`,
    verified: !!row.verified,
    isPrimary: !!row.is_primary,
  };
}

/**
 * Parses and normalizes free-text user input (Site Explorer's domain search
 * box) into a canonical host + https URL. Unlike the crawler's target
 * resolution, this domain is NEVER fetched directly by our own servers — it
 * is only ever passed as a string to an external vendor API (DataForSEO), so
 * SSRF is not in scope here. Still rejects obviously-not-a-public-domain
 * input (no dot, bare IP literal, localhost) as basic hygiene.
 */
export function normalizeExplorerDomain(input: string): { canonicalHost: string; canonicalUrl: string } | null {
  const hostname = extractHostname(input);
  if (!hostname) return null;
  const canonicalHost = normalizeHost(hostname);
  if (!canonicalHost.includes('.')) return null;
  if (canonicalHost === 'localhost' || /^\d{1,3}(\.\d{1,3}){3}$/.test(canonicalHost)) return null;
  return { canonicalHost, canonicalUrl: `https://${canonicalHost}` };
}

export interface WorkspaceSiteSummary {
  id: string;
  domain: string;
  verified: boolean;
  is_primary: boolean;
  created_at: string;
}

const SITE_DATA_TABLES = ['seo_crawls', 'seo_backlink_scans', 'seo_keyword_research_runs', 'seo_tracked_keywords'];

/**
 * Which of these websites have SEO results of their own; they are deleted with
 * the website, so its removal names them. A failed read counts as "has some".
 */
export async function sitesWithSeoData(config: ServerConfig, siteIds: string[]): Promise<Set<string>> {
  const sb = getServiceClient(config);
  const found = new Set<string>();
  // One website after another: a long list takes no more than four connections.
  for (const id of siteIds) {
    const reads = await Promise.all(SITE_DATA_TABLES.map((table) => sb.from(table).select('id').eq('website_id', id).limit(1)));
    if (reads.some(({ data, error }) => !!error || (data ?? []).length > 0)) found.add(id);
  }
  return found;
}

export async function listWorkspaceSites(config: ServerConfig, workspaceId: string): Promise<WorkspaceSiteSummary[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_domains')
    .select('id, domain, verified, is_primary, created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: true });
  if (error) throw new Error(`list_sites_failed: ${error.message}`);
  return (data || []) as WorkspaceSiteSummary[];
}

/**
 * THE canonical SEO storage boundary.
 *
 * Every SEO write and every SEO read that concerns pages and links goes
 * through this module. Controllers, the rules engine, the performance auditor
 * and the report services must not query `seo_urls`, `seo_crawl_observations`,
 * `seo_crawl_url_membership`, `seo_link_edges`, `seo_pages` or `seo_links`
 * directly — the legacy fallback lives here and nowhere else.
 *
 * Write pipeline (authoritative, migration 174+):
 *   raw crawl result
 *     -> URL normalization (urlRules.canonicalize, upstream)
 *     -> canonical URL upsert            (seo_urls)
 *     -> deterministic observation hash   (urlRepository.computeObservationHash)
 *     -> classify vs previous effective observation
 *     -> full observation ONLY when the state changed
 *     -> compact crawl membership
 *     -> current-state pointer            (seo_urls.current_observation_id)
 *     -> canonical link edges             (seo_link_edges, one row per edge, reused)
 *     -> compact crawl summary            (seo_crawl_summaries)
 *
 * Legacy `seo_pages` / `seo_links` full writes are OFF by default. They can be
 * re-enabled for one release with SEO_LEGACY_WRITES=true purely as a rollback
 * lever; when enabled they duplicate storage, which is exactly what this model
 * removes. Nothing else in the codebase may write those two tables.
 */
import { createHash } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { keyPage } from '../../lib/pagedRows.js';
import { getServiceClient } from '../../supabase.js';
import { canonicalize } from '../ai-agent/crawler/urlRules.js';
import { mustSucceed, readByIds, readEveryRow } from './everyRow.js';
import { storable } from './storable.js';
import { recordObservation, type RecordObservationResult } from './urlRepository.js';

const CHUNK = 500;

async function normalizedUrls(sb: ReturnType<typeof getServiceClient>, urlIds: string[]): Promise<Map<string, string>> {
  const rows = await readByIds<{ id: string; normalized_url: string }>('seo_urls', urlIds,
    (chunk) => sb.from('seo_urls').select('id, normalized_url').in('id', chunk));
  return new Map(rows.map((row) => [row.id, row.normalized_url]));
}

/** Legacy duplicate writes are disabled unless explicitly switched back on. */
export function legacyWritesEnabled(): boolean {
  return process.env.SEO_LEGACY_WRITES === 'true';
}

export interface LinkEdgeInput {
  targetUrl: string;
  targetNormalizedUrl: string | null;
  isExternal: boolean;
  anchorText: string | null;
  rel: string | null;
}

export interface PersistPageArgs {
  config: ServerConfig;
  crawlId: string;
  workspaceId: string;
  siteId: string;
  normalizedUrl: string;
  finalUrl: string | null;
  /** Full legacy-shaped page record; stored verbatim as the observation payload. */
  page: Record<string, unknown>;
  links: LinkEdgeInput[];
}

export interface PersistPageResult extends RecordObservationResult {
  legacyPageId: string | null;
  linkEdgesWritten: number;
}

/** The unique index on the key takes no row over 2704 bytes. */
const EDGE_KEY_MAX = 2000;

/** What tells two links of a page apart: the target's address, or its hash when the address is longer than a key may be. */
function edgeKey(link: LinkEdgeInput): string {
  const target = link.targetNormalizedUrl || link.targetUrl;
  const key = Buffer.byteLength(target) <= EDGE_KEY_MAX ? target : `sha256:${createHash('sha256').update(target).digest('hex')}`;
  return `${link.isExternal ? 'e' : 'i'}|${key}`;
}

/**
 * Persists ONE crawled page: canonical identity, delta observation, membership,
 * current state and its outgoing link edges. Never requires a legacy page row.
 */
export async function persistPage(given: PersistPageArgs): Promise<PersistPageResult> {
  const args = { ...given, page: storable(given.page), links: storable(given.links) };
  const sb = getServiceClient(args.config);
  const observedAt = new Date().toISOString();

  const observation = await recordObservation({
    config: args.config,
    crawlId: args.crawlId,
    workspaceId: args.workspaceId,
    siteId: args.siteId,
    normalizedUrl: args.normalizedUrl,
    observedAt,
    payload: args.page,
    fields: {
      statusCode: (args.page.http_status as number | null) ?? null,
      title: (args.page.title as string | null) ?? null,
      metaDescription: (args.page.meta_description as string | null) ?? null,
      canonicalStatus: (args.page.canonical_status as string | null) ?? null,
      isIndexable: args.page.is_indexable !== false,
      internalLinksCount: (args.page.internal_links_count as number) ?? 0,
      externalLinksCount: (args.page.external_links_count as number) ?? 0,
      issueFlags: {
        fetchError: (args.page.fetch_error as string | null) ?? null,
        hasMixedContent: args.page.has_mixed_content === true,
        h1Count: (args.page.h1_count as number) ?? 0,
      },
    },
  });

  if (!observation) throw new Error('seo_canonical_write_failed: observation not recorded');

  const linkEdgesWritten = args.links.length
    ? await persistLinkEdges({
        config: args.config,
        crawlId: args.crawlId,
        workspaceId: args.workspaceId,
        siteId: args.siteId,
        sourceUrlId: observation.urlId,
        links: args.links,
        observedAt,
      })
    : 0;

  let legacyPageId: string | null = null;
  if (legacyWritesEnabled()) {
    const { data } = await sb
      .from('seo_pages')
      .upsert(
        {
          crawl_id: args.crawlId,
          workspace_id: args.workspaceId,
          url: args.normalizedUrl,
          normalized_url: args.normalizedUrl,
          final_url: args.finalUrl,
          ...args.page,
          // The legacy column has no "unknown".
          depth: args.page.depth ?? 0,
        },
        { onConflict: 'crawl_id,normalized_url' },
      )
      .select('id')
      .maybeSingle();
    legacyPageId = (data as { id: string } | null)?.id ?? null;
    if (legacyPageId && args.links.length) {
      const rows = args.links.map((l) => ({
        crawl_id: args.crawlId,
        workspace_id: args.workspaceId,
        source_page_id: legacyPageId,
        source_url_id: observation.urlId,
        target_url: l.targetUrl,
        target_normalized_url: l.targetNormalizedUrl,
        is_external: l.isExternal,
        anchor_text: l.anchorText,
        rel: l.rel,
      }));
      for (let i = 0; i < rows.length; i += CHUNK) await sb.from('seo_links').insert(rows.slice(i, i + CHUNK));
    }
  }

  return { ...observation, legacyPageId, linkEdgesWritten };
}

/**
 * Upserts the outgoing edge set of one source URL into the compact CURRENT
 * link graph. An unchanged crawl re-touches the same rows (last_seen_crawl_id)
 * instead of inserting a duplicate copy of the whole graph.
 */
export async function persistLinkEdges(args: {
  config: ServerConfig;
  crawlId: string;
  workspaceId: string;
  siteId: string;
  sourceUrlId: string;
  links: LinkEdgeInput[];
  observedAt?: string;
}): Promise<number> {
  const sb = getServiceClient(args.config);
  const seenAt = args.observedAt || new Date().toISOString();
  const byKey = new Map<string, LinkEdgeInput>();
  for (const link of args.links) byKey.set(edgeKey(link), link);

  const rows = Array.from(byKey.entries()).map(([key, link]) => ({
    workspace_id: args.workspaceId,
    site_id: args.siteId,
    source_url_id: args.sourceUrlId,
    target_key: key,
    target_url: link.targetUrl,
    target_normalized_url: link.targetNormalizedUrl,
    is_external: link.isExternal,
    anchor_text: link.anchorText,
    rel: link.rel,
    is_active: true,
    first_seen_crawl_id: args.crawlId,
    last_seen_crawl_id: args.crawlId,
    first_seen_at: seenAt,
    last_seen_at: seenAt,
  }));

  for (let i = 0; i < rows.length; i += CHUNK) {
    const chunk = rows.slice(i, i + CHUNK);
    const { error } = await sb
      .from('seo_link_edges')
      .upsert(chunk, { onConflict: 'workspace_id,site_id,source_url_id,target_key', ignoreDuplicates: false });
    if (error) throw new Error(`seo_link_edge_write_failed: ${error.message}`);
  }
  return rows.length;
}

/**
 * `fetch_error` of an address that answered with a redirect to a public page
 * of another site: a working link, only not one of this site's pages.
 */
export const REDIRECT_EXTERNAL = 'redirect_external';

/** Not opened because of the site's own rules or its scope, which says nothing against the link. */
const NOT_OPENED = new Set(['robots_blocked', REDIRECT_EXTERNAL]);

/** A link is broken when its target answered with an error, or could not be reached at all. */
export function isBrokenTarget(httpStatus: number | null, fetchError: string | null | undefined): boolean {
  if (httpStatus !== null) return httpStatus >= 400;
  return !NOT_OPENED.has(fetchError ?? '');
}

/** One URL a crawl visited, as a node of its link graph. */
interface CrawledUrl {
  urlId: string;
  httpStatus: number | null;
  isBroken: boolean;
  /** The visited URL this address redirects to, when it is another one. */
  landsOn: CrawledUrl | null;
  linksTo: CrawledUrl[];
  incoming: number;
}

/** Every URL visited by a crawl, by its normalized address. */
async function visitedUrls(sb: ReturnType<typeof getServiceClient>, crawlId: string): Promise<Map<string, CrawledUrl>> {
  type Visited = { url_id: string; status_code: number | null; effective_observation_id: string | null };
  const visited = await readEveryRow<Visited>('seo_crawl_url_membership', 'url_id', (after, size) => keyPage(sb
    .from('seo_crawl_url_membership')
    .select('url_id, status_code, effective_observation_id')
    .eq('crawl_id', crawlId)
    .neq('state', 'removed'), 'url_id', after, size));
  const urlById = await normalizedUrls(sb, visited.map((row) => row.url_id));

  type Answer = { id: string; fetch_error: string | null; final_url: string | null };
  const answers = await readByIds<Answer>('seo_crawl_observations',
    Array.from(new Set(visited.map((row) => row.effective_observation_id).filter((id): id is string => !!id))),
    (chunk) => sb.from('seo_crawl_observations').select('id, fetch_error:payload->>fetch_error, final_url:payload->>final_url').in('id', chunk));
  const answerById = new Map(answers.map((row) => [row.id, row]));

  const byAddress = new Map<string, CrawledUrl>();
  const redirects: { from: CrawledUrl; to: string }[] = [];
  for (const row of visited) {
    const address = urlById.get(row.url_id);
    if (!address) continue;
    const answer = row.effective_observation_id ? answerById.get(row.effective_observation_id) : undefined;
    const url: CrawledUrl = {
      urlId: row.url_id,
      httpStatus: row.status_code,
      isBroken: isBrokenTarget(row.status_code, answer?.fetch_error),
      landsOn: null,
      linksTo: [],
      incoming: 0,
    };
    byAddress.set(address, url);
    if (answer?.final_url) redirects.push({ from: url, to: answer.final_url });
  }
  for (const { from, to } of redirects) {
    const landing = byAddress.get(canonicalize(to).url ?? to);
    if (landing && landing !== from) from.landsOn = landing;
  }
  return byAddress;
}

/**
 * Clicks from the start page to every page its links lead to, each the fewest
 * possible. A page a redirect lands on is as far as the address redirecting.
 */
function clickDepths(start: CrawledUrl | undefined): Map<CrawledUrl, number> {
  const depths = new Map<CrawledUrl, number>();
  let level = start ? [start] : [];
  for (let depth = 0; level.length; depth++) {
    const next: CrawledUrl[] = [];
    // `level` grows while it is walked, by the pages redirects land on.
    for (const url of level) {
      if (depths.has(url)) continue;
      depths.set(url, depth);
      if (url.landsOn) level.push(url.landsOn);
      for (const linked of url.linksTo) if (!depths.has(linked)) next.push(linked);
    }
    level = next;
  }
  return depths;
}

/**
 * Post-crawl: resolve internal edge targets to canonical URL ids, mark broken
 * internal links and write each visited URL's incoming-link count and its
 * click distance from the start page onto its row of this crawl. Uses
 * canonical identities only — no legacy page rows involved.
 *
 * All links are read before any of them is written, page by page by id: an
 * updated row moves in the table, so a read by offset would skip some links
 * and count others twice. Links are then written per target, not one by one.
 */
export async function finalizeCanonicalLinkGraph(
  config: ServerConfig,
  args: { crawlId: string; workspaceId: string; siteId: string; startUrl: string },
): Promise<{ resolved: number; broken: number }> {
  const sb = getServiceClient(config);
  const visited = await visitedUrls(sb, args.crawlId);
  const byId = new Map(Array.from(visited.values(), (url) => [url.urlId, url]));

  type Edge = {
    id: string; source_url_id: string; target_normalized_url: string | null;
    target_url_id: string | null; http_status: number | null; is_broken: boolean;
  };
  const edges = await readEveryRow<Edge>('seo_link_edges', 'id', (after, size) => keyPage(sb
    .from('seo_link_edges')
    .select('id, source_url_id, target_normalized_url, target_url_id, http_status, is_broken')
    .eq('workspace_id', args.workspaceId)
    .eq('site_id', args.siteId)
    .eq('is_external', false)
    .eq('last_seen_crawl_id', args.crawlId), 'id', after, size));

  const edgeChanges = new GroupedPatches();
  let resolved = 0;
  let broken = 0;
  for (const edge of edges) {
    const target = edge.target_normalized_url ? visited.get(edge.target_normalized_url) : undefined;
    if (!target) {
      // Not visited this time (a limit was reached first), so this crawl has
      // no verdict on it: one from an earlier crawl does not stay.
      if (edge.is_broken) edgeChanges.add(edge.id, { http_status: null, is_broken: false });
      continue;
    }
    resolved++;
    if (target.isBroken) broken++;
    const source = byId.get(edge.source_url_id);
    source?.linksTo.push(target);
    // Links from other pages, to the address itself and to the page it
    // redirects to. A page's own link to itself leads nobody there.
    for (const url of [target, target.landsOn]) if (url && url !== source) url.incoming++;
    if (edge.target_url_id !== target.urlId || edge.http_status !== target.httpStatus || edge.is_broken !== target.isBroken) {
      edgeChanges.add(edge.id, { target_url_id: target.urlId, http_status: target.httpStatus, is_broken: target.isBroken });
    }
  }
  await edgeChanges.write((patch, ids) => sb.from('seo_link_edges').update(patch).in('id', ids));

  const depths = clickDepths(visited.get(canonicalize(args.startUrl).url ?? args.startUrl));
  const measures = new GroupedPatches();
  for (const url of visited.values()) {
    measures.add(url.urlId, { incoming_internal_links_count: url.incoming, depth: depths.get(url) ?? null });
  }
  await measures.write((patch, ids) => sb.from('seo_crawl_url_membership').update(patch).eq('crawl_id', args.crawlId).in('url_id', ids));

  return { resolved, broken };
}

/** Rows that get the same values, written together. */
class GroupedPatches {
  private readonly groups = new Map<string, { patch: Record<string, unknown>; ids: string[] }>();

  add(id: string, patch: Record<string, unknown>): void {
    const key = JSON.stringify(patch);
    const group = this.groups.get(key);
    if (group) group.ids.push(id);
    else this.groups.set(key, { patch, ids: [id] });
  }

  async write(update: (patch: Record<string, unknown>, ids: string[]) => PromiseLike<{ error: { message?: string } | null }>): Promise<void> {
    for (const { patch, ids } of this.groups.values()) {
      for (let i = 0; i < ids.length; i += CHUNK) {
        const { error } = await update(patch, ids.slice(i, i + CHUNK));
        if (error) throw new Error(`seo_link_graph_write_failed: ${error.message}`);
      }
    }
  }
}

export interface CanonicalPageRow {
  urlId: string;
  legacyPageId: string | null;
  url: string;
  normalizedUrl: string;
  changeType: string;
  page: Record<string, unknown>;
}

interface MembershipRow {
  url_id: string;
  state: string;
  effective_observation_id: string | null;
  status_code: number | null;
  observed_at: string;
  discovered_via: string | null;
  depth: number | null;
  response_time_ms: number | null;
  incoming_internal_links_count: number | null;
}

/**
 * What the crawl measured itself, over the stored content: an unchanged page
 * shares its content with an earlier crawl, never its measures. Rows older
 * than migration 399 carry none (`discovered_via` is NULL) and keep those
 * stored with the content.
 */
function crawlMeasures(m: MembershipRow): Record<string, unknown> {
  if (m.discovered_via === null || m.discovered_via === undefined) return {};
  return {
    discovered_via: m.discovered_via,
    depth: m.depth,
    response_time_ms: m.response_time_ms,
    incoming_internal_links_count: m.incoming_internal_links_count,
  };
}

/**
 * What holds for an address until its page says otherwise: one that gave no
 * page (an error, a file, a timeout) stores only what was seen of it. The
 * defaults `seo_pages` had, but for the scheme, which is the address's own.
 */
function untilRead(answeredAt: string): Record<string, unknown> {
  return { is_indexable: true, is_https: answeredAt.startsWith('https:') };
}

/**
 * Every URL observed in a crawl, in the order it was crawled, with its
 * EFFECTIVE (possibly reused) payload and this crawl's own measures.
 */
export async function getCrawlPages(config: ServerConfig, crawlId: string): Promise<CanonicalPageRow[]> {
  const sb = getServiceClient(config);
  const memberships = await readEveryRow<MembershipRow>('seo_crawl_url_membership', 'url_id', (after, size) => keyPage(sb
    .from('seo_crawl_url_membership')
    .select('url_id, state, effective_observation_id, status_code, observed_at, discovered_via, depth, response_time_ms, incoming_internal_links_count')
    .eq('crawl_id', crawlId), 'url_id', after, size));
  if (memberships.length === 0) return getLegacyCrawlPages(config, crawlId);
  memberships.sort((a, b) => (a.observed_at < b.observed_at ? -1 : a.observed_at > b.observed_at ? 1 : 0));

  const observations = await readByIds<{ id: string; payload: Record<string, unknown> | null }>('seo_crawl_observations',
    Array.from(new Set(memberships.map((m) => m.effective_observation_id).filter((id): id is string => !!id))),
    (chunk) => sb.from('seo_crawl_observations').select('id, payload').in('id', chunk));
  const payloadByObs = new Map(observations.map((row) => [row.id, row.payload || {}]));
  const urlById = await normalizedUrls(sb, memberships.map((m) => m.url_id));

  return memberships
    .filter((m) => m.state !== 'removed')
    .map((m) => {
      const normalizedUrl = urlById.get(m.url_id) || '';
      const payload = (m.effective_observation_id ? payloadByObs.get(m.effective_observation_id) : undefined) || {};
      return {
        urlId: m.url_id,
        legacyPageId: null,
        url: (payload.url as string) || normalizedUrl,
        normalizedUrl,
        changeType: m.state,
        page: {
          ...untilRead((payload.final_url as string) || normalizedUrl),
          ...payload,
          ...crawlMeasures(m),
          http_status: payload.http_status ?? m.status_code,
        },
      };
    });
}

/** Compatibility path: crawls recorded before the canonical cutover/backfill. */
async function getLegacyCrawlPages(config: ServerConfig, crawlId: string): Promise<CanonicalPageRow[]> {
  const sb = getServiceClient(config);
  const rows = await readEveryRow<Record<string, unknown> & { id: string }>('seo_pages', 'id', (after, size) => keyPage(
    sb.from('seo_pages').select('*').eq('crawl_id', crawlId), 'id', after, size));
  return rows.map((row) => ({
    urlId: '',
    legacyPageId: row.id,
    url: row.url as string,
    normalizedUrl: row.normalized_url as string,
    changeType: 'unchanged',
    page: row,
  }));
}

export interface CanonicalLinkRow {
  sourceUrl: string;
  targetUrl: string;
  targetNormalizedUrl: string | null;
  isExternal: boolean;
  isBroken: boolean;
  httpStatus: number | null;
  anchorText: string | null;
  rel: string | null;
}

/** The link graph as observed by one crawl, from the compact edge table. */
export async function getCrawlLinks(
  config: ServerConfig,
  args: { crawlId: string; workspaceId: string; siteId: string },
): Promise<CanonicalLinkRow[]> {
  const sb = getServiceClient(config);
  type Edge = {
    id: string; source_url_id: string; target_url: string; target_normalized_url: string | null;
    is_external: boolean; is_broken: boolean; http_status: number | null; anchor_text: string | null; rel: string | null;
  };
  const edges = await readEveryRow<Edge>('seo_link_edges', 'id', (after, size) => keyPage(sb
    .from('seo_link_edges')
    .select('id, source_url_id, target_url, target_normalized_url, is_external, is_broken, http_status, anchor_text, rel')
    .eq('workspace_id', args.workspaceId)
    .eq('site_id', args.siteId)
    .eq('last_seen_crawl_id', args.crawlId), 'id', after, size));
  if (edges.length === 0) return getLegacyCrawlLinks(config, args.crawlId);

  const urlById = await normalizedUrls(sb, Array.from(new Set(edges.map((e) => e.source_url_id))));

  return edges.map((e) => ({
    sourceUrl: urlById.get(e.source_url_id) || '',
    targetUrl: e.target_url,
    targetNormalizedUrl: e.target_normalized_url,
    isExternal: e.is_external,
    isBroken: e.is_broken,
    httpStatus: e.http_status,
    anchorText: e.anchor_text,
    rel: e.rel,
  }));
}

async function getLegacyCrawlLinks(config: ServerConfig, crawlId: string): Promise<CanonicalLinkRow[]> {
  const sb = getServiceClient(config);
  const rows = await readEveryRow<Record<string, unknown> & { id: string }>('seo_links', 'id', (after, size) => keyPage(sb
    .from('seo_links')
    .select('id, target_url, target_normalized_url, is_external, is_broken, http_status, anchor_text, rel, source_page:source_page_id(url)')
    .eq('crawl_id', crawlId), 'id', after, size));
  return rows.map((row) => ({
    sourceUrl: ((row.source_page as { url?: string } | null)?.url) || '',
    targetUrl: row.target_url as string,
    targetNormalizedUrl: (row.target_normalized_url as string | null) ?? null,
    isExternal: row.is_external === true,
    isBroken: row.is_broken === true,
    httpStatus: (row.http_status as number | null) ?? null,
    anchorText: (row.anchor_text as string | null) ?? null,
    rel: (row.rel as string | null) ?? null,
  }));
}

/** Compact per-crawl summary — survives detail pruning, powers history charts. */
export async function persistCrawlSummary(
  config: ServerConfig,
  args: {
    crawlId: string; workspaceId: string; siteId: string;
    urlsDiscovered: number; urlsCrawled: number; urlsFailed: number;
    internalLinks: number; externalLinks: number;
    issueCounts?: Record<string, unknown>; durationMs?: number | null;
  },
): Promise<void> {
  const sb = getServiceClient(config);
  const pages = await getCrawlPages(config, args.crawlId);

  const counts = { new: 0, changed: 0, unchanged: 0, removed: 0, restored: 0 } as Record<string, number>;
  const statusDistribution: Record<string, number> = {};
  let indexable = 0;
  let nonIndexable = 0;

  const memberships = await readEveryRow<{ url_id: string; state: string }>('seo_crawl_url_membership', 'url_id', (after, size) => keyPage(
    sb.from('seo_crawl_url_membership').select('url_id, state').eq('crawl_id', args.crawlId), 'url_id', after, size));
  for (const row of memberships) counts[row.state] = (counts[row.state] || 0) + 1;

  for (const page of pages) {
    const status = page.page.http_status as number | null;
    const bucket = status === null || status === undefined ? 'unknown' : `${Math.floor(status / 100)}xx`;
    statusDistribution[bucket] = (statusDistribution[bucket] || 0) + 1;
    if (page.page.is_indexable === false) nonIndexable++; else indexable++;
  }

  const { error } = await sb.from('seo_crawl_summaries').upsert(
    {
      crawl_id: args.crawlId,
      workspace_id: args.workspaceId,
      site_id: args.siteId,
      urls_discovered: args.urlsDiscovered,
      urls_crawled: args.urlsCrawled,
      urls_failed: args.urlsFailed,
      urls_new: counts.new || 0,
      urls_changed: counts.changed || 0,
      urls_unchanged: counts.unchanged || 0,
      urls_removed: counts.removed || 0,
      urls_restored: counts.restored || 0,
      internal_links: args.internalLinks,
      external_links: args.externalLinks,
      status_distribution: statusDistribution,
      indexability: { indexable, non_indexable: nonIndexable },
      issue_counts: args.issueCounts || {},
      duration_ms: args.durationMs ?? null,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'crawl_id' },
  );
  mustSucceed('seo_crawl_summaries', error);
}

export async function getCrawlSummary(config: ServerConfig, crawlId: string): Promise<Record<string, unknown> | null> {
  const sb = getServiceClient(config);
  const { data } = await sb.from('seo_crawl_summaries').select('*').eq('crawl_id', crawlId).maybeSingle();
  return (data as Record<string, unknown> | null) ?? null;
}

/** Canonical URL id for a URL already known to this site (no insert). */
export async function findUrlId(
  config: ServerConfig,
  args: { workspaceId: string; siteId: string; urlHash: string },
): Promise<string | null> {
  const sb = getServiceClient(config);
  const { data } = await sb
    .from('seo_urls')
    .select('id')
    .eq('workspace_id', args.workspaceId)
    .eq('site_id', args.siteId)
    .eq('url_hash', args.urlHash)
    .maybeSingle();
  return (data as { id: string } | null)?.id ?? null;
}

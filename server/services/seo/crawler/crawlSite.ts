/**
 * SEO crawl orchestrator — BFS over ONE registered site, same-domain only.
 *
 * Authorization boundary (defense in depth — the caller already resolved
 * `canonicalUrl`/`canonicalHost` server-side via siteResolver.ts, but this
 * function re-checks on every single URL before ever fetching it):
 *   - `isSameDomain(url, canonicalHost)` gates every page fetch AND every
 *     enqueue. `admin.example.com` is NOT the same host as `example.com`
 *     (see urlRules.ts's exact-host-after-www-strip semantics) — a
 *     registered root domain never authorizes crawling a subdomain.
 *   - External links (a different host entirely) are recorded into
 *     `seo_links` with `is_external = true` for reporting and are NEVER
 *     fetched.
 *   - Every fetch goes through `seoFetch`, which re-validates scheme/host/
 *     DNS/IP on every redirect hop (SSRF + DNS-rebinding protection) — see
 *     seoFetch.ts's header comment for the full guarantee list.
 *
 * One address, one page: an address that only redirects is kept as the
 * redirect it is, and the page it leads to is audited once, under its own
 * address, however many addresses lead there. `pagesCrawled` and the plan's
 * page limit count pages, not redirects.
 *
 * Limits (`SeoCrawlLimits`, plan-resolved, never trusted from the client)
 * bound pages, depth, wall-clock duration, per-response bytes, total bytes,
 * per-request timeout and inter-request delay — no single site can occupy a
 * worker indefinitely.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import type { SeoCrawlLimits } from '../limits.js';
import { isSafeOutboundUrl } from '../../../../shared/net/hostGuard.js';
import { seoFetch, type SeoFetchResult } from './seoFetch.js';
import { parseHtml } from './htmlParse.js';
import { locateSite, type RobotsInfo } from './robotsInfo.js';
import { discoverAndFetchSitemaps } from './sitemap.js';
import { getRobotsRules, isPathAllowedByRobots } from '../../ai-agent/crawler/robots.js';
import { canonicalize, isSameDomain, normalizeHost } from '../../ai-agent/crawler/urlRules.js';
import { heartbeatJob } from '../../jobs/queue.js';
import { persistPage, REDIRECT_EXTERNAL, type LinkEdgeInput } from '../canonicalRepository.js';
import { mustSucceed } from '../everyRow.js';
import { storable } from '../storable.js';

type DiscoveredVia = 'start' | 'link' | 'sitemap';

export interface CrawlSiteArgs {
  config: ServerConfig;
  crawlId: string;
  workspaceId: string;
  /** workspace_domains.id — the canonical site this crawl belongs to. Resolved
   *  from `seo_crawls` when the caller does not supply it. */
  websiteId?: string;
  canonicalUrl: string;
  userAgent: string;
  respectRobots: boolean;
  limits: SeoCrawlLimits;
  jobId: string;
  workerId: string;
}

/** The limit that left a part of the site unseen (`seo_crawls.truncated_by`), null when none did. */
export type TruncationReason = 'max_pages' | 'max_depth' | 'max_duration' | 'max_total_bytes' | 'max_sitemaps' | null;

export interface SitemapCoverage {
  sitemapCount: number;
  validSitemapCount: number;
  invalidSitemapCount: number;
  totalSitemapUrls: number;
  crawledButMissingFromSitemap: number;
  sitemapUrlsNotCrawled: number;
  /** Bounded sample of sitemap-declared URLs, persisted for the rules engine's sitemap-quality checks. */
  sampleUrls: string[];
}

const SITEMAP_SAMPLE_CAP = 5000;
/** Addresses a crawl remembers having had no room for; past this many, some surely stayed out. */
const LEFT_OUT_CAP = 10_000;
/** All the sitemaps of a crawl, whatever its plan: the addresses in them stay in memory until it ends. */
const SITEMAPS_MAX_BYTES = 50 * 1024 * 1024;

export interface CrawlSiteResult {
  pagesDiscovered: number;
  pagesCrawled: number;
  pagesFailed: number;
  /** Addresses that were not read as a page: closed by robots.txt, or only a redirect to one. */
  pagesSkipped: number;
  robotsSummary: RobotsInfo;
  sitemapSummary: SitemapCoverage;
  /** The address the visit began at: what clicks are counted from. */
  startUrl: string;
  /** Why the first address that gave no page gave none, null when all did. */
  firstFailure: string | null;
  cancelled: boolean;
  truncatedBy: TruncationReason;
  /** The normalized addresses of the pages read that no sitemap names. */
  missingFromSitemap: string[];
}

interface QueueItem {
  url: string;
  /** Links followed since the start page, or since the sitemap address the walk went on from. */
  level: number;
  discoveredVia: DiscoveredVia;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function crawlSite(args: CrawlSiteArgs): Promise<CrawlSiteResult> {
  const sb = getServiceClient(args.config);
  const limits = args.limits;
  const canonicalHost = normalizeHost(new URL(args.canonicalUrl).hostname);
  const siteId = args.websiteId || (await resolveWebsiteId(sb, args.crawlId));
  const startedAt = Date.now();
  const deadline = startedAt + limits.seo_max_duration_seconds * 1000;

  const { url: siteUrl, robots: robotsSummary } = await locateSite(args.canonicalUrl, args.userAgent);
  const robotsRules = args.respectRobots
    ? await getRobotsRules(siteUrl, args.userAgent)
    : { allow: [], disallow: [] };

  // Sitemaps get at most half of the crawl's time and bytes: whatever they are
  // like, there is room left to read pages.
  const found = await discoverAndFetchSitemaps({
    canonicalHost,
    canonicalUrl: siteUrl,
    userAgent: args.userAgent,
    robotsDeclaredSitemaps: robotsSummary.sitemaps,
    maxBytes: Math.min(SITEMAPS_MAX_BYTES, limits.seo_max_total_bytes / 2),
    deadline: (startedAt + deadline) / 2,
  });
  const sitemapResults = found.sitemaps;
  // What an earlier attempt at this crawl wrote is replaced, not added to.
  const { error: clearError } = await sb.from('seo_sitemaps').delete().eq('crawl_id', args.crawlId);
  if (clearError) throw new Error(`seo_sitemaps_clear_failed: ${clearError.message}`);
  if (sitemapResults.length) {
    const { error } = await sb.from('seo_sitemaps').insert(
      storable(sitemapResults.map((sm) => ({
        crawl_id: args.crawlId,
        workspace_id: args.workspaceId,
        url: sm.url,
        discovered_via: sm.discoveredVia,
        status: sm.status,
        http_status: sm.httpStatus,
        url_count: sm.urlCount,
        error_message: sm.errorMessage,
      }))),
    );
    mustSucceed('seo_sitemaps', error);
  }

  const sitemapUrls = new Set(sitemapResults.flatMap((sm) => sm.urls));

  const seen = new Set<string>();
  // Addresses of the site a limit left no room for, but for the ones robots.txt
  // closes: those would not have been read either. One that is visited after
  // all, because others turned out to be no pages, is taken out again.
  const leftOut = new Map<string, 'max_pages' | 'max_depth'>();
  const leaveOut = (url: string, limit: 'max_pages' | 'max_depth') => {
    if (!seen.has(url) && leftOut.size < LEFT_OUT_CAP && isOpenToCrawlers(url, robotsRules)) leftOut.set(url, limit);
  };
  /** True for the one that comes first: every address is visited once. */
  const claim = (url: string): boolean => {
    if (seen.has(url)) return false;
    seen.add(url);
    leftOut.delete(url);
    return true;
  };
  const queue: QueueItem[] = [];
  const rootUrl = canonicalize(siteUrl).url ?? siteUrl;
  claim(rootUrl);
  queue.push({ url: rootUrl, level: 0, discoveredVia: 'start' });

  // Seed additional sitemap-declared URLs so pages with no internal inlink
  // (orphans from a link-graph perspective) still get audited.
  const sitemapSeedBudget = Math.max(0, limits.seo_max_pages_per_crawl - queue.length);
  let seeded = 0;
  for (const u of sitemapUrls) {
    if (seeded >= sitemapSeedBudget) { leaveOut(u, 'max_pages'); continue; }
    if (!claim(u)) continue;
    queue.push({ url: u, level: 0, discoveredVia: 'sitemap' });
    seeded++;
  }

  // Clicks from the start page, as far as the walk knows them by now: what the
  // depth limit counts. A sitemap address has none until a page links to it,
  // and its links are followed from there meanwhile. The figure that is kept is
  // worked out on the finished link graph (finalizeCanonicalLinkGraph).
  const clicks = new Map<string, number>([[rootUrl, 0]]);

  const crawledNormalizedUrls = new Set<string>();
  let pagesCrawled = 0;
  let pagesFailed = 0;
  let pagesSkipped = 0;
  let totalBytes = found.bytesRead;
  let firstFailure: string | null = null;
  let cancelled = false;
  let truncatedBy: TruncationReason = found.truncatedBy;
  let progress = 0;

  while (queue.length && pagesCrawled < limits.seo_max_pages_per_crawl) {
    if (Date.now() > deadline) { truncatedBy = 'max_duration'; break; }
    if (totalBytes > limits.seo_max_total_bytes) { truncatedBy = 'max_total_bytes'; break; }

    // Against the pages found so far: a plan's number may be far above the
    // site's own. It does not go back when more are found.
    const total = Math.min(limits.seo_max_pages_per_crawl, pagesCrawled + queue.length);
    progress = Math.max(progress, Math.round((pagesCrawled / total) * 90));

    const hb = await heartbeatJob(args.config, {
      jobId: args.jobId,
      workerId: args.workerId,
      lockTtlSeconds: 120,
      progress,
      progressStage: `crawling:${pagesCrawled}/${total}`,
      status: 'processing',
      run: { table: 'seo_crawls', id: args.crawlId, figures: { pages_crawled: pagesCrawled, pages_discovered: seen.size } },
    });
    if (hb.cancelRequested) { cancelled = true; break; }
    // Another worker holds the job now (this one's lease lapsed): stop
    // crawling instead of fetching the rest of the site twice. The worker's
    // failure write is scoped to its lease, so it leaves that run alone.
    if (hb.leaseLost) throw new Error('lease_lost');

    const batchSize = Math.max(1, Math.min(limits.seo_crawl_concurrency, limits.seo_max_pages_per_crawl - pagesCrawled));
    const batch = queue.splice(0, batchSize);

    const outcomes = await Promise.all(batch.map((item) => processPage(args, item, clicks.get(item.url) ?? null, canonicalHost, robotsRules, siteId, claim)));

    for (let i = 0; i < outcomes.length; i++) {
      const outcome = outcomes[i];
      const item = batch[i];
      totalBytes += outcome.responseBytes;
      firstFailure ??= outcome.failure ?? null;
      const known = clicks.get(item.url);
      // The page a redirect leads to is as far as the address redirecting.
      if (known !== undefined && (clicks.get(outcome.normalizedUrl) ?? Infinity) > known) clicks.set(outcome.normalizedUrl, known);
      if (outcome.status === 'skipped') { pagesSkipped++; continue; }
      if (outcome.status === 'failed') { pagesFailed++; continue; }

      pagesCrawled++;
      crawledNormalizedUrls.add(outcome.normalizedUrl);
      if (outcome.normalizedUrl !== item.url) pagesSkipped++;

      if (known !== undefined) {
        for (const link of outcome.internalLinks) {
          if ((clicks.get(link) ?? Infinity) > known + 1) clicks.set(link, known + 1);
        }
      }
      const level = known ?? item.level;
      for (const link of outcome.internalLinks) {
        if (level >= limits.seo_max_depth) leaveOut(link, 'max_depth');
        else if (pagesCrawled + queue.length >= limits.seo_max_pages_per_crawl) leaveOut(link, 'max_pages');
        else if (claim(link)) queue.push({ url: link, level: level + 1, discoveredVia: 'link' });
      }
    }

    if (limits.seo_crawl_delay_ms > 0 && queue.length) await sleep(limits.seo_crawl_delay_ms);
  }

  // The plan's limits are named before the one of the sitemaps.
  if (!cancelled && (truncatedBy === null || truncatedBy === 'max_sitemaps')) {
    if (queue.length > 0 || [...leftOut.values()].includes('max_pages')) truncatedBy = 'max_pages';
    else if (leftOut.size > 0) truncatedBy = 'max_depth';
  }

  const validSitemaps = sitemapResults.filter((s) => s.status === 'valid');
  const missingFromSitemap = Array.from(crawledNormalizedUrls).filter((u) => !sitemapUrls.has(u));
  const sitemapSummary: SitemapCoverage = {
    sitemapCount: sitemapResults.length,
    validSitemapCount: validSitemaps.length,
    invalidSitemapCount: sitemapResults.length - validSitemaps.length,
    totalSitemapUrls: sitemapUrls.size,
    crawledButMissingFromSitemap: missingFromSitemap.length,
    sitemapUrlsNotCrawled: Array.from(sitemapUrls).filter((u) => !crawledNormalizedUrls.has(u)).length,
    sampleUrls: Array.from(sitemapUrls).slice(0, SITEMAP_SAMPLE_CAP),
  };

  return {
    pagesDiscovered: seen.size,
    pagesCrawled,
    pagesFailed,
    pagesSkipped,
    robotsSummary,
    sitemapSummary,
    missingFromSitemap,
    startUrl: rootUrl,
    firstFailure,
    cancelled,
    truncatedBy,
  };
}

/** True when the redirects end at a public page of another site (`seoFetch` never opens it). */
function redirectsToAnotherSite(res: SeoFetchResult, canonicalHost: string): boolean {
  if (res.error !== 'redirect_blocked' || !res.redirectChain.length || isSameDomain(res.finalUrl, canonicalHost)) return false;
  // The outbound check asks for https; a page served over http is a working link too.
  return isSafeOutboundUrl(res.finalUrl.replace(/^http:/i, 'https:'));
}

interface PageOutcome {
  status: 'crawled' | 'failed' | 'skipped';
  /** The address asked for, or the page's own when that one only redirects to it. */
  normalizedUrl: string;
  responseBytes: number;
  internalLinks: string[];
  /** Why there is no page, as the report keeps it (`fetch_error`). */
  failure?: string;
}

/** Whether a robots meta tag or header says it; `none` is short for both (`max-image-preview: none` is not that one). */
function robotsSay(value: string, directive: 'noindex' | 'nofollow'): boolean {
  return value.includes(directive) || /(?<!preview\s*:\s*)\bnone\b/.test(value);
}

/** A robots.txt rule is a prefix of the path and its query (`Disallow: /?s=`). */
function isOpenToCrawlers(address: string, rules: { allow: string[]; disallow: string[] }): boolean {
  let path = '/';
  try { const u = new URL(address); path = u.pathname + u.search; } catch { /* keep default */ }
  return isPathAllowedByRobots(path, rules);
}

async function processPage(
  args: CrawlSiteArgs,
  item: QueueItem,
  /** Clicks from the start page, null when no link has led here so far. */
  depth: number | null,
  canonicalHost: string,
  robotsRules: { allow: string[]; disallow: string[] },
  siteId: string | null,
  /** Takes an address for this visit; false when it is another one's already. */
  claim: (url: string) => boolean,
): Promise<PageOutcome> {
  const limits = args.limits;
  const normalizedForDefense = canonicalize(item.url);
  const url = normalizedForDefense.ok && normalizedForDefense.url ? normalizedForDefense.url : item.url;

  // Defense in depth: re-check same-domain even though callers only ever
  // enqueue same-domain URLs.
  if (!isSameDomain(url, canonicalHost)) {
    return { status: 'skipped', normalizedUrl: url, responseBytes: 0, internalLinks: [] };
  }

  /** Records an address robots.txt closes to crawlers; false when it is open. */
  const closed = async (address: string): Promise<boolean> => {
    if (isOpenToCrawlers(address, robotsRules)) return false;
    await persist(args, address, address, { discovered_via: item.discoveredVia, depth, fetch_error: 'robots_blocked', is_indexable: false }, siteId, []);
    return true;
  };
  if (await closed(url)) return { status: 'skipped', normalizedUrl: url, responseBytes: 0, internalLinks: [], failure: 'robots_blocked' };

  const res = await seoFetch(url, {
    userAgent: args.userAgent,
    timeoutMs: limits.seo_request_timeout_ms,
    maxBytes: limits.seo_max_response_bytes,
    isUrlAllowed: (candidate) => isSameDomain(candidate, canonicalHost),
  });

  const xRobotsTag = (res.headers?.['x-robots-tag'] || '').toLowerCase();

  if (!res.ok || !res.html) {
    const failure = redirectsToAnotherSite(res, canonicalHost) ? REDIRECT_EXTERNAL : res.error || 'fetch_failed';
    await persist(args, url, res.finalUrl || url, {
      discovered_via: item.discoveredVia,
      depth,
      // A file (a PDF) is indexed too, unless its header says not to.
      is_indexable: !robotsSay(xRobotsTag, 'noindex'),
      http_status: res.status ?? null,
      response_time_ms: res.responseTimeMs,
      redirect_chain: res.redirectChain,
      fetch_error: failure,
    }, siteId, []);
    return { status: 'failed', normalizedUrl: url, responseBytes: res.contentLength || 0, internalLinks: [], failure };
  }

  // Where the redirects led, when that is another address of the site and not
  // the same one written differently (a slash at the end, a tracking code).
  const landing = res.redirectChain.length ? canonicalize(res.finalUrl).url ?? url : url;
  if (landing !== url) {
    await persist(args, url, res.finalUrl, {
      discovered_via: item.discoveredVia,
      depth,
      http_status: res.redirectChain[0].status,
      response_time_ms: res.responseTimeMs,
      redirect_chain: res.redirectChain,
    }, siteId, []);
    const elsewhere = { status: 'skipped' as const, normalizedUrl: landing, responseBytes: res.contentLength || 0, internalLinks: [] };
    if (!claim(landing)) return elsewhere;
    if (await closed(landing)) return { ...elsewhere, failure: 'robots_blocked' };
  }

  const parsed = parseHtml(res.html, res.finalUrl || url);
  const isHttps = new URL(res.finalUrl || url).protocol === 'https:';
  const hasMixedContent = isHttps && parsed.loadsOverHttp;
  const robotsValues = `${(parsed.metaRobots || '').toLowerCase()}, ${xRobotsTag}`;
  const isNoindex = robotsSay(robotsValues, 'noindex');
  const isNofollow = robotsSay(robotsValues, 'nofollow');

  let canonicalStatus: 'missing' | 'self' | 'points_elsewhere' | 'invalid' = 'missing';
  if (parsed.canonicalUrl) {
    const canon = canonicalize(parsed.canonicalUrl);
    if (!canon.ok || !canon.url) canonicalStatus = 'invalid';
    else canonicalStatus = canon.url === landing ? 'self' : 'points_elsewhere';
  }

  const internalLinks: string[] = [];
  const linkRows: LinkEdgeInput[] = [];
  const seenTargets = new Set<string>();
  for (const link of parsed.links) {
    const c = canonicalize(link.href);
    if (!c.ok || !c.url) continue;
    const isExternal = !isSameDomain(c.url, canonicalHost);
    const dedupeKey = `${c.url}|${isExternal}`;
    if (seenTargets.has(dedupeKey)) continue;
    seenTargets.add(dedupeKey);
    if (!isExternal) internalLinks.push(c.url);
    linkRows.push({
      targetUrl: link.href,
      targetNormalizedUrl: c.url,
      isExternal,
      anchorText: link.anchorText || null,
      rel: link.rel,
    });
  }

  await persist(args, landing, res.finalUrl || url, {
    discovered_via: item.discoveredVia,
    depth,
    http_status: res.status ?? null,
    content_type: res.contentType || null,
    // The redirects, and the time they took, are the other address's.
    response_time_ms: landing === url ? res.responseTimeMs : res.lastHopMs ?? res.responseTimeMs,
    response_bytes: res.contentLength || null,
    redirect_chain: landing === url ? res.redirectChain : [],
    title: parsed.title,
    title_length: parsed.title?.length ?? null,
    meta_description: parsed.metaDescription,
    meta_description_length: parsed.metaDescription?.length ?? null,
    canonical_url: parsed.canonicalUrl,
    canonical_status: canonicalStatus,
    meta_robots: parsed.metaRobots,
    is_indexable: !isNoindex,
    is_nofollow: isNofollow,
    h1: parsed.h1,
    h1_count: parsed.h1Count,
    h2_count: parsed.h2Count,
    lang: parsed.lang,
    charset: parsed.charset,
    word_count: parsed.wordCount,
    internal_links_count: linkRows.filter((l) => !l.isExternal).length,
    external_links_count: linkRows.filter((l) => l.isExternal).length,
    images_count: parsed.images.length,
    images_missing_alt_count: parsed.images.filter((i) => !i.hasAlt).length,
    has_open_graph: parsed.hasOpenGraph,
    has_twitter_card: parsed.hasTwitterCard,
    has_structured_data: parsed.structuredData.has,
    structured_data_types: parsed.structuredData.types,
    structured_data_errors: parsed.structuredData.errors,
    html_size_bytes: res.contentLength ?? parsed.htmlSizeBytes,
    is_https: isHttps,
    has_mixed_content: hasMixedContent,
    crawled_at: new Date().toISOString(),
  }, siteId, linkRows);

  return { status: 'crawled', normalizedUrl: landing, responseBytes: res.contentLength || 0, internalLinks };
}

/**
 * The ONE crawl write. Canonical storage is authoritative: the canonical URL,
 * its delta observation, the crawl membership, the current-state pointer and
 * the compact link edges are all written by canonicalRepository.persistPage.
 * No legacy `seo_pages` row is required for any of it.
 */
async function persist(
  args: CrawlSiteArgs,
  url: string,
  finalUrl: string,
  patch: Record<string, unknown>,
  siteId: string | null,
  links: LinkEdgeInput[],
): Promise<void> {
  if (!siteId) throw new Error('seo_crawl_site_unresolved');
  await persistPage({
    config: args.config,
    crawlId: args.crawlId,
    workspaceId: args.workspaceId,
    siteId,
    normalizedUrl: url,
    finalUrl: finalUrl !== url ? finalUrl : null,
    page: { url, normalized_url: url, final_url: finalUrl !== url ? finalUrl : null, ...patch },
    links,
  });
}

async function resolveWebsiteId(sb: ReturnType<typeof getServiceClient>, crawlId: string): Promise<string | null> {
  const { data } = await sb.from('seo_crawls').select('website_id').eq('id', crawlId).maybeSingle();
  return (data as { website_id: string } | null)?.website_id ?? null;
}

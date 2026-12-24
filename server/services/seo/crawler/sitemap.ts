/**
 * Sitemap discovery + validation for the SEO audit.
 *
 * Sources checked: robots.txt `Sitemap:` declarations, and, when none of them
 * can be read, the conventional `/sitemap.xml`. That address is a guess: the
 * site never announced it, so it is only reported when a sitemap is there. A
 * site with neither has no sitemap (an empty list). Sitemap-index files are
 * followed one level (a sitemap index pointing at further sitemap indexes is
 * not chased, to bound worst-case fetch count). Every sitemap fetch goes through the same
 * hardened `seoFetch` transport and is restricted to the crawl's own host —
 * a sitemap declaring URLs on a different domain does not authorize fetching
 * that domain's sitemap. A sitemap may be a gzip file (`sitemap.xml.gz`).
 *
 * Sitemaps are read inside the crawl's limits: the caller gives them a part of
 * its bytes and time, and says why the crawl is not whole when that part ran
 * out. A sitemap this crawl had no room for is not reported as broken. Only
 * the addresses of a sitemap are kept, never its text.
 */
import { seoFetch } from './seoFetch.js';
import { decodeEntities, removeComments } from '../../../../shared/markupScan.js';
import { canonicalize, isSameDomain } from '../../ai-agent/crawler/urlRules.js';

export type SitemapDiscoveredVia = 'robots' | 'default_path' | 'sitemap_index';
export type SitemapStatus = 'valid' | 'invalid' | 'unreachable';

export interface SitemapResult {
  url: string;
  discoveredVia: SitemapDiscoveredVia;
  status: SitemapStatus;
  httpStatus: number | null;
  /** Addresses it lists, whatever they are. */
  urlCount: number;
  errorMessage: string | null;
  /** The pages of this site among them, canonical. */
  urls: string[];
}

const MAX_SITEMAPS = 20;
/** Addresses read from one sitemap, or from one sitemap index. */
const MAX_URLS_PER_SITEMAP = 20_000;
const SITEMAP_TIMEOUT_MS = 15_000;
const SITEMAP_MAX_BYTES = 20 * 1024 * 1024;

/**
 * The addresses of a sitemap, the first `limit` of them, their entities
 * decoded, or as they stand in a CDATA section. The pattern takes everything
 * up to the next "<" and the white space is trimmed here: a `<loc>` that is
 * never closed is read once.
 */
export function extractLocs(xml: string, limit: number = MAX_URLS_PER_SITEMAP): string[] {
  const out: string[] = [];
  for (const [, plain, section] of removeComments(xml).matchAll(/<loc>([^<]*)(?:<!\[CDATA\[([^<]*))?<\/loc>/gi)) {
    const loc = (section === undefined ? decodeEntities(plain) : section.split(']]>')[0]).trim();
    if (loc) out.push(loc);
    if (out.length === limit) break;
  }
  return out;
}

function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex\b/i.test(xml);
}

export interface DiscoverSitemapsArgs {
  canonicalHost: string;
  canonicalUrl: string;
  userAgent: string;
  robotsDeclaredSitemaps: string[];
  /** Bytes all sitemaps together may take. */
  maxBytes: number;
  /** When the last of them has to be read (ms since the epoch). */
  deadline: number;
}

export interface DiscoveredSitemaps {
  sitemaps: SitemapResult[];
  bytesRead: number;
  /** The limit that left sitemaps, or addresses of one, unread, null when none did. */
  truncatedBy: 'max_duration' | 'max_total_bytes' | 'max_sitemaps' | null;
}

export async function discoverAndFetchSitemaps(args: DiscoverSitemapsArgs): Promise<DiscoveredSitemaps> {
  const root = new URL(args.canonicalUrl);
  const candidates: { url: string; via: SitemapDiscoveredVia }[] = [];
  const seen = new Set<string>();

  const pushCandidate = (raw: string, via: SitemapDiscoveredVia) => {
    let abs: string;
    try { abs = new URL(raw, root).toString(); } catch { return; }
    if (!isSameDomain(abs, args.canonicalHost)) return;
    if (seen.has(abs)) return;
    seen.add(abs);
    candidates.push({ url: abs, via });
  };

  for (const s of args.robotsDeclaredSitemaps) pushCandidate(s, 'robots');

  const found: DiscoveredSitemaps = { sitemaps: [], bytesRead: 0, truncatedBy: null };
  const asked = new Set<string>();
  let fetchCount = 0;
  // More sitemaps, or more addresses in one, than are read. The others are
  // read all the same, so it is said at the end.
  let more = false;

  /** Reads one sitemap, then the ones it names when it is an index. */
  const visit = async (url: string, via: SitemapDiscoveredVia, out: SitemapResult[]): Promise<void> => {
    if (found.truncatedBy) return;
    if (fetchCount >= MAX_SITEMAPS) {
      if (via !== 'default_path' && !asked.has(url)) more = true;
      return;
    }
    fetchCount++;
    asked.add(url);
    const read = await readSitemap(url, via, args, found);
    if (!read) return;
    if (read.more) more = true;
    out.push(read.sitemap);
    for (const child of read.children) await visit(child, 'sitemap_index', out);
  };

  for (const candidate of candidates) await visit(candidate.url, candidate.via, found.sitemaps);

  const guess = `${root.origin}/sitemap.xml`;
  if (!found.sitemaps.some((s) => s.status === 'valid') && !seen.has(guess)) {
    const guessed: SitemapResult[] = [];
    await visit(guess, 'default_path', guessed);
    if (guessed[0]?.status === 'valid') found.sitemaps.push(...guessed);
  }

  if (more) found.truncatedBy ??= 'max_sitemaps';
  return found;
}

/**
 * One sitemap and, of an index, the addresses of the sitemaps it names; `more`
 * when it holds addresses past the ones that are read. Null when it did not
 * fit in what was left of the crawl's bytes or time, which `found` then says.
 * Every address returned is a string of its own, so the file is let go of here.
 */
async function readSitemap(
  url: string,
  via: SitemapDiscoveredVia,
  args: DiscoverSitemapsArgs,
  found: DiscoveredSitemaps,
): Promise<{ sitemap: SitemapResult; children: string[]; more?: boolean } | null> {
  const timeoutMs = Math.min(SITEMAP_TIMEOUT_MS, args.deadline - Date.now());
  const maxBytes = Math.min(SITEMAP_MAX_BYTES, Math.floor(args.maxBytes - found.bytesRead));
  if (timeoutMs <= 0) { found.truncatedBy = 'max_duration'; return null; }
  if (maxBytes <= 0) { found.truncatedBy = 'max_total_bytes'; return null; }

  const res = await seoFetch(url, {
    userAgent: args.userAgent,
    timeoutMs,
    maxBytes,
    isUrlAllowed: (candidate) => isSameDomain(candidate, args.canonicalHost),
    accept: 'application/xml, text/xml, */*;q=0.1',
    isContentTypeAllowed: () => true,
    gunzip: true,
  });
  found.bytesRead += res.contentLength ?? 0;

  if (res.error === 'timeout' && timeoutMs < SITEMAP_TIMEOUT_MS) { found.truncatedBy = 'max_duration'; return null; }
  if (res.error === 'page_too_large' && maxBytes < SITEMAP_MAX_BYTES) { found.truncatedBy = 'max_total_bytes'; return null; }

  const sitemap: SitemapResult = {
    url, discoveredVia: via, status: 'unreachable',
    httpStatus: res.status ?? null, urlCount: 0, errorMessage: res.error ?? 'fetch_failed', urls: [],
  };
  if (!res.ok || !res.html) return { sitemap, children: [] };

  const isIndex = isSitemapIndex(res.html);
  if (!isIndex && !/<urlset\b/i.test(res.html)) {
    return { sitemap: { ...sitemap, status: 'invalid', errorMessage: 'not_a_sitemap' }, children: [] };
  }

  const locs = extractLocs(res.html, MAX_URLS_PER_SITEMAP + 1);
  const more = locs.length > MAX_URLS_PER_SITEMAP;
  if (more) locs.pop();
  if (isIndex) {
    const children = locs.filter((loc) => isSameDomain(loc, args.canonicalHost)).map((loc) => new URL(loc).toString());
    return { sitemap: { ...sitemap, status: 'valid', errorMessage: null, urlCount: children.length }, children, more };
  }
  const urls: string[] = [];
  for (const loc of locs) {
    const page = canonicalize(loc);
    if (page.ok && page.url && isSameDomain(page.url, args.canonicalHost)) urls.push(page.url);
  }
  return { sitemap: { ...sitemap, status: 'valid', errorMessage: null, urlCount: locs.length, urls }, children: [], more };
}

import type { IssueCategory, IssueSeverity } from './policy.js';

/** The subset of a `seo_pages` row every rule function needs. Pure — no DB access — so rules are unit-testable with plain fixtures. */
export interface SeoPageForRules {
  id: string;
  url: string;
  normalizedUrl: string;
  httpStatus: number | null;
  redirectChain: Array<{ url: string; status: number }>;
  title: string | null;
  titleLength: number | null;
  metaDescription: string | null;
  metaDescriptionLength: number | null;
  canonicalUrl: string | null;
  canonicalStatus: 'missing' | 'self' | 'points_elsewhere' | 'invalid' | null;
  metaRobots: string | null;
  isIndexable: boolean;
  h1: string | null;
  h1Count: number;
  h2Count: number;
  lang: string | null;
  wordCount: number;
  imagesCount: number;
  imagesMissingAltCount: number;
  hasStructuredData: boolean;
  structuredDataErrors: string[];
  hasOpenGraph: boolean;
  hasTwitterCard: boolean;
  isHttps: boolean;
  hasMixedContent: boolean;
  isNofollow: boolean;
  discoveredVia: 'start' | 'link' | 'sitemap' | 'redirect';
  /** Clicks from the start page (0: that page, or the one it redirects to); null when no link leads here. */
  depth: number | null;
  /** Links other pages have to this one; null when the crawl never counted them. */
  incomingInternalLinksCount: number | null;
  fetchError: string | null;
  responseTimeMs: number | null;
}

export interface SeoLinkForRules {
  sourceUrl: string;
  targetUrl: string;
  /** The address the crawl visits the target under (`SeoPageForRules.normalizedUrl`). */
  targetNormalizedUrl: string | null;
  isExternal: boolean;
  isBroken: boolean;
  httpStatus: number | null;
}

export interface SeoSitemapForRules {
  url: string;
  status: 'valid' | 'invalid' | 'unreachable';
  errorMessage: string | null;
}

export interface RawIssue {
  issueType: string;
  category: IssueCategory;
  severity: IssueSeverity;
  title: string;
  description: string;
  recommendation: string;
  affectedUrls: string[];
}

export interface RuleContext {
  pages: SeoPageForRules[];
  links: SeoLinkForRules[];
  sitemaps: SeoSitemapForRules[];
  /** Sitemap-declared URLs that were also crawled in this run (bounded sample; see crawlSite.ts). */
  sitemapUrls: string[];
  /** The pages read (their normalized addresses) that no sitemap names. */
  crawledButMissingFromSitemap: string[];
  sitemapUrlsNotCrawledCount: number;
}

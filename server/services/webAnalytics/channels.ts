/**
 * Traffic-source channel classification — a pure function over data already
 * captured at session creation (referrer, utm_source, utm_medium). No new
 * tracking, no vendor call: this is the same heuristic every analytics tool
 * (GA4, Plausible, Fathom) uses to turn a raw referrer + UTM pair into a
 * human channel name.
 */

export type Channel =
  | 'direct' | 'organic_search' | 'paid_search' | 'organic_social'
  | 'paid_social' | 'email' | 'referral' | 'other';

/** Sites that count with all their subdomains. */
const SEARCH_DOMAINS = ['bing.com', 'duckduckgo.com', 'baidu.com', 'ecosia.org', 'startpage.com', 'ask.com'];

/**
 * The engines with a domain per country, and only the hosts that search
 * there: their mail, documents, accounts and assistants are other services.
 */
const COUNTRY_TLD = '(?:[a-z]{2,3}|com?\\.[a-z]{2})';
const SEARCH_HOSTS = [
  new RegExp(`^(?:(?:m|images|news|encrypted|scholar)\\.)?google\\.${COUNTRY_TLD}$`),
  new RegExp(`^(?:(?:[a-z-]+\\.)?search\\.)?yahoo\\.${COUNTRY_TLD}$`),
  new RegExp(`^(?:(?:m|images|news)\\.)?yandex\\.${COUNTRY_TLD}$`),
  /^ya\.ru$/,
  // Google's search box on Android (android-app://<package>/).
  /^com\.google\.android\.googlequicksearchbox$/,
];

const SOCIAL_DOMAINS = [
  'facebook.com', 'fb.com', 'instagram.com', 'twitter.com', 'x.com', 't.co',
  'linkedin.com', 'reddit.com', 'tiktok.com', 'youtube.com',
  'snapchat.com', 'telegram.org', 't.me', 'whatsapp.com',
];
const SOCIAL_HOSTS = [new RegExp(`(?:^|\\.)pinterest\\.${COUNTRY_TLD}$`)];

/** The names those networks go by in utm_source, alone or first in a longer one ("facebook_ads"). */
const SOCIAL_SOURCE_NAMES = new Set([
  'facebook', 'fb', 'meta', 'instagram', 'insta', 'ig', 'twitter', 'x', 'linkedin', 'pinterest',
  'reddit', 'tiktok', 'youtube', 'snapchat', 'telegram', 'whatsapp',
]);

function hostnameOf(url: string | null | undefined): string | null {
  if (!url) return null;
  try {
    const withScheme = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(url) ? url : `https://${url}`;
    return new URL(withScheme).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** A host is a site's own when it is the domain or one of its subdomains, never when it only contains the name. */
function belongsTo(host: string, domains: string[], hosts: RegExp[]): boolean {
  return domains.some((d) => host === d || host.endsWith(`.${d}`)) || hosts.some((re) => re.test(host));
}

const isSearchHost = (host: string) => belongsTo(host, SEARCH_DOMAINS, SEARCH_HOSTS);
const isSocialHost = (host: string) => belongsTo(host, SOCIAL_DOMAINS, SOCIAL_HOSTS);

/** utm_source is free text: a network's name ("facebook", "ig_story") or its address ("m.facebook.com"). */
function isSocialSource(source: string): boolean {
  if (SOCIAL_SOURCE_NAMES.has(source.split(/[^a-z0-9]+/)[0])) return true;
  const host = hostnameOf(source);
  return !!host && isSocialHost(host);
}

/**
 * The referrer as a source: none when it is one of the workspace's own sites
 * (or their subdomains). A visitor back after 30 idle minutes starts another
 * session from a page of the site, which is not where they came from.
 */
export function externalReferrer(referrer: string | null, ownDomains: string[]): string | null {
  const host = hostnameOf(referrer);
  return host && belongsTo(host, ownDomains, []) ? null : referrer;
}

export function classifyChannel(input: { referrer: string | null; utmSource: string | null; utmMedium: string | null }): Channel {
  const medium = (input.utmMedium || '').toLowerCase().trim();
  const source = (input.utmSource || '').toLowerCase().trim();

  if (medium === 'email' || medium === 'newsletter') return 'email';
  if (/^(?:paid[\s_-]*social|social[\s_-]*paid)$/.test(medium)) return 'paid_social';
  if (medium === 'cpc' || medium === 'ppc' || medium.startsWith('paid')) {
    return isSocialSource(source) ? 'paid_social' : 'paid_search';
  }
  if (medium === 'social') return 'organic_social';

  const referrerHost = hostnameOf(input.referrer);
  if (!referrerHost) return input.utmSource ? 'referral' : 'direct';
  if (isSearchHost(referrerHost)) return 'organic_search';
  if (isSocialHost(referrerHost)) return 'organic_social';
  return 'referral';
}

export function referrerDomain(referrer: string | null | undefined): string {
  return hostnameOf(referrer) || '(direct)';
}

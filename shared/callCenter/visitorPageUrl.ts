import { stripSensitiveUrlParts } from '../pageUrlPrivacy.js';

/**
 * The page a call-widget visitor was on (`page_url` of a call or a callback),
 * as an address the Call Center may link to.
 *
 * The widget sends `location.href`, but the request body is the visitor's to
 * write: it could name any site (or a `javascript:` URL), under a
 * `page_title` of its choosing, and an operator would open it from the call's
 * "Page" link. So the server keeps a page only when it is an http(s) address
 * on the site the widget runs on, the request's Origin: same scheme and host
 * (server/routes/callWidget.ts). The panel checks a call's page again against
 * the call's stored `origin`, for rows written before that check.
 *
 * The Origin binds the page only as far as the workspace's sites do: the
 * call widget runs on the registered website and the call center's own list
 * (server/services/callCenter/callWidgetDomains.ts, since 2026-11-28), and a
 * request that is not a browser can still name one of them as its Origin. So
 * the panel never lets the visitor's `page_title` stand for the link: the
 * link reads the page's real host (pageLinkLabel), and the title is shown
 * beside it as plain text.
 */

/**
 * `raw` as an absolute http(s) URL, or null (never throws). A user name or
 * password in it is dropped: a page needs none, and
 * `https://shop.example@evil.example/` must not read as the shop.
 */
export function httpPageUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    url.username = '';
    url.password = '';
    return url;
  } catch {
    return null;
  }
}

/**
 * `raw` as an http(s) URL on the site `origin` (same scheme and host), or
 * null. What is stored: no fragment and no credential or contact detail in
 * its query (shared/pageUrlPrivacy.ts), as a chat's page context keeps it.
 */
export function visitorPageUrl(raw: unknown, origin: unknown): URL | null {
  const url = httpPageUrl(raw);
  const site = httpPageUrl(origin);
  if (!url || !site) return null;
  return url.protocol === site.protocol && url.host === site.host ? stripSensitiveUrlParts(url) : null;
}

/** The longest page address that is kept. */
export const PAGE_URL_MAX = 2000;

/**
 * The page's address as it is, or, when it is longer than what is kept, the
 * page alone (no query, no fragment); null when that is too long as well. The
 * page is context: its length is never a reason to refuse a call.
 */
export function shortPageUrl(raw: string): string | null {
  if (raw.length <= PAGE_URL_MAX) return raw;
  const url = httpPageUrl(raw);
  const page = url ? url.origin + url.pathname : '';
  return page && page.length <= PAGE_URL_MAX ? page : null;
}

/** What a page link reads: where it really goes (its host), never the visitor's title. */
export function pageLinkLabel(url: URL): string {
  return url.hostname;
}

/**
 * A link a workspace gives its website's visitors (a home card's picture,
 * video or target, a topic chip's page): one check for the panel, the save
 * and every read. Pure: no I/O.
 */

/** Characters in such a link. */
export const PUBLIC_LINK_MAX = 300;

/**
 * An https address a visitor's browser may be sent to: absolute, no user name
 * or password in it, at most PUBLIC_LINK_MAX characters. null for any other
 * (http, data:, javascript:, a bare path).
 */
export function publicHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > PUBLIC_LINK_MAX * 4) return null;
  const text = value.trim();
  if (!text) return null;
  // Read before `new URL`, which quietly drops tabs and new lines.
  for (const ch of text) if ((ch.codePointAt(0) ?? 0) <= 0x20 || ch === '\\') return null;
  let url: URL;
  try { url = new URL(text); } catch { return null; }
  if (url.protocol !== 'https:' || url.username || url.password || !url.hostname.includes('.')) return null;
  return url.href.length <= PUBLIC_LINK_MAX ? url.href : null;
}

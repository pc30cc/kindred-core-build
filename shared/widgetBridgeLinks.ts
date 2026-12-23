/**
 * Campaign link tracking for the widget bridge. Each link in a batch message
 * becomes, for that one site, `<panel origin>/r/<token>`: opening it counts a
 * click for that site and redirects to the link's own address. The token is
 * random and maps to one stored target; the redirect never goes anywhere else.
 */
export const BRIDGE_LINK_TOKEN = /^[A-Za-z0-9]{12}$/;
// Letters only: some Persian sites redraw every digit of a chat as ۰-۹, and a
// link copied from there no longer opened (iranchortke.com, 2026-12-23).
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const URLS = /https?:\/\/[^\s<>"'«»\u200c\u200f]+/g;
const TRAILING = /[.,;:!?)\]}»،؛…]+$/;
export const MAX_TRACKED_LINKS = 20;

/** A 12-character token from a source of random bytes (crypto.randomBytes). */
export function bridgeLinkToken(randomBytes: (size: number) => Uint8Array): string {
  let token = '';
  while (token.length < 12) {
    for (const byte of randomBytes(16)) {
      // 208 = 52 * 4: rejecting larger bytes keeps every character equally likely.
      if (byte < 208 && token.length < 12) token += ALPHABET[byte % 52];
    }
  }
  return token;
}

/** A token as opened, with Persian or Arabic digits read back as 0-9 (older tokens have digits). */
export function openedLinkToken(value: string): string {
  return value.replace(/[۰-۹٠-٩]/g, digit => String(digit.charCodeAt(0) & 15));
}

export interface TrackedBody { body: string; links: { token: string; target: string }[] }

/**
 * Replace each http(s) link of a message with a tracking link under `base`
 * (an https origin such as https://app.webyar.ai). The same address twice in
 * one message shares one token. Returns the body unchanged, with no links,
 * when nothing is to be tracked or the result would pass `maxLength`.
 */
export function trackBridgeLinks(body: string, base: string, token: () => string, maxLength = 4000): TrackedBody {
  const prefix = `${base.replace(/\/+$/, '')}/r/`;
  const byTarget = new Map<string, string>();
  const tracked = body.replace(URLS, raw => {
    const tail = raw.match(TRAILING)?.[0] ?? '';
    const target = tail ? raw.slice(0, -tail.length) : raw;
    if (target.startsWith(prefix) || target.length > 2048) return raw;
    try { if (!/^https?:$/.test(new URL(target).protocol)) return raw; } catch { return raw; }
    if (!byTarget.has(target)) {
      if (byTarget.size >= MAX_TRACKED_LINKS) return raw;
      byTarget.set(target, token());
    }
    return `${prefix}${byTarget.get(target)}${tail}`;
  });
  if (!byTarget.size || tracked.length > maxLength) return { body, links: [] };
  return { body: tracked, links: [...byTarget].map(([target, value]) => ({ token: value, target })) };
}

/**
 * Link previews, crawlers and scripts open links without a person: their hits
 * are kept apart and never count as a click.
 */
export function isAutomatedLinkHit(method: string, userAgent: string | undefined): boolean {
  if (method !== 'GET') return true;
  if (!userAgent || userAgent.length < 10) return true;
  return /bot\b|bot\/|crawl|spider|slurp|preview|facebookexternalhit|embedly|whatsapp|telegram|slack|discord|skype|vkshare|curl|wget|python|go-http|java\/|okhttp|axios|node-fetch|undici|headless|lighthouse|monitor|scan|fetch\//i.test(userAgent);
}

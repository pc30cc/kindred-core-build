/**
 * Where the chat widget's "book a time" goes (docs/visitor-widget/P2C.md §4).
 * No address is written in the code, for any brand. The order, one place:
 *
 *   1. the workspace's own link (widget_settings.booking_url);
 *   2. in the platform's own workspace only, the brand's link
 *      (widget_edition_settings.booking_url, per edition, Super Admin);
 *   3. no link: the topic starts a conversation under its `fallback`, with its
 *      department when it names one (chatTemplateCatalog.ts visitorTopics).
 *
 * A brand's link never reaches a customer's widget: whoever calls this with
 * `platformWorkspace: true` has asked isPlatformWorkspace (platformHosts.ts).
 *
 * Pure: no I/O.
 */
import { publicHttpsUrl } from './publicLink.js';

export interface BookingLinks {
  /** widget_settings.booking_url, the plan applied. */
  workspaceUrl?: unknown;
  /** widget_edition_settings.booking_url of the running edition. */
  brandUrl?: unknown;
  /** The platform's own workspace; unknown or unreadable is false. */
  platformWorkspace?: boolean;
}

/** The https page a booking topic opens, or null: it starts a conversation. Read leniently: a stored link that is not one is no link. */
export function bookingDestination(links: BookingLinks): string | null {
  return publicHttpsUrl(links.workspaceUrl)
    ?? (links.platformWorkspace === true ? publicHttpsUrl(links.brandUrl) : null);
}

/** A booking link from a form, strictly: '' and null clear it; anything but an https page is refused. */
export function parseBookingUrl(value: unknown): { ok: true; url: string | null } | { ok: false; code: 'invalid_booking_url' } {
  if (value === null || value === undefined || (typeof value === 'string' && value.length < 2000 && !value.trim())) return { ok: true, url: null };
  const url = publicHttpsUrl(value);
  return url ? { ok: true, url } : { ok: false, code: 'invalid_booking_url' };
}

/**
 * Client-supplied `conversation_messages.metadata` sanitation.
 *
 * Some metadata keys are SERVER-OWNED control fields that downstream
 * machinery acts on without further checks:
 *   - `attachments` — the channel outbound DB trigger
 *     (`channel_enqueue_outbound_message`, migrations 049/150) copies it
 *     verbatim into a `<provider>_outbound_media` job, and the Channels
 *     Worker downloads every URL in it and uploads the bytes to the chat.
 *     Client-controlled, that is a server-side request forgery primitive with
 *     a readable response.
 *   - `attachment_id` / `client_message_id` — set by the route itself from
 *     validated request fields.
 *   - `kind: form_request | form_answers` — a form asked for and answered in
 *     the chat (docs/visitor-widget/P3A.md): the visitor's right to answer one
 *     is that a message asks for it, so only the server writes these.
 *   - `kind: flow_summary` — what a visitor chose in a guided flow
 *     (docs/visitor-widget/P3B.md §4.5), said by the server alone.
 *   - `shop` — the products or the coupon a message shows as a card
 *     (docs/visitor-widget/P4.md §3): a visitor may read a product, and may
 *     try it in the cart, because a message of the server names it.
 *   - `channel_*` — inbound / delivery-skip / menu markers that change how the
 *     message is routed and delivered.
 *
 * Legitimate operator attachments never travel through metadata: the
 * composer uploads the file, sends `attachment_id`, and Core mints the signed
 * URL and enqueues the media job itself (services/channels/mediaOutbound.ts).
 */

import { FLOW_SUMMARY_KIND } from '../../../shared/widgetFlows.js';
import { FORM_ANSWERS_KIND, FORM_REQUEST_KIND } from '../../../shared/widgetForms.js';
import { SHOP_META_KEY } from '../../../shared/widgetShop.js';

const RESERVED_KEYS = new Set<string>(['attachments', 'attachment_id', 'client_message_id', SHOP_META_KEY]);
const RESERVED_PREFIXES = ['channel_'];
const RESERVED_KINDS: readonly unknown[] = [FORM_REQUEST_KIND, FORM_ANSWERS_KIND, FLOW_SUMMARY_KIND];

export function isReservedMessageMetadataKey(key: string): boolean {
  const k = key.toLowerCase();
  return RESERVED_KEYS.has(k) || RESERVED_PREFIXES.some((p) => k.startsWith(p));
}

/** Returns a copy of client metadata without any server-owned key. */
export function sanitizeClientMessageMetadata(
  metadata: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return out;
  for (const [key, value] of Object.entries(metadata)) {
    if (isReservedMessageMetadataKey(key)) continue;
    if (key === 'kind' && RESERVED_KINDS.includes(value)) continue;
    out[key] = value;
  }
  return out;
}

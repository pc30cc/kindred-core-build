/**
 * WhatsApp Cloud webhook payload → Bot-API-shaped update.
 *
 * The whole channel feature set (menus, departments, offline lock, AI
 * ownership, contacts enrichment) is written against ONE inbound envelope:
 * the Telegram Bot API update. Rather than fork every one of those code
 * paths, WhatsApp's Graph payload is translated into that envelope exactly
 * once, here, at the ingest boundary.
 *
 * Everything downstream therefore stays provider-neutral, and WhatsApp gains
 * the same behaviour Telegram/Bale already have.
 */

import { readButtonTap } from '../buttonTap.js';
import { UNSUPPORTED_CONTENT } from '../sharedContent.js';
import type { BotUpdate } from '../updatesPerFile.js';

const MEDIA_KINDS = ['image', 'document', 'audio', 'voice', 'video', 'sticker'] as const;

/** Stable numeric-ish message id for a WhatsApp `wamid`. */
function shortMessageId(wamid: string): number {
  let hash = 0;
  for (let i = 0; i < wamid.length; i++) hash = (hash * 31 + wamid.charCodeAt(i)) % 2_147_483_647;
  return hash || 1;
}

/** Message types the customer sent and WhatsApp, or this mapper, has no content for. */
const UNSHOWN_TYPES = new Set(['unsupported', 'unknown', 'interactive']);

/** The parts of a Cloud API message read below, besides its text and media. */
type WhatsAppShared = {
  type?: string;
  location?: { latitude?: unknown; longitude?: unknown; name?: string; address?: string };
  contacts?: Array<{ name?: { formatted_name?: string }; phones?: Array<{ phone?: string }> }>;
  order?: {
    text?: string;
    product_items?: Array<{ product_retailer_id?: string; quantity?: number; item_price?: number; currency?: string }>;
  };
};

type WhatsAppMedia = { id?: unknown; mime_type?: unknown; filename?: unknown; caption?: unknown };
type WhatsAppTap = { id?: unknown; title?: unknown };
type WhatsAppMessage = WhatsAppShared & {
  id?: unknown;
  from?: unknown;
  timestamp?: unknown;
  text?: { body?: unknown };
  button?: { payload?: unknown; text?: unknown };
  interactive?: { button_reply?: WhatsAppTap; list_reply?: WhatsAppTap };
} & { [kind in (typeof MEDIA_KINDS)[number]]?: WhatsAppMedia };
type WhatsAppContact = { wa_id?: unknown; profile?: { name?: unknown } };
type WhatsAppChange = { value?: { contacts?: WhatsAppContact[]; messages?: WhatsAppMessage[] } };

const listOf = <T>(value: T[] | undefined): T[] => (Array.isArray(value) ? value : []);

/** The text of an order placed from a catalogue: the note, then its lines. */
function orderText(order: WhatsAppShared['order']): string | null {
  const lines = listOf(order?.product_items).map((item) => {
    const price = item.item_price != null ? ` (${[item.item_price, item.currency].filter(Boolean).join(' ')})` : '';
    return `🛒 ${item.quantity ?? 1} × ${item.product_retailer_id ?? ''}${price}`;
  });
  return [order?.text, ...lines].filter(Boolean).join('\n') || null;
}

/** A place, contact cards or a message without content, under Telegram's names (sharedContent.ts). */
function sharedContent(message: WhatsAppShared): Record<string, unknown> {
  if (message.location) {
    const { latitude, longitude, name, address } = message.location;
    return { location: { latitude: Number(latitude), longitude: Number(longitude) }, venue: { title: name, address } };
  }
  const cards = listOf(message.contacts);
  if (cards.length) {
    return {
      contact: cards.map((card) => ({
        first_name: card.name?.formatted_name,
        phone_number: listOf(card.phones).map((entry) => entry.phone).filter(Boolean).join(', '),
      })),
    };
  }
  return UNSHOWN_TYPES.has(message.type ?? '') ? { [UNSUPPORTED_CONTENT]: true } : {};
}

/**
 * Expands one Meta webhook body into zero or more Bot-API updates.
 *
 * Meta batches messages, and also delivers delivery/read *statuses* on the
 * same hook — statuses carry no conversational content and are dropped.
 */
export function whatsappToBotUpdates(payload: Record<string, unknown>): BotUpdate[] {
  const updates: BotUpdate[] = [];
  const entries: Array<{ changes?: WhatsAppChange[] }> = Array.isArray(payload?.entry) ? payload.entry : [];

  for (const entry of entries) {
    const changes: WhatsAppChange[] = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value ?? {};
      const contacts: WhatsAppContact[] = Array.isArray(value?.contacts) ? value.contacts : [];
      const messages: WhatsAppMessage[] = Array.isArray(value?.messages) ? value.messages : [];

      for (const message of messages) {
        const waId = String(message?.from ?? '');
        if (!waId) continue;
        const wamid = String(message?.id ?? '');
        const profileName =
          contacts.find((c) => String(c?.wa_id ?? '') === waId)?.profile?.name ?? null;

        const from = {
          id: waId,
          is_bot: false,
          first_name: profileName || waId,
          last_name: undefined,
          username: undefined,
          language_code: undefined,
        };
        const chat = { id: waId, type: 'private' };
        const date = Number(message?.timestamp ?? 0) || Math.floor(Date.now() / 1000);
        const messageId = wamid ? shortMessageId(wamid) : Math.floor(Date.now() / 1000);

        // ── Buttons and list rows. A tap on one of the bot's screens is menu
        // navigation: a Telegram callback query, for the existing menu router.
        // Any other is a message that reads what the button does.
        const reply = message?.interactive?.button_reply ?? message?.interactive?.list_reply ?? null;
        const tap = message?.type === 'button'
          ? readButtonTap(message?.button?.payload, message?.button?.text)
          : readButtonTap(reply?.id, reply?.title);

        if (tap?.callback) {
          updates.push({
            update_id: `${wamid || messageId}`,
            callback_query: {
              id: wamid || String(messageId),
              from,
              data: tap.callback,
              message: { message_id: messageId, chat, date },
            },
          });
          continue;
        }

        const attachments: Record<string, unknown> = {};
        for (const kind of MEDIA_KINDS) {
          const media = message?.[kind];
          if (!media?.id) continue;
          const target = kind === 'image' || kind === 'sticker' ? 'photo' : kind;
          if (target === 'photo') {
            // Telegram photos arrive as an ascending size array.
            attachments.photo = [{ file_id: String(media.id), file_size: null }];
          } else {
            attachments[target] = {
              file_id: String(media.id),
              mime_type: media.mime_type ?? null,
              file_name: media.filename ?? null,
              file_size: null,
            };
          }
        }

        const text =
          tap?.text ??
          message?.text?.body ??
          message?.image?.caption ??
          message?.document?.caption ??
          message?.video?.caption ??
          orderText(message?.order) ??
          null;

        const shared = text || Object.keys(attachments).length ? {} : sharedContent(message);
        if (!text && Object.keys(attachments).length + Object.keys(shared).length === 0) continue;

        updates.push({
          update_id: `${wamid || messageId}`,
          message: {
            message_id: messageId,
            from,
            chat,
            date,
            ...(text ? { text: String(text) } : {}),
            ...attachments,
            ...shared,
          },
        });
      }
    }
  }

  return updates;
}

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

import { sameAccountId } from '../../../../shared/channels/accountId.js';
import type { AddressChange } from '../customerAddress.js';
import { catalogueOrderText } from '../messageParts.js';
import type { BotUpdate } from '../telegram/normalize.js';

/** The part of Meta's webhook body that is read here; nothing in it is taken on trust. */
type WebhookBody = { entry?: Array<{ changes?: Array<{ value?: ChangeValue | null } | null> } | null> };
type ChangeValue = {
  metadata?: { phone_number_id?: unknown } | null;
  contacts?: Array<{ wa_id?: unknown; user_id?: unknown; profile?: { name?: unknown; username?: unknown } } | null>;
  messages?: Array<MessageEvent | null>;
};
type MessageEvent = Message & {
  id?: unknown;
  from?: unknown;
  from_user_id?: unknown;
  timestamp?: unknown;
  edit?: { message?: Message };
};
type Media = { id?: unknown; mime_type?: unknown; filename?: unknown; caption?: unknown };
type Message = Partial<Record<(typeof MEDIA_KINDS)[number], Media>> & {
  type?: string;
  text?: { body?: unknown };
  button?: { payload?: unknown; text?: unknown };
  interactive?: { button_reply?: { id?: unknown; title?: unknown }; list_reply?: { id?: unknown; title?: unknown } };
  location?: { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown };
  contacts?: Array<ContactCard | null>;
  order?: { text?: unknown; product_items?: unknown };
  system?: { type?: unknown; wa_id?: unknown; new_wa_id?: unknown; user_id?: unknown; previous_user_id?: unknown };
  unsupported?: { type?: unknown };
};

const listOf = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);

const MEDIA_KINDS = ['image', 'document', 'audio', 'voice', 'video', 'sticker'] as const;

/** Nothing a conversation can show: a reaction, a deletion, a chat that was only opened, a vote, WhatsApp's own notes. */
const SILENT_KINDS = new Set(['reaction', 'revoke', 'request_welcome', 'system', 'pin', 'keep_in_chat', 'poll_update']);

/** WhatsApp's notes that a customer goes on under another number, or under another id. */
const NEW_ADDRESS_NOTES = new Set(['user_changed_number', 'user_changed_user_id', 'customer_changed_number']);

type ContactCard = {
  name?: { formatted_name?: string; first_name?: string };
  phones?: Array<{ phone?: string; wa_id?: string } | null>;
};

/** The cards of a message, in Telegram's shape. */
function contactCards(cards: Array<ContactCard | null>) {
  return cards.map((card) => ({
    first_name: card?.name?.formatted_name ?? card?.name?.first_name,
    phone_number: listOf(card?.phones).map((entry) => entry?.phone ?? entry?.wa_id),
  }));
}

/** Where a customer is reached from now on, when this is WhatsApp's note about it. */
function addressChangeOf(event: MessageEvent | null): AddressChange | null {
  const { type, wa_id, new_wa_id, user_id, previous_user_id } = event?.system ?? {};
  if (event?.type !== 'system' || !NEW_ADDRESS_NOTES.has(String(type))) return null;
  const known = (id: unknown) => (id ? String(id) : null);
  const change = {
    from: known(event.from), fromRef: known(previous_user_id ?? event.from_user_id), to: known(wa_id ?? new_wa_id), toRef: known(user_id),
  };
  return (change.from || change.fromRef) && (change.to || change.toRef) ? change : null;
}

/** Stable numeric-ish message id for a WhatsApp `wamid`. */
function shortMessageId(wamid: string): number {
  let hash = 0;
  for (let i = 0; i < wamid.length; i++) hash = (hash * 31 + wamid.charCodeAt(i)) % 2_147_483_647;
  return hash || 1;
}

/**
 * Expands one Meta webhook body into zero or more Bot-API updates.
 *
 * Meta batches messages, and also delivers delivery/read *statuses* on the
 * same hook — statuses carry no conversational content and are dropped.
 *
 * `numberId`: the connected phone number. An app at Meta has one address for
 * all its numbers, so what customers write to another number of the business
 * arrives here as well: that is not this inbox's, and is left out.
 */
export function whatsappToBotUpdates(payload: Record<string, unknown>, numberId: string | null = null): BotUpdate[] {
  const updates: BotUpdate[] = [];

  for (const entry of listOf((payload as WebhookBody | null)?.entry)) {
    for (const change of listOf(entry?.changes)) {
      const writtenTo = change?.value?.metadata?.phone_number_id;
      if (writtenTo && numberId && !sameAccountId(String(writtenTo), numberId)) continue;

      for (const event of listOf(change?.value?.messages)) {
        // Since 2026 a customer may go by a username and keep their number to
        // themselves. Then `from` is missing and only the id Meta made for
        // this business says who wrote (`US.1349…`); a reply is addressed to
        // it the same way (channels/providers/whatsapp/client.ts).
        const number = String(event?.from ?? '');
        const userRef = String(event?.from_user_id ?? '');
        const senderId = number || userRef;
        if (!senderId) continue;
        const wamid = String(event?.id ?? '');
        const changedAddress = addressChangeOf(event);
        if (changedAddress) {
          updates.push({ update_id: wamid, changed_address: changedAddress });
          continue;
        }
        const profile = listOf(change?.value?.contacts)
          .find((contact) => [contact?.wa_id, contact?.user_id].some((id) => id && String(id) === senderId))?.profile;

        const from = {
          id: senderId,
          user_ref: userRef || undefined,
          is_bot: false,
          first_name: profile?.name || number || undefined,
          last_name: undefined,
          username: profile?.username || undefined,
          language_code: undefined,
        };
        const chat = { id: senderId, type: 'private' };
        const date = Number(event?.timestamp ?? 0) || Math.floor(Date.now() / 1000);
        // A corrected message is said again, as one of Telegram's is.
        const message = event?.type === 'edit' ? event?.edit?.message : event;
        const messageId = wamid ? shortMessageId(wamid) : Math.floor(Date.now() / 1000);

        // ── Interactive replies are MENU TAPS, not chat messages. They map to
        // Telegram callback queries so the existing menu router handles them.
        const interactive = message?.interactive;
        const buttonReplyId =
          interactive?.button_reply?.id ??
          interactive?.list_reply?.id ??
          (message?.type === 'button' ? message?.button?.payload : null);

        if (buttonReplyId) {
          updates.push({
            update_id: `${wamid || messageId}`,
            callback_query: {
              id: wamid || String(messageId),
              from,
              data: String(buttonReplyId),
              title: interactive?.button_reply?.title ?? interactive?.list_reply?.title ?? message?.button?.text,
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
          message?.text?.body ??
          message?.button?.text ??
          message?.image?.caption ??
          message?.document?.caption ??
          message?.video?.caption ??
          (message?.order ? catalogueOrderText(message.order) : null);

        const place = message?.location;
        const content: Record<string, unknown> = {
          ...attachments,
          ...(text ? { text: String(text) } : {}),
          ...(place ? { venue: { location: place, title: place.name, address: place.address } } : {}),
          ...(message?.contacts ? { contact: contactCards(listOf(message.contacts)) } : {}),
        };
        if (!Object.keys(content).length) {
          // A poll, a picture to be seen once, whatever WhatsApp adds next:
          // the team is told that something came.
          const kind = message?.type === 'unsupported' ? String(message.unsupported?.type ?? message.type) : message?.type;
          if (!kind || SILENT_KINDS.has(kind)) continue;
          content.notice = { kind: 'unsupported' };
        }

        updates.push({
          update_id: `${wamid || messageId}`,
          message: { message_id: messageId, from, chat, date, ...content },
        });
      }
    }
  }

  return updates;
}

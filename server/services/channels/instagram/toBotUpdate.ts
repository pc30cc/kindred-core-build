/**
 * Instagram Messaging webhook payload → Bot-API-shaped update.
 *
 * Same ingest strategy as WhatsApp: the Messenger Platform envelope
 * (`entry[].messaging[]`) is translated ONCE, here, into the shared Telegram
 * Bot API update, so every downstream feature (menus, departments, offline
 * lock, AI ownership, contact enrichment) stays provider-neutral.
 */

import { readButtonTap } from '../buttonTap.js';
import { UNSUPPORTED_CONTENT } from '../sharedContent.js';
import { updatesPerFile, type BotUpdate, type SharedFile } from '../updatesPerFile.js';

/** The parts of a Messenger Platform event read below. */
type InstagramAttachment = { type?: unknown; payload?: { url?: unknown } };
type InstagramEvent = {
  sender?: { id?: unknown };
  timestamp?: unknown;
  read?: unknown;
  delivery?: unknown;
  reaction?: unknown;
  postback?: { mid?: unknown; payload?: unknown; title?: unknown };
  message?: {
    mid?: unknown;
    is_echo?: unknown;
    is_deleted?: unknown;
    is_unsupported?: unknown;
    text?: unknown;
    quick_reply?: { payload?: unknown };
    attachments?: InstagramAttachment[];
  };
};
type InstagramEntry = { messaging?: InstagramEvent[]; standby?: InstagramEvent[] };

/** Stable numeric-ish message id for an opaque Instagram message id. */
function shortMessageId(mid: string): number {
  let hash = 0;
  for (let i = 0; i < mid.length; i++) hash = (hash * 31 + mid.charCodeAt(i)) % 2_147_483_647;
  return hash || 1;
}

const ATTACHMENT_KINDS: Record<string, string> = {
  image: 'photo',
  video: 'video',
  audio: 'audio',
  file: 'document',
  // Stories/reels shares carry a CDN url too; treat them as photos so the
  // media pipeline can archive them.
  story_mention: 'photo',
  share: 'photo',
  ig_reel: 'video',
};

/**
 * Expands one Meta webhook body into zero or more Bot-API updates.
 *
 * Echoes (messages the business itself sent), reads, deliveries and
 * reactions carry no inbound conversational content and are dropped.
 */
export function instagramToBotUpdates(payload: Record<string, unknown>): BotUpdate[] {
  const updates: BotUpdate[] = [];
  const entries: InstagramEntry[] = Array.isArray(payload?.entry) ? payload.entry : [];

  for (const entry of entries) {
    const events: InstagramEvent[] = Array.isArray(entry?.messaging)
      ? entry.messaging
      : Array.isArray(entry?.standby)
        ? entry.standby
        : [];

    for (const event of events) {
      const senderId = String(event?.sender?.id ?? '');
      if (!senderId) continue;
      if (event?.message?.is_echo || event?.read || event?.delivery || event?.reaction) continue;
      // Taken back by the customer: there is nothing to answer.
      if (event?.message?.is_deleted) continue;

      const mid = String(event?.message?.mid ?? event?.postback?.mid ?? '');
      const messageId = mid ? shortMessageId(mid) : Math.floor(Date.now() / 1000);
      const date = event?.timestamp ? Math.floor(Number(event.timestamp) / 1000) : Math.floor(Date.now() / 1000);

      const from = {
        id: senderId,
        is_bot: false,
        first_name: senderId,
        last_name: undefined,
        username: undefined,
        language_code: undefined,
      };
      const chat = { id: senderId, type: 'private' };

      // ── Quick replies and postbacks. A tap on one of the bot's screens is
      // menu navigation: a Telegram callback query, for the existing menu
      // router. Any other is a message that reads what the button does.
      const quickReply = event?.message?.quick_reply;
      const tap = event?.postback
        ? readButtonTap(event.postback.payload, event.postback.title)
        : quickReply ? readButtonTap(quickReply.payload, event.message.text) : null;
      if (tap?.callback) {
        updates.push({
          update_id: `${mid || messageId}`,
          callback_query: {
            id: mid || String(messageId),
            from,
            data: tap.callback,
            message: { message_id: messageId, chat, date },
          },
        });
        continue;
      }

      const files: SharedFile[] = [];
      const list: InstagramAttachment[] = Array.isArray(event?.message?.attachments) ? event.message.attachments : [];
      for (const attachment of list) {
        const kind = ATTACHMENT_KINDS[String(attachment?.type ?? '').toLowerCase()];
        const url = attachment?.payload?.url ? String(attachment.payload.url) : null;
        // Instagram media arrives as an absolute CDN url; the url itself is
        // the file reference (see `channels/providers/instagram/client.ts`).
        if (kind && url) files.push({ kind, url });
      }

      const heart = list.some((attachment) => attachment?.type === 'like_heart') ? '❤️' : null;
      const text = tap?.text ?? (event?.message?.text ? String(event.message.text) : heart);
      const message = { message_id: messageId, from, chat, date };
      if (!text && !files.length && (list.length || event?.message?.is_unsupported)) {
        updates.push({ update_id: `${mid || messageId}`, message: { ...message, [UNSUPPORTED_CONTENT]: true } });
        continue;
      }
      updates.push(...updatesPerFile({ updateId: `${mid || messageId}`, message, text, files }));
    }
  }

  return updates;
}

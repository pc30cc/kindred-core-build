/**
 * Instagram Messaging webhook payload → Bot-API-shaped update.
 *
 * Same ingest strategy as WhatsApp: the Messenger Platform envelope
 * (`entry[].messaging[]`) is translated ONCE, here, into the shared Telegram
 * Bot API update, so every downstream feature (menus, departments, offline
 * lock, AI ownership, contact enrichment) stays provider-neutral.
 */

import { sameAccountId } from '../../../../shared/channels/accountId.js';
import type { MessageNotice } from '../messageParts.js';
import type { BotUpdate } from '../telegram/normalize.js';

/** The part of Meta's webhook body that is read here; nothing in it is taken on trust. */
type WebhookBody = { entry?: Array<{ id?: unknown; messaging?: MessagingEvent[]; standby?: MessagingEvent[] } | null> };
type MessagingEvent = {
  sender?: { id?: unknown };
  recipient?: { id?: unknown };
  timestamp?: unknown;
  read?: unknown;
  delivery?: unknown;
  reaction?: unknown;
  postback?: { mid?: unknown; payload?: unknown; title?: unknown };
  message?: {
    mid?: unknown;
    text?: unknown;
    is_echo?: unknown;
    is_deleted?: unknown;
    quick_reply?: { payload?: unknown };
    reply_to?: { story?: { url?: unknown } };
    attachments?: Array<{ type?: unknown; payload?: { url?: unknown } | null } | null>;
  };
};

const listOf = <T>(value: T[] | null | undefined): T[] => (Array.isArray(value) ? value : []);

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
  // A post somebody passed on: its picture, or its film. `share` is what it
  // was called until February 2026.
  ig_post: 'photo',
  share: 'photo',
  ig_reel: 'video',
  reel: 'video',
};

/** A story: Meta forbids keeping its picture, so the message links to it. */
const STORY_KINDS: Record<string, 'story_mention' | 'story_shared'> = {
  story_mention: 'story_mention',
  story: 'story_shared',
  ig_story: 'story_shared',
};

/** An address of the web, or null: what an operator is shown to open is never anything else. */
function webLink(value: unknown): string | null {
  return typeof value === 'string' && /^https:\/\/\S+$/i.test(value) ? value : null;
}

/**
 * Whether both ids are Instagram's own for a professional account, and name
 * two of them. An account has other ids as well, and one of those may have
 * been typed when it was connected: of these nobody can tell.
 */
function isAnotherAccount(writtenTo: string, accountId: string): boolean {
  return [writtenTo, accountId].every((id) => /^17841\d{9,}$/.test(id)) && !sameAccountId(writtenTo, accountId);
}

/**
 * Expands one Meta webhook body into zero or more Bot-API updates.
 *
 * Echoes (messages the business itself sent), reads, deliveries and
 * reactions carry no inbound conversational content and are dropped, and so
 * are messages to another account than the connected one (`accountId`): an
 * app at Meta has one address for all its accounts.
 */
export function instagramToBotUpdates(payload: Record<string, unknown>, accountId: string | null = null): BotUpdate[] {
  const updates: BotUpdate[] = [];

  for (const entry of listOf((payload as WebhookBody | null)?.entry)) {
    for (const event of listOf(entry?.messaging ?? entry?.standby)) {
      const senderId = String(event?.sender?.id ?? '');
      if (!senderId) continue;
      if (event?.message?.is_echo || event?.read || event?.delivery || event?.reaction) continue;
      if (isAnotherAccount(String(event?.recipient?.id ?? entry?.id ?? ''), accountId ?? '')) continue;

      const mid = String(event?.message?.mid ?? event?.postback?.mid ?? '');
      const messageId = mid ? shortMessageId(mid) : Math.floor(Date.now() / 1000);
      const date = event?.timestamp ? Math.floor(Number(event.timestamp) / 1000) : Math.floor(Date.now() / 1000);

      // The event names nobody: the Channels Worker asks for the customer's
      // name with their photo (telegram/avatarSync.ts).
      const from = {
        id: senderId,
        is_bot: false,
        first_name: undefined,
        last_name: undefined,
        username: undefined,
        language_code: undefined,
      };
      const chat = { id: senderId, type: 'private' };

      // ── Quick reply taps and postbacks are MENU actions, so they map to
      // Telegram callback queries and reach the existing menu router.
      const payloadData =
        event?.message?.quick_reply?.payload ?? event?.postback?.payload ?? null;
      if (payloadData) {
        updates.push({
          update_id: `${mid || messageId}`,
          callback_query: {
            id: mid || String(messageId),
            from,
            data: String(payloadData),
            title: event?.message?.quick_reply ? event.message.text : event?.postback?.title,
            message: { message_id: messageId, chat, date },
          },
        });
        continue;
      }

      const message = event?.message;
      const answeredStory = webLink(message?.reply_to?.story?.url);
      let notice: MessageNotice | null = answeredStory ? { kind: 'story_reply', url: answeredStory } : null;

      // A conversation starter without a payload is what it reads.
      let text = message?.text ? String(message.text) : event?.postback?.title ? String(event.postback.title) : null;

      // One message may carry several files; the envelope below has room for
      // one of a kind, so each after the first is a message of its own.
      const files: Array<Record<string, unknown>> = [];
      for (const attachment of listOf(message?.attachments)) {
        const kind = String(attachment?.type ?? '').toLowerCase();
        const target = ATTACHMENT_KINDS[kind];
        const url = webLink(attachment?.payload?.url);
        if (kind === 'like_heart') text ??= '❤️';
        if (url && STORY_KINDS[kind]) notice = { kind: STORY_KINDS[kind], url };
        if (!target || !url) continue;
        // Instagram media arrives as an absolute CDN url; the url itself is
        // the file reference (see `channels/providers/instagram/client.ts`).
        files.push(target === 'photo'
          ? { photo: [{ file_id: url, file_size: null }] }
          : { [target]: { file_id: url, mime_type: null, file_name: null, file_size: null } });
      }

      if (!text && !notice && !files.length) {
        // What Instagram keeps from us, or has only just added: the team is
        // told that something came. A message taken back is not one.
        if (!mid || !message || message.is_deleted) continue;
        notice = { kind: 'unsupported' };
      }

      const first = { ...(text ? { text } : {}), ...(notice ? { notice } : {}), ...files[0] };
      [first, ...files.slice(1)].forEach((content, index) => {
        updates.push({
          update_id: `${mid || messageId}${index ? `:${index + 1}` : ''}`,
          message: { message_id: messageId, from, chat, date, ...content },
        });
      });
    }
  }

  return updates;
}

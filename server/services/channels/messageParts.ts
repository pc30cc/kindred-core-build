/**
 * What a customer sends that is neither words nor a file: a place, a contact
 * card, a poll, an order from the catalogue, a story. None of it reached the
 * conversation; the message was dropped without a word, and the customer
 * waited for an answer to something nobody had seen.
 *
 * Each becomes text, which every inbox, the phones and the AI can read. The
 * ones that need no words are written the same for every language; the rest
 * is a notice (`MessageNotice`), worded in the operators' language when the
 * message is stored.
 */

import type { ServerConfig } from '../../config.js';
import { operatorFallbackLocale, type OperatorLocale } from '../operatorLocale.js';

type Fields = Record<string, unknown>;

const fieldsOf = (value: unknown): Fields => (value && typeof value === 'object' ? (value as Fields) : {});
const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
/** A value as one line of text; '' for anything that is not text or a number. */
const line = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value).replace(/\s+/g, ' ').trim() : '';

const joined = (lines: string[]): string | null => lines.filter(Boolean).join('\n') || null;

/** A place on the map: what it is called, where it is, and a link that opens it. */
export function placeText(place: { latitude?: unknown; longitude?: unknown; name?: unknown; address?: unknown }): string | null {
  // An absent coordinate is not the equator.
  const [latitude, longitude] = [place.latitude, place.longitude].map((value) => (line(value) ? Number(value) : NaN));
  if (!(Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180)) return null;
  const name = line(place.name);
  const address = line(place.address);
  return joined([
    `📍 ${[name, address === name ? '' : address].filter(Boolean).join(', ')}`.trim(),
    `https://www.google.com/maps?q=${latitude},${longitude}`,
  ]);
}

/** A contact card: the name on it and its numbers. */
export function contactCardText(card: { name?: unknown; phones?: unknown[] }): string | null {
  const phones = listOf(card.phones).map(line).filter(Boolean);
  const name = line(card.name);
  if (!name && !phones.length) return null;
  return `👤 ${[name, phones.join(', ')].filter(Boolean).join(': ')}`;
}

/** A poll: its question and what can be chosen. */
export function pollText(poll: { question?: unknown; options?: unknown }): string | null {
  const question = line(poll.question);
  if (!question) return null;
  const options = listOf(poll.options).map((option) => line(fieldsOf(option).text)).filter(Boolean);
  return joined([`📊 ${question}`, ...options.map((option) => `• ${option}`)]);
}

/** An order put together in WhatsApp's catalogue: the products by their own code there. */
export function catalogueOrderText(order: { text?: unknown; product_items?: unknown }): string | null {
  const items = listOf(order.product_items).map((item) => {
    const { product_retailer_id, quantity, item_price, currency } = fieldsOf(item);
    const price = [line(item_price), line(currency)].filter(Boolean).join(' ');
    const product = line(product_retailer_id);
    return product ? `• ${product} × ${line(quantity) || 1}${price ? ` (${price})` : ''}` : '';
  });
  if (!items.some(Boolean)) return null;
  return joined([`🛒 ${line(order.text)}`.trim(), ...items]);
}

/**
 * What the conversation has to say about a message in words of its own.
 * A story is only ever linked: Meta lets nobody keep a copy, and the link
 * stops opening when the story ends.
 */
export type MessageNotice =
  | { kind: 'unsupported' }
  | { kind: 'story_mention' | 'story_shared' | 'story_reply'; url: string };

const NOTICES: Record<OperatorLocale, Record<MessageNotice['kind'], string>> = {
  fa: {
    unsupported: '💬 مشتری پیامی فرستاد که اینجا قابل نمایش نیست. از او بخواهید آن را بنویسد.',
    story_mention: '📸 مشتری در استوری خود به شما اشاره کرد:',
    story_shared: '📸 مشتری یک استوری فرستاد:',
    story_reply: '↩️ در پاسخ به استوری شما:',
  },
  en: {
    unsupported: '💬 The customer sent a message that cannot be shown here. Ask them to write it.',
    story_mention: '📸 The customer mentioned you in their story:',
    story_shared: '📸 The customer sent a story:',
    story_reply: '↩️ In reply to your story:',
  },
  tr: {
    unsupported: '💬 Müşteri, burada gösterilemeyen bir mesaj gönderdi. Yazarak anlatmasını isteyin.',
    story_mention: '📸 Müşteri, hikâyesinde sizden bahsetti:',
    story_shared: '📸 Müşteri bir hikâye gönderdi:',
    story_reply: '↩️ Hikâyenize yanıt olarak:',
  },
};

/** The notice in the operators' language, its link on a line of its own. */
export async function noticeText(config: ServerConfig, notice: MessageNotice): Promise<string> {
  const words = NOTICES[await operatorFallbackLocale(config)][notice.kind];
  return 'url' in notice ? `${words}\n${notice.url}` : words;
}

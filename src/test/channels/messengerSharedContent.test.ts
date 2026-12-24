// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider payloads and test doubles are intentionally untyped. */
/**
 * What a customer sends that is neither text nor a file reaches the team as a
 * message that says what it is: a place with a map link, a contact card, a
 * die, a poll, an order. What cannot be shown is a notice, which the team
 * reads in the platform's language. The channel's own notices (someone joined, a message
 * was pinned, a reaction) are still no message.
 */
import { describe, expect, it, vi } from 'vitest';
import { noticeText } from '../../../server/services/channels/messageParts.js';
import { normalizeTelegramUpdate } from '../../../server/services/channels/telegram/normalize.js';
import { whatsappToBotUpdates } from '../../../server/services/channels/whatsapp/toBotUpdate.js';
import { instagramToBotUpdates } from '../../../server/services/channels/instagram/toBotUpdate.js';

const platform = vi.hoisted(() => ({ locale: 'en' }));
vi.mock('../../../server/services/operatorLocale.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  operatorFallbackLocale: async () => platform.locale,
}));

type Row = Record<string, any>;
const read = (update: Row) => {
  const message = normalizeTelegramUpdate(update, { workspaceId: 'w', integrationId: 'i', provider: 'telegram' });
  return message && {
    text: message.text,
    files: message.attachments.map((file) => [file.kind, file.fileId]),
    ...(message.notice ? { notice: message.notice } : {}),
  };
};
const telegram = (message: Row) => read({ update_id: 1, message: { chat: { id: 5 }, ...message } });
const whatsapp = (message: Row) => whatsappToBotUpdates({
  entry: [{ changes: [{ value: { contacts: [], messages: [{ from: '98912', id: 'wamid.1', timestamp: '1760000000', ...message }] } }] }],
}).map((update) => read(update));
const instagram = (message: Row) => instagramToBotUpdates({
  entry: [{ messaging: [{ sender: { id: '778' }, timestamp: 1_760_000_000_000, message: { mid: 'mid.1', ...message } }] }],
}).map((update) => read(update));

const text = (value: string) => ({ text: value, files: [] });
const CANNOT_SHOW = { ...text(''), notice: { kind: 'unsupported' } };

describe('Telegram and Bale', () => {
  it('a place is a map link, with its name and address when it has them', () => {
    expect(telegram({ location: { latitude: 35.6997, longitude: 51.338 } })).toEqual(text('📍\nhttps://www.google.com/maps?q=35.6997,51.338'));
    expect(telegram({
      location: { latitude: 35.6997, longitude: 51.338 },
      venue: { location: { latitude: 35.6997, longitude: 51.338 }, title: 'فروشگاه', address: 'خیابان آزادی، پلاک ۱' },
    })).toEqual(text('📍 فروشگاه, خیابان آزادی، پلاک ۱\nhttps://www.google.com/maps?q=35.6997,51.338'));
  });

  it('a place that moves is one message: its later positions are edits', () => {
    expect(read({ update_id: 2, edited_message: { chat: { id: 5 }, location: { latitude: 35.7, longitude: 51.4, live_period: 900 } } })).toBeNull();
  });

  it('a contact card is the name and the number, which reads from its plus on in a Persian line too', () => {
    expect(telegram({ contact: { first_name: 'Sara', last_name: 'Ahmadi', phone_number: '+989120000000' } })).toEqual(text('👤 Sara Ahmadi: \u200E+989120000000'));
    expect(telegram({ contact: { phone_number: '+989120000000' } })).toEqual(text('👤 \u200E+989120000000'));
  });

  it('a sticker is its picture, a die its value, a poll its question and answers', () => {
    expect(telegram({ sticker: { file_id: 's1', emoji: '👍' } })).toEqual({ text: '', files: [['photo', 's1']] });
    expect(telegram({ dice: { emoji: '🎲', value: 4 } })).toEqual(text('🎲 4'));
    expect(telegram({ poll: { question: 'Which size?', options: [{ text: 'M' }, { text: 'L' }] } })).toEqual(text('📊 Which size?\n• M\n• L'));
  });

  it('a round video is a video', () => {
    expect(telegram({ video_note: { file_id: 'v1', length: 240, duration: 9 } })).toEqual({ text: '', files: [['video', 'v1']] });
  });

  it('what cannot be shown says so, in the platform\'s language', async () => {
    for (const message of [{ story: { id: 3 } }, { game: { title: 'x' } }, { paid_media: {} }]) {
      expect(telegram(message)).toEqual(CANNOT_SHOW);
    }
    for (const [locale, words] of [['fa', 'قابل نمایش نیست'], ['en', 'cannot be shown here'], ['tr', 'gösterilemeyen']]) {
      platform.locale = locale;
      await expect(noticeText({} as never, { kind: 'unsupported' })).resolves.toContain(words);
    }
  });

  it('a notice of the chat itself is no message', () => {
    for (const message of [{ new_chat_members: [{ id: 1 }] }, { pinned_message: { text: 'x' } }, { new_chat_title: 'x' }, { location: {} }, {}]) {
      expect(telegram(message)).toBeNull();
    }
  });

  it('text and files read as before', () => {
    expect(telegram({ text: 'Hi' })).toEqual(text('Hi'));
    expect(telegram({ photo: [{ file_id: 'p1' }], caption: 'Receipt' })).toEqual({ text: 'Receipt', files: [['photo', 'p1']] });
  });
});

describe('WhatsApp', () => {
  it('a place and contact cards', () => {
    expect(whatsapp({ type: 'location', location: { latitude: 41.01, longitude: 28.97, name: 'Office', address: 'Istanbul' } }))
      .toEqual([text('📍 Office, Istanbul\nhttps://www.google.com/maps?q=41.01,28.97')]);
    expect(whatsapp({
      type: 'contacts',
      contacts: [
        { name: { formatted_name: 'Ali Kaya' }, phones: [{ phone: '+90 555 000 0000' }, { phone: '+90 555 000 0001' }] },
        { name: { formatted_name: 'Ece' }, phones: [] },
      ],
    })).toEqual([text('👤 Ali Kaya: \u200E+90 555 000 0000, \u200E+90 555 000 0001\n👤 Ece')]);
  });

  it('an order is its lines and the note', () => {
    expect(whatsapp({
      type: 'order',
      order: { catalog_id: 'c', text: 'Gift wrap please', product_items: [{ product_retailer_id: 'SKU-1', quantity: 2, item_price: 15, currency: 'USD' }, { product_retailer_id: 'SKU-2', quantity: 1 }] },
    })).toEqual([text('🛒 Gift wrap please\n• SKU-1 × 2 (15 USD)\n• SKU-2 × 1')]);
  });

  it('what cannot be shown says so; a reaction or a notice is no message', () => {
    expect(whatsapp({ type: 'unsupported', errors: [{ code: 131051 }] })).toEqual([CANNOT_SHOW]);
    expect(whatsapp({ type: 'reaction', reaction: { message_id: 'wamid.0', emoji: '👍' } })).toEqual([]);
    expect(whatsapp({ type: 'system', system: { body: 'x changed number' } })).toEqual([]);
  });
});

describe('Instagram', () => {
  it('a heart, and what cannot be shown', () => {
    expect(instagram({ attachments: [{ type: 'like_heart' }] })).toEqual([text('❤️')]);
    expect(instagram({ is_unsupported: true })).toEqual([CANNOT_SHOW]);
    expect(instagram({ attachments: [{ type: 'ephemeral' }] })).toEqual([CANNOT_SHOW]);
  });

  it('a message that was taken back is no message, and one that is read says nothing more', () => {
    expect(instagram({ is_deleted: true })).toEqual([]);
    expect(instagram({ text: 'See this', attachments: [{ type: 'template' }] })).toEqual([text('See this')]);
    expect(instagram({ attachments: [{ type: 'ephemeral' }, { type: 'image', payload: { url: 'https://cdn/1' } }] })).toEqual([{ text: '', files: [['photo', 'https://cdn/1']] }]);
  });
});

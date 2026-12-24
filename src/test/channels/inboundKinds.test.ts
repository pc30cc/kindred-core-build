// @vitest-environment node
/**
 * WHAT A CUSTOMER CAN SEND that is neither words nor a file: a place, a
 * contact card, a poll, an order, a sticker, a story. Each reaches the
 * conversation as text or as a picture, and what cannot be shown leaves a
 * notice; none is dropped without a word. The payloads are the providers'
 * own shapes: Telegram's Bot API, and Meta's webhooks for WhatsApp and
 * Instagram.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const operators = vi.hoisted(() => ({ locale: 'en' as 'en' | 'fa' | 'tr' }));
vi.mock('../../../server/services/operatorLocale.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  operatorFallbackLocale: async () => operators.locale,
}));

const { normalizeTelegramUpdate } = await import('../../../server/services/channels/telegram/normalize.js');
const { whatsappToBotUpdates } = await import('../../../server/services/channels/whatsapp/toBotUpdate.js');
const { instagramToBotUpdates } = await import('../../../server/services/channels/instagram/toBotUpdate.js');
const { noticeText } = await import('../../../server/services/channels/messageParts.js');

const CTX = { workspaceId: 'ws-1', integrationId: 'int-1' };
const CONFIG = {} as Parameters<typeof noticeText>[0];

type Fields = Record<string, unknown>;

const telegram = (content: Fields, envelope: 'message' | 'edited_message' = 'message') => normalizeTelegramUpdate({
  update_id: 7,
  [envelope]: { message_id: 1, date: 1_797_000_000, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Sara' }, ...content },
}, { ...CTX, provider: 'telegram' });

const whatsappAll = (messages: Fields[], contacts: Fields[] = [{ wa_id: '15550001111', profile: { name: 'Sara' } }]) =>
  whatsappToBotUpdates({ entry: [{ changes: [{ field: 'messages', value: { contacts, messages } }] }] })
    .map((update) => normalizeTelegramUpdate(update, { ...CTX, provider: 'whatsapp' }));
const whatsapp = (message: Fields, contacts?: Fields[]) =>
  whatsappAll([{ id: 'wamid.1', from: '15550001111', timestamp: '1797000000', ...message }], contacts)[0] ?? null;

const instagramAll = (message: Fields) =>
  instagramToBotUpdates({ entry: [{ messaging: [{ sender: { id: '900100200' }, timestamp: 1_797_000_000_000, message: { mid: 'mid.1', ...message } }] }] })
    .map((update) => normalizeTelegramUpdate(update, { ...CTX, provider: 'instagram' }));
const instagram = (message: Fields) => instagramAll(message)[0] ?? null;

beforeEach(() => {
  operators.locale = 'en';
});

describe('Telegram and Bale', () => {
  it('a place is a link that opens the map', () => {
    expect(telegram({ location: { latitude: 35.7219, longitude: 51.3347 } })?.text)
      .toBe('📍\nhttps://www.google.com/maps?q=35.7219,51.3347');
  });

  it('a venue is named once, though its bare location comes beside it', () => {
    const location = { latitude: 35.7, longitude: 51.4 };
    expect(telegram({ location, venue: { location, title: 'Café Naderi', address: 'Jomhuri St.' } })?.text)
      .toBe('📍 Café Naderi, Jomhuri St.\nhttps://www.google.com/maps?q=35.7,51.4');
  });

  it('a live location is one message, however often it moves', () => {
    const location = { latitude: 35.7, longitude: 51.4, live_period: 900 };
    expect(telegram({ location })?.text).toContain('maps?q=35.7,51.4');
    expect(telegram({ location }, 'edited_message')).toBeNull();
    // A corrected message is still said again.
    expect(telegram({ text: 'two, not three' }, 'edited_message')?.text).toBe('two, not three');
  });

  it('no place is made up from a missing or an impossible coordinate', () => {
    expect(telegram({ location: { longitude: 51.4 } })).toBeNull();
    expect(telegram({ location: { latitude: 120, longitude: 51.4 } })).toBeNull();
  });

  it('a contact card gives the name and the number', () => {
    expect(telegram({ contact: { first_name: 'Reza', last_name: 'Karimi', phone_number: '+989121234567' } })?.text)
      .toBe('👤 Reza Karimi: +989121234567');
  });

  it('a poll gives its question and its options', () => {
    expect(telegram({ poll: { question: 'Which size?', options: [{ text: 'M' }, { text: 'L' }] } })?.text)
      .toBe('📊 Which size?\n• M\n• L');
  });

  it('a die is its emoji', () => {
    expect(telegram({ dice: { emoji: '🎲', value: 4 } })?.text).toBe('🎲');
  });

  it('a sticker is a picture; a moving one, which no browser draws, its preview', () => {
    const picture = (sticker: Fields) => telegram({ sticker })?.attachments;
    expect(picture({ file_id: 'still', emoji: '👍' })).toEqual([{ fileId: 'still', kind: 'photo', size: null }]);
    expect(picture({ file_id: 'moves', is_animated: true, thumbnail: { file_id: 'preview', file_size: 900 }, emoji: '👍' }))
      .toEqual([{ fileId: 'preview', kind: 'photo', size: 900 }]);
    expect(picture({ file_id: 'moves', is_video: true, thumb: { file_id: 'older-name' } }))
      .toEqual([{ fileId: 'older-name', kind: 'photo', size: null }]);
  });

  it('a moving sticker without a preview is what it stands for', () => {
    const message = telegram({ sticker: { file_id: 'moves', is_animated: true, emoji: '👍' } });
    expect(message?.attachments).toEqual([]);
    expect(message?.text).toBe('👍');
  });

  it('a round video and an animation are films, and an animation is one file, not two', () => {
    expect(telegram({ video_note: { file_id: 'round', file_size: 5 } })?.attachments)
      .toEqual([expect.objectContaining({ fileId: 'round', kind: 'video' })]);
    expect(telegram({ animation: { file_id: 'gif' }, document: { file_id: 'gif', mime_type: 'video/mp4' } })?.attachments)
      .toEqual([expect.objectContaining({ fileId: 'gif', kind: 'document' })]);
    expect(telegram({ animation: { file_id: 'gif' } })?.attachments)
      .toEqual([expect.objectContaining({ fileId: 'gif', kind: 'video' })]);
  });

  it('a story, a paid post, a game or a checklist, which bots do not get, leaves a notice', () => {
    for (const kind of ['story', 'paid_media', 'game', 'checklist']) {
      expect(telegram({ [kind]: { id: 1 } })?.notice, kind).toEqual({ kind: 'unsupported' });
    }
  });

  it('what is no message of a customer stays out of the conversation', () => {
    expect(telegram({ new_chat_title: 'Friends' })).toBeNull();
    expect(telegram({ pinned_message: { message_id: 3 } })).toBeNull();
  });
});

describe('WhatsApp', () => {
  it('a place, named or not', () => {
    expect(whatsapp({ type: 'location', location: { latitude: 41.01, longitude: 28.97, name: 'Galata', address: 'Galata, Istanbul' } })?.text)
      .toBe('📍 Galata, Galata, Istanbul\nhttps://www.google.com/maps?q=41.01,28.97');
    expect(whatsapp({ type: 'location', location: { latitude: 41.01, longitude: 28.97 } })?.text)
      .toBe('📍\nhttps://www.google.com/maps?q=41.01,28.97');
  });

  it('every contact card of a message', () => {
    expect(whatsapp({
      type: 'contacts',
      contacts: [
        { name: { formatted_name: 'Ali Rezaei' }, phones: [{ phone: '+98 912 000 0000' }, { wa_id: '989120000001' }] },
        { name: { first_name: 'Mina' } },
      ],
    })?.text).toBe('👤 Ali Rezaei: +98 912 000 0000, 989120000001\n👤 Mina');
  });

  it('an order from the catalogue: what, how many, at what price', () => {
    expect(whatsapp({
      type: 'order',
      order: {
        catalog_id: 'c', text: 'Please send it today',
        product_items: [
          { product_retailer_id: 'SKU-1', quantity: '2', item_price: '30', currency: 'USD' },
          { product_retailer_id: 'SKU-2', quantity: 1 },
        ],
      },
    })?.text).toBe('🛒 Please send it today\n• SKU-1 × 2 (30 USD)\n• SKU-2 × 1');
  });

  it('a sticker is a picture', () => {
    expect(whatsapp({ type: 'sticker', sticker: { id: 'media-1', animated: true } })?.attachments)
      .toEqual([{ fileId: 'media-1', kind: 'photo', size: null }]);
  });

  it('a corrected message is said again', () => {
    expect(whatsapp({ type: 'edit', edit: { original_message_id: 'wamid.0', message: { type: 'text', text: { body: 'two, not three' } } } })?.text)
      .toBe('two, not three');
  });

  it('what cannot be shown leaves a notice; a reaction, a deletion and an opened chat do not', () => {
    expect(whatsapp({ type: 'unsupported', errors: [{ code: 131051 }] })?.notice).toEqual({ kind: 'unsupported' });
    expect(whatsapp({ type: 'something_new', something_new: {} })?.notice).toEqual({ kind: 'unsupported' });
    for (const type of ['reaction', 'revoke', 'request_welcome', 'system']) {
      expect(whatsapp({ type, [type]: {} }), type).toBeNull();
    }
  });

  it('a customer who hides their number is known by the id WhatsApp made for this business', () => {
    const message = whatsapp(
      { from: undefined, from_user_id: 'US.13491208655302741918', type: 'text', text: { body: 'hello' } },
      [{ user_id: 'US.13491208655302741918', profile: { name: 'Sara', username: 'sara.k' } }],
    );
    expect(message).toMatchObject({
      text: 'hello',
      senderName: 'Sara', senderUsername: 'sara.k',
      externalUserId: 'US.13491208655302741918', externalUserRef: 'US.13491208655302741918', externalChatId: 'US.13491208655302741918',
    });
  });

  it('a customer who shows it is written to there, and known by both', () => {
    expect(whatsapp({ from_user_id: 'US.1349', type: 'text', text: { body: 'hello' } })).toMatchObject({
      senderName: 'Sara', externalUserId: '15550001111', externalChatId: '15550001111', externalUserRef: 'US.1349',
    });
  });

  it('without a name there is the number, and without both nobody is made up', () => {
    expect(whatsapp({ type: 'text', text: { body: 'hello' } }, [])?.senderName).toBe('15550001111');
    expect(whatsapp({ from: '', from_user_id: 'US.1349', type: 'text', text: { body: 'hello' } }, [])?.senderName).toBeNull();
    expect(whatsappAll([{ id: 'wamid.1', type: 'text', text: { body: 'hello' } }])).toEqual([]);
  });

  it('of several people in one delivery each keeps their own name', () => {
    const [first, second] = whatsappAll(
      [
        { id: 'wamid.1', from: '15550001111', type: 'text', text: { body: 'one' } },
        { id: 'wamid.2', from: '15550002222', type: 'text', text: { body: 'two' } },
      ],
      [{ wa_id: '15550001111', profile: { name: 'Sara' } }, { wa_id: '15550002222', profile: { name: 'Omid' } }],
    );
    expect([first?.senderName, second?.senderName]).toEqual(['Sara', 'Omid']);
  });
});

describe('Instagram', () => {
  const at = (name: string) => `https://scontent.cdninstagram.com/${name}`;

  it('every file of a message arrives, each once', () => {
    const messages = instagramAll({
      text: 'these two',
      attachments: [{ type: 'image', payload: { url: at('a.jpg') } }, { type: 'image', payload: { url: at('b.jpg') } }],
    });
    expect(messages.map((message) => [message?.text, message?.attachments?.map((file) => file.fileId)]))
      .toEqual([['these two', [at('a.jpg')]], ['', [at('b.jpg')]]]);
    expect(new Set(messages.map((message) => message?.providerEventId)).size).toBe(2);
  });

  it('a post somebody passed on is its picture or its film, under the old name and the new', () => {
    for (const [type, kind] of [['share', 'photo'], ['ig_post', 'photo'], ['ig_reel', 'video'], ['reel', 'video']]) {
      expect(instagram({ attachments: [{ type, payload: { url: at('post') } }] })?.attachments, type)
        .toEqual([expect.objectContaining({ fileId: at('post'), kind })]);
    }
  });

  it('a story is linked and never copied', () => {
    for (const [type, kind] of [['story_mention', 'story_mention'], ['story', 'story_shared'], ['ig_story', 'story_shared']]) {
      const message = instagram({ attachments: [{ type, payload: { url: at('story') } }] });
      expect(message?.notice, type).toEqual({ kind, url: at('story') });
      expect(message?.attachments).toEqual([]);
    }
    expect(instagram({ text: 'How much is it?', reply_to: { story: { url: at('story'), id: '1' } } }))
      .toMatchObject({ text: 'How much is it?', notice: { kind: 'story_reply', url: at('story') } });
  });

  it('only an https address becomes a link', () => {
    for (const url of ['javascript:alert(1)', 'http://plain.example/story', 'https://a.example/x y', 7]) {
      expect(instagram({ text: 'hello', reply_to: { story: { url } } })?.notice ?? null).toBeNull();
      expect(instagram({ attachments: [{ type: 'image', payload: { url } }] })?.attachments ?? []).toEqual([]);
    }
  });

  it('a heart is a heart', () => {
    expect(instagram({ attachments: [{ type: 'like_heart' }] })?.text).toBe('❤️');
  });

  it('what Instagram does not hand over leaves a notice; a message taken back does not', () => {
    expect(instagram({ is_unsupported: true })?.notice).toEqual({ kind: 'unsupported' });
    expect(instagram({ is_deleted: true })).toBeNull();
    expect(instagram({ is_echo: true, text: 'our own answer' })).toBeNull();
  });

  it('the customer is nobody yet, not their number', () => {
    expect(instagram({ text: 'hello' })).toMatchObject({ senderName: null, senderUsername: null, externalUserId: '900100200' });
  });
});

describe('the notice', () => {
  const link = 'https://scontent.cdninstagram.com/story';

  it('is in the language the operators read, its link on a line of its own', async () => {
    for (const [locale, words] of [['en', 'mentioned you'], ['fa', 'به شما اشاره کرد'], ['tr', 'sizden bahsetti']] as const) {
      operators.locale = locale;
      const [said, url] = (await noticeText(CONFIG, { kind: 'story_mention', url: link })).split('\n');
      expect(said).toContain(words);
      expect(url).toBe(link);
      expect(await noticeText(CONFIG, { kind: 'unsupported' })).not.toContain('\n');
    }
  });
});

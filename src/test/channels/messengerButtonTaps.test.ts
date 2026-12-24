// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- the provider payloads and test doubles are intentionally untyped. */
/**
 * A tap on a button of WhatsApp or Instagram comes back as an id, with no
 * text of its own. The bot's inline buttons carry an id of ours (`tg:…`) and
 * are menu navigation; the main menu's buttons, which on Telegram and Bale
 * type their label into the chat, carry the label itself. They are read here
 * the way they are sent: through the provider clients' own keyboards.
 */
import { describe, expect, it } from 'vitest';
import { interactiveFromReplyMarkup } from '../../../channels/providers/whatsapp/client.js';
import { quickRepliesFromReplyMarkup } from '../../../channels/providers/instagram/client.js';
import { whatsappToBotUpdates } from '../../../server/services/channels/whatsapp/toBotUpdate.js';
import { instagramToBotUpdates } from '../../../server/services/channels/instagram/toBotUpdate.js';
import { normalizeTelegramUpdate, pressedButtonAsMessage } from '../../../server/services/channels/telegram/normalize.js';
import { buildFaqList, buildMainMenu, matchReplyKeyboardCommand } from '../../../server/services/channels/telegram/menu.js';
import { parseTelegramSettings } from '../../../server/services/channels/telegram/settings.js';

type Row = Record<string, any>;
type Tap = { id: string; title: string };

const settings = parseTelegramSettings({
  // Longer than the 20 characters either provider shows of a button, the second
  // (behind its icon and a space) with an emoji on the 20th and 21st.
  commandLocales: { en: { guides: 'Guides for setting up your new shop', faq: 'Answers for shops💬 and orders' } },
});

const whatsapp = {
  buttons: (markup: Row): Tap[] => {
    const action = interactiveFromReplyMarkup('Menu', markup)?.action as Row;
    return action.buttons ? action.buttons.map((button: Row) => button.reply) : action.sections[0].rows;
  },
  webhook: (message: Row) => whatsappToBotUpdates({
    entry: [{ changes: [{ value: { contacts: [{ wa_id: '98912', profile: { name: 'Sara' } }], messages: [{ from: '98912', id: 'wamid.1', timestamp: '1760000000', ...message }] } }] }],
  }),
  tap: (tap: Tap) => whatsapp.webhook({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id: tap.id, title: tap.title } } }),
};
const instagram = {
  buttons: (markup: Row): Tap[] => (quickRepliesFromReplyMarkup(markup) ?? []).map((chip) => ({ id: String(chip.payload), title: String(chip.title) })),
  webhook: (event: Row) => instagramToBotUpdates({ entry: [{ messaging: [{ sender: { id: '778' }, timestamp: 1_760_000_000_000, ...event }] }] }),
  tap: (tap: Tap) => instagram.webhook({ message: { mid: 'mid.1', text: tap.title, quick_reply: { payload: tap.id } } }),
};

/** What the customer said with it: the pressed button read as inboundProcessing's route reads it. */
const said = (update: Row): Row => pressedButtonAsMessage(update, 'whatsapp');
const textOf = (update: Row) => normalizeTelegramUpdate(said(update), { workspaceId: 'w', integrationId: 'i', provider: 'whatsapp' })?.text;

describe.each([['WhatsApp', whatsapp], ['Instagram', instagram]] as const)('a tapped button on %s', (_name, provider) => {
  it('of the main menu is the command its label names, however long the label', () => {
    const buttons = provider.buttons(buildMainMenu(settings, 'en', 'en').replyMarkup);
    expect(buttons[1].title).toBe('❓ Answers for…');
    const commands = buttons
      .map((button) => provider.tap(button))
      .map((updates) => {
        expect(updates).toHaveLength(1);
        expect(said(updates[0]).callback_query).toBeUndefined();
        return matchReplyKeyboardCommand(settings, textOf(updates[0]));
      });
    expect(commands).toEqual(['guides', 'faq', 'new']);
  });

  it('of a screen is its callback', () => {
    const faq = [{ id: 'q1', question: 'Where is my order?', answer: 'On its way' }];
    const callbacks = provider.buttons(buildFaqList(settings, faq, 'en', 'en').replyMarkup)
      .map((button) => (provider.tap(button)[0].callback_query as Row | undefined)?.data);
    expect(callbacks).toHaveLength(2);
    expect(callbacks[0]).toMatch(/^tg:faq:/);
    expect(callbacks[1]).toBe('tg:menu');
  });
});

describe('a button the bot did not send', () => {
  it.each([
    ['a WhatsApp template', whatsapp.webhook({ type: 'button', button: { payload: 'CONFIRM_ORDER_12', text: 'Confirm the order' } }), 'Confirm the order'],
    ['a WhatsApp template without an id', whatsapp.webhook({ type: 'button', button: { text: 'Confirm the order' } }), 'Confirm the order'],
    ['an Instagram conversation starter', instagram.webhook({ postback: { mid: 'mid.2', title: 'Where is my order?', payload: 'ORDER_STATUS' } }), 'Where is my order?'],
    ['an Instagram conversation starter without an id', instagram.webhook({ postback: { mid: 'mid.2', title: 'Where is my order?' } }), 'Where is my order?'],
    ['an Instagram button without a title', instagram.webhook({ postback: { mid: 'mid.3', payload: 'ORDER_STATUS' } }), 'ORDER_STATUS'],
  ])('%s: the customer said what it reads', (_name, updates, text) => {
    expect(updates).toHaveLength(1);
    expect(said(updates[0]).callback_query).toBeUndefined();
    expect(textOf(updates[0])).toBe(text);
  });
});

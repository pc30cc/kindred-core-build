/**
 * The platform's words of the forms, the guided flows, the shopping cards and
 * the tickets in a visitor's language (shared/widgetFormWords.ts,
 * widgetFlowWords.ts, widgetShopWords.ts, widgetTicketWords.ts): English, Persian and Turkish from there, every other
 * language from its pack. The language that comes back is the one the words
 * are really in.
 */
import { FLOW_WORDS, type FlowWordKey } from '../../../shared/widgetFlowWords.js';
import { FORM_WORDS, type FormWordKey } from '../../../shared/widgetFormWords.js';
import { SHOP_WORDS, type ShopWordKey } from '../../../shared/widgetShopWords.js';
import { TICKET_WORDS, type TicketWordKey } from '../../../shared/widgetTicketWords.js';
import { CONTROL_WORDS, type ControlWordKey } from '../../../shared/widgetControlsWords.js';
import { CALL_WORDS, SHARE_WORD_KEYS, type CallWordKey, type ShareWordKey } from '../../../shared/widgetCallWords.js';
import { isPackLanguage, resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { visitorPackWords } from './visitorLanguages.js';

type OwnLocale = 'en' | 'fa' | 'tr';
type Words<K extends string> = { language: string; words: Record<K, string> };

function wordsIn<K extends string>(table: Readonly<Record<OwnLocale, Readonly<Record<K, string>>>>, section: 'form' | 'flow' | 'shop' | 'ticket' | 'controls' | 'callx', language: string | null | undefined): Words<K> {
  const tag = String(language || 'en').toLowerCase();
  const own = (Object.keys(table) as OwnLocale[]).find((id) => tag === id || tag.startsWith(`${id}-`));
  if (own) return { language: own, words: { ...table[own] } };
  const id = resolveVisitorLanguage(tag);
  const pack = isPackLanguage(id) ? visitorPackWords(id, section) : null;
  // All of a pack's words or none: a form half in another language is no form.
  const whole = !!pack && Object.keys(table.en).every((key) => pack[key]);
  return whole ? { language: id!, words: { ...table.en, ...pack } } : { language: 'en', words: { ...table.en } };
}

export const visitorFormWords = (language: string | null | undefined): Words<FormWordKey> => wordsIn(FORM_WORDS, 'form', language);
export const visitorFlowWords = (language: string | null | undefined): Words<FlowWordKey> => wordsIn(FLOW_WORDS, 'flow', language);
export const visitorShopWords = (language: string | null | undefined): Words<ShopWordKey> => wordsIn(SHOP_WORDS, 'shop', language);
export const visitorTicketWords = (language: string | null | undefined): Words<TicketWordKey> => wordsIn(TICKET_WORDS, 'ticket', language);
/** The chat's menu, the separate window, "End chat" and the printout (shared/widgetControlsWords.ts). */
export const visitorControlWords = (language: string | null | undefined): Words<ControlWordKey> => wordsIn(CONTROL_WORDS, 'controls', language);

/** The calls offered inside the chat, and a screen shown in a call (shared/widgetCallWords.ts). */
export const visitorCallWords = (language: string | null | undefined): Words<CallWordKey> => wordsIn(CALL_WORDS, 'callx', language);
/** What the call widget needs of them. */
export function visitorShareWords(language: string | null | undefined): Words<ShareWordKey> {
  const { language: own, words } = visitorCallWords(language);
  return { language: own, words: Object.fromEntries(SHARE_WORD_KEYS.map((key) => [key, words[key]])) as Record<ShareWordKey, string> };
}

/**
 * What a tapped button means, on the providers whose taps come back as an id
 * (WhatsApp, Instagram).
 */
import { cutText } from '../../../shared/cutText.js';
import { TELEGRAM_CALLBACK_PREFIX } from './telegram/menu.js';

/** How much of a button's label either provider shows; the label is cut as they cut it (channels/providers/{whatsapp,instagram}/client.ts). */
const SHOWN_LABEL_LENGTH = 20;

/**
 * An id of ours (`tg:…`) is menu navigation: a callback, as on Telegram.
 *
 * Any other button is something the customer said. The main menu's buttons
 * have no id of ours: on Telegram they type their label into the chat, and
 * here the id is that label, whole, while the title is what fitted on the
 * button. A button this bot did not send (a template's, a conversation
 * starter's) has an id nobody should read; its title is what was said.
 *
 * Null when nothing was tapped.
 */
export function readButtonTap(id: unknown, title: unknown): { callback?: string; text?: string } | null {
  const value = String(id ?? '').trim();
  const shown = String(title ?? '').trim();
  if (!value) return shown ? { text: shown } : null;
  if (value.startsWith(TELEGRAM_CALLBACK_PREFIX)) return { callback: value };
  const isLabel = cutText(value, SHOWN_LABEL_LENGTH).trim() === shown;
  return { text: shown && !isLabel ? shown : value };
}

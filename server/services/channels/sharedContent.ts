/**
 * What a customer sends that is neither text nor a file (a place, a contact
 * card, a sticker, a poll), as the text of their message, so the team sees it
 * and can answer.
 *
 * Read from the shared update under Telegram's own names, which Bale uses too
 * and into which the WhatsApp and Instagram mappers translate. A kind that
 * cannot be shown is named as such; anything else is a notice of the chat
 * itself (someone joined, a message was pinned) and stays no message.
 */
type Shared = Record<string, any>;

/** The mappers' mark for a message their provider could not hand over. */
export const UNSUPPORTED_CONTENT = 'unsupported_content';

/** Messages of the customer with nothing in them to show here. */
const UNSHOWN_KINDS = ['sticker', 'story', 'game', 'paid_media', 'checklist', UNSUPPORTED_CONTENT];

const CANNOT_SHOW: Record<string, string> = {
  fa: '[پیامی از نوعی که اینجا نمایش داده نمی‌شود]',
  en: '[A message of a kind that cannot be shown here]',
  tr: '[Burada gösterilemeyen türde bir mesaj]',
};

const lines = (...parts: unknown[]): string => parts.map((part) => String(part ?? '').trim()).filter(Boolean).join('\n');

function placeText({ location, venue }: Shared): string | null {
  const { latitude, longitude } = location ?? venue?.location ?? {};
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return `📍 ${lines(venue?.title, venue?.address, `https://www.google.com/maps?q=${latitude},${longitude}`)}`;
}

/** One card, or several (WhatsApp sends them in one message). */
function contactText({ contact }: Shared): string | null {
  const cards = [contact].flat().map((card) => {
    const name = [card?.first_name, card?.last_name].filter(Boolean).join(' ');
    return lines(name, card?.phone_number);
  });
  return lines(...cards.filter(Boolean).map((card) => `👤 ${card}`)) || null;
}

function pollText({ poll }: Shared): string | null {
  if (!poll?.question) return null;
  const options: Shared[] = Array.isArray(poll.options) ? poll.options : [];
  return `📊 ${lines(poll.question, ...options.map((option) => `- ${option?.text ?? ''}`))}`;
}

export function sharedContentText(message: Shared, locale: string | null | undefined): string | null {
  const text = placeText(message)
    ?? contactText(message)
    ?? pollText(message)
    ?? (message.sticker?.emoji || null)
    ?? (message.dice ? `${message.dice.emoji ?? '🎲'} ${message.dice.value ?? ''}` : null);
  if (text) return text;
  if (!UNSHOWN_KINDS.some((kind) => message[kind])) return null;
  return CANNOT_SHOW[locale ?? ''] ?? CANNOT_SHOW.en;
}

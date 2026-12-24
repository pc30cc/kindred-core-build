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
type Shared = Record<string, unknown>;
type Card = { first_name?: unknown; last_name?: unknown; phone_number?: unknown } | null | undefined;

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

function placeText(message: Shared): string | null {
  const venue = message.venue as { title?: unknown; address?: unknown; location?: unknown } | undefined;
  const { latitude, longitude } = (message.location ?? venue?.location ?? {}) as { latitude?: unknown; longitude?: unknown };
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
  return `📍 ${lines(venue?.title, venue?.address, `https://www.google.com/maps?q=${latitude},${longitude}`)}`;
}

/**
 * U+200E before a number: its plus stays in front of it in a right-to-left
 * text too. Not an isolate, which would end in a mark after the last digit,
 * where a number picked up to be dialled must end.
 */
const LTR_MARK = '\u200E';

/** One card, or several (WhatsApp sends them in one message). */
function contactText({ contact }: Shared): string | null {
  const cards = ([contact].flat() as Card[]).map((card) => {
    const name = [card?.first_name, card?.last_name].filter(Boolean).join(' ');
    const number = String(card?.phone_number ?? '').trim();
    return lines(name, number && `${LTR_MARK}${number}`);
  });
  return lines(...cards.filter(Boolean).map((card) => `👤 ${card}`)) || null;
}

function pollText(message: Shared): string | null {
  const poll = message.poll as { question?: unknown; options?: unknown } | undefined;
  if (!poll?.question) return null;
  const options = (Array.isArray(poll.options) ? poll.options : []) as Array<{ text?: unknown } | null>;
  return `📊 ${lines(poll.question, ...options.map((option) => `- ${option?.text ?? ''}`))}`;
}

export function sharedContentText(message: Shared, locale: string | null | undefined): string | null {
  const sticker = message.sticker as { emoji?: string } | undefined;
  const dice = message.dice as { emoji?: string; value?: number } | undefined;
  const text = placeText(message)
    ?? contactText(message)
    ?? pollText(message)
    ?? (sticker?.emoji || null)
    ?? (dice ? `${dice.emoji ?? '🎲'} ${dice.value ?? ''}` : null);
  if (text) return text;
  if (!UNSHOWN_KINDS.some((kind) => message[kind])) return null;
  return CANNOT_SHOW[locale ?? ''] ?? CANNOT_SHOW.en;
}

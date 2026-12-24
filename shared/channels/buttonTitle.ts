/**
 * The words on a button of WhatsApp and Instagram, which have room for 20
 * characters. The worker cuts a label to fit (channels/providers); Core reads
 * the pressed button and has to know its own label again (telegram/normalize.ts).
 *
 * PURE module (no I/O): Core may not import from channels/providers.
 */

export const BUTTON_ROOM = 20;

/** A label in the room there is: whole, else up to a word's end where that keeps most of it. */
export function buttonTitle(label: string, room = BUTTON_ROOM): string {
  if (label.length <= room) return label;
  let title = '';
  for (const character of label) {
    if (title.length + character.length >= room) break;
    title += character;
  }
  const wordsEnd = label[title.length] === ' ' ? title.length : title.lastIndexOf(' ');
  return `${title.slice(0, wordsEnd > room / 2 ? wordsEnd : undefined).trimEnd()}…`;
}

/** Whether a button that reads `title` is the one made of `label`; until December 2026 a label was just cut. */
export function isButtonOf(label: string, title: string): boolean {
  return [label, buttonTitle(label), label.slice(0, BUTTON_ROOM).trim()].includes(title);
}

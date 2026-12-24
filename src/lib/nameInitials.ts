/**
 * The letters a visitor's or a contact's picture shows (an operator and a
 * workspace never show one: src/test/layout/noLetterAvatars.test.tsx): the
 * first of each of the first two words, or the first ones of a single word.
 * Whole characters, and only letters and digits: an emoji or a bracket in a
 * name is passed over. A name without a letter gives its first character.
 */
const LETTER_OR_DIGIT = /[\p{L}\p{N}]/u;

export function nameInitials(text: string, count = 2): string {
  const words = text.trim().split(/\s+/)
    .map((word) => Array.from(word).filter((char) => LETTER_OR_DIGIT.test(char)))
    .filter((word) => word.length > 0);
  if (!words.length) return Array.from(text.trim()).slice(0, 1).join('');
  const letters = words.length > 1 ? words.map(([first]) => first) : words[0];
  return letters.slice(0, count).join('').toUpperCase();
}

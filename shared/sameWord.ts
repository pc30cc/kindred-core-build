/**
 * When two typed names, keywords or questions are the same one: the letters
 * of the Persian and the Arabic keyboard are one letter, and case, half
 * spaces and the number of spaces do not count. Accents and the Turkish
 * dotless i do: they make another word. (A search box forgives those too:
 * src/lib/searchText.ts.)
 */

/** One spelling of the letters two keyboards write differently. */
export function oneSpelling(text: string): string {
  return text.normalize('NFC').replace(/[\u064A\u0649]/g, '\u06CC').replace(/\u0643/g, '\u06A9');
}

/** What two texts that are the same word have in common. */
export function wordKey(text: string): string {
  return oneSpelling(text)
    .replace(/\u0130/g, 'i')
    .toLowerCase()
    .replace(/[\s\u200B-\u200F]+/g, ' ')
    .trim();
}

/** Whether the list already has this word, however it is written there. */
export function hasWord(words: readonly string[], word: string): boolean {
  const key = wordKey(word);
  return words.some((other) => wordKey(other) === key);
}

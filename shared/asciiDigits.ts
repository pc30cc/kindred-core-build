/**
 * Digits as people type them. A Persian, an Arabic and a Hindi (Devanagari)
 * keyboard have their own, and a Japanese or Chinese one writes the usual ones
 * in full width: the same numbers, which are stored, checked and searched in
 * ASCII. The widget has the same rule for what a visitor types (public/widget:
 * runtime.js asciiDigits, runtime-form.js, runtime-late.js).
 */

/** Every one of them, inside a character class. */
export const ANY_DIGIT = '0-9\\u0660-\\u0669\\u06F0-\\u06F9\\u0966-\\u096F\\uFF10-\\uFF19';

/** Each digit as its ASCII one: a character for a character. */
export function asciiDigits(text: string): string {
  return text.replace(/[\u0660-\u0669\u06F0-\u06F9\u0966-\u096F\uFF10-\uFF19]/g, (digit) => {
    const at = digit.charCodeAt(0);
    return String(at >= 0x0966 && at <= 0x096f ? at - 0x0966 : at & 15);
  });
}

const SIGNS: Readonly<Record<string, string>> = { '\uff0b': '+', '\uff0d': '-', '\u2212': '-', '\u30fc': '-', '\uff08': '(', '\uff09': ')', '\uff0e': '.' };

/** What a field for a number holds (a phone, a day, a code): its signs too, as a Japanese keyboard writes them between digits, ＋８１（３）１２３４－５６７８. */
export function asciiNumber(text: string): string {
  return asciiDigits(text).replace(/[\uff0b\uff0d\u2212\u30fc\uff08\uff09\uff0e]/g, (sign) => SIGNS[sign]);
}

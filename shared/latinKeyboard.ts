/**
 * Text typed on a Persian keyboard layout, read as the same keys of a US
 * QWERTY layout: a browser cannot switch the OS keyboard. Used for the
 * fields that must stay Latin.
 *
 * E-mail fields drop whatever has no Latin key (toLatinKeyboard). A password
 * never loses a character that way (canonicalPassword): what has no key stays
 * as typed. The server hashes a password in that form, whatever screen or app
 * it came from, and checks a typed one with passwordForms
 * (server/services/auth/password.ts), so the same keystrokes open the account
 * everywhere. A screen that CHECKS a password sends it as typed.
 */
const MAP: Record<string, string> = {
  'ض': 'q', 'ص': 'w', 'ث': 'e', 'ق': 'r', 'ف': 't', 'غ': 'y', 'ع': 'u', 'ه': 'i', 'خ': 'o', 'ح': 'p', 'ج': '[', 'چ': ']',
  'ش': 'a', 'س': 's', 'ی': 'd', 'ي': 'd', 'ب': 'f', 'ل': 'g', 'ا': 'h', 'ت': 'j', 'ن': 'k', 'م': 'l', 'ک': ';', 'ك': ';', 'گ': "'",
  'ظ': 'z', 'ط': 'x', 'ز': 'c', 'ر': 'v', 'ذ': 'b', 'د': 'n', 'پ': 'm', 'و': ',', '.': '.', '/': '/',
  'ژ': 'C', 'آ': 'H', 'ئ': 'm', '؟': '?', '،': ',', '؛': ';', '«': '<', '»': '>', 'ـ': '_',
  '۰': '0', '۱': '1', '۲': '2', '۳': '3', '۴': '4', '۵': '5', '۶': '6', '۷': '7', '۸': '8', '۹': '9',
  '٠': '0', '١': '1', '٢': '2', '٣': '3', '٤': '4', '٥': '5', '٦': '6', '٧': '7', '٨': '8', '٩': '9',
};

/** The number row's shifted symbols of the standard Persian layout (ISIRI 9147). */
const SHIFTED_DIGIT_ROW: Record<string, string> = {
  '\u00F7': '~', '\u066C': '@', '\u066B': '#', '\uFDFC': '$', '\u066A': '%', '\u00D7': '^',
};
const KEYS: Record<string, string> = { ...MAP, ...SHIFTED_DIGIT_ROW };

/** Bidi controls, zero-width characters and the BOM: keyboards insert them unseen; never part of a credential. */
const INVISIBLE = /[\u200B-\u200F\u061C\u202A-\u202E\u2066-\u2069\uFEFF]/g;
// Anything outside ASCII, one UTF-16 unit at a time: the same set as
// /[^\x00-\x7F]/, written without a control character in the pattern.
const NOT_ASCII = /[\u0080-\uFFFF]/g;

/** Without invisible marks, and with a non-breaking space as a plain one. */
export function stripInvisible(value: string): string {
  return value.replace(INVISIBLE, '').replace(/\u00A0/g, ' ');
}

export function toLatinKeyboard(value: string): string {
  return value.replace(INVISIBLE, '').replace(NOT_ASCII, (c) => KEYS[c] ?? '');
}

/** A password as it is stored: Latin keys where the layout has them, every other character kept. */
export function canonicalPassword(value: string): string {
  return stripInvisible(value.normalize('NFC')).replace(NOT_ASCII, (c) => KEYS[c] ?? c);
}

/**
 * The forms a stored password may have for what was typed, the likeliest
 * first: as typed (invitation, profile and the apps stored it so), the
 * canonical one, as typed without invisible marks, and without the characters
 * the web's sign-up and reset pages used to leave out. One form for plain ASCII.
 */
export function passwordForms(typed: string): string[] {
  const leftOut = typed.replace(INVISIBLE, '').replace(NOT_ASCII, (c) => MAP[c] ?? '');
  return [...new Set([typed, canonicalPassword(typed), stripInvisible(typed), leftOut])].filter((form) => form !== '');
}

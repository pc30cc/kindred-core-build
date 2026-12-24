/**
 * Lower case for text that is compared with words written in lower case.
 *
 * JavaScript lowers the Turkish capital dotted I ("İade", as a phone keyboard
 * begins a sentence) to `i` plus a combining dot, which equals no word typed
 * with a plain `i`. Here it is that plain `i`.
 */
export function lowerCaseText(text: string | null | undefined): string {
  return String(text || '').toLowerCase().replace(/i\u0307/g, 'i');
}

/**
 * A model's answer as the chat can show it. No chat surface draws Markdown
 * (the widget, the Inbox, the messengers), so the two marks a model still
 * adds are written out: `[text](address)` becomes "text: address" (the
 * address alone when the text is the address) and a pair of `**` goes.
 *
 * Nothing else is touched: lists, underscores and code stay as written, and
 * only a model's own words pass here, never a text a person wrote.
 */

/** Code, fenced or inline: what is inside it is kept to the letter. */
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]+`)/;
/** An address may hold one level of brackets; a title after it is dropped. */
const LINK = /\[([^[\]\n]*)\]\(<?((?:https?:\/\/|mailto:|tel:)(?:[^\s()<>]|\([^\s()<>]*\))+)>?(?:\s+(?:"[^"\n]*"|'[^'\n]*'))?\)/gi;
/** Around words of one line. After a letter or digit of a formula (2**3) it is no mark. */
const BOLD = /(?<![A-Za-z0-9*])\*\*(?=[^\s*])([^*\n]*[^\s*])\*\*(?!\*)/g;

const bare = (address: string) => address.trim().toLowerCase().replace(/^(?:https?:\/\/|mailto:|tel:)/, '').replace(/\/$/, '');

function plainLink(text: string, address: string): string {
  const words = text.trim();
  // An e-mail address or a phone number is read, not opened: without its scheme and options.
  const shown = /^(?:mailto|tel):/i.test(address) ? address.replace(/^[a-z]+:/i, '').replace(/[?;].*$/, '') : address;
  if (!words || bare(words) === bare(shown)) return shown;
  return /[:：]$/.test(words) ? `${words} ${shown}` : `${words}: ${shown}`;
}

export function plainAnswer(answer: string): string {
  if (!answer.includes('](') && !answer.includes('**')) return answer;
  return answer
    .split(CODE)
    .map((part, i) => (i % 2 ? part : part
      .replace(BOLD, '$1')
      .replace(LINK, (_whole, text: string, address: string) => plainLink(text, address))))
    .join('');
}

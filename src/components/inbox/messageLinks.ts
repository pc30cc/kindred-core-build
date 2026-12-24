/**
 * The web addresses in a message's text. A customer's place on the map and an
 * Instagram story reach the conversation as an address
 * (server/services/channels/messageParts.ts), and so does a product.
 *
 * What a link shows begins with the host it really opens, whatever the
 * address was dressed up as.
 */

/**
 * Up to a space, a quote, a Persian mark, an emoji, a mark that only turns the
 * direction (words may follow it without a space), or the next address written
 * right behind a comma or a bar.
 */
const ADDRESS = /https?:\/\/(?:(?![,|]https?:\/\/|(?![\u200c\u200d])\p{Cf})[^\s<>"«»“”‘’،؛؟`\p{Extended_Pictographic}\p{Regional_Indicator}])+/giu;
/** Behind an address, not of it: what ends the sentence (not `_`: an Instagram name may end with one), an emoji, and what draws nothing. */
const BEHIND = /[.,;:!?'…*\p{Extended_Pictographic}\p{Emoji_Modifier}\p{Regional_Indicator}\p{Cf}\ufe0f\u20e3]/u;
/** Draws nothing, or only a gap. The two joiners stay: Persian words are written with them. */
const UNSEEN = /(?![\u200c\u200d])[\p{Cc}\p{Cf}\p{Z}\u115f\u1160\u2800\u3164\uffa0]/gu;

type Link = { href: string; label: string };

/**
 * The address without what stands behind it, and without a bracket it did not
 * open: `(see https://a.example/b)`, but `https://a.example/b_(c)`.
 * One pass there and one back: a customer writes this text, and every operator
 * who opens the conversation reads it.
 */
function trimmed(address: string): string {
  let unopened = 0;
  for (const character of address) {
    if (character === ')' || character === ']') unopened += 1;
    else if (character === '(' || character === '[') unopened -= 1;
  }
  const characters = Array.from(address);
  let end = characters.length;
  for (; end > 0; end -= 1) {
    const last = characters[end - 1];
    if (last === ')' || last === ']') {
      if (unopened <= 0) break;
      unopened -= 1;
    } else if (!BEHIND.test(last)) break;
  }
  return characters.slice(0, end).join('');
}

/** For reading. A line break or a turned direction would let the rest pass for another address. */
function decoded(path: string): string {
  try {
    return decodeURI(path).replace(UNSEEN, encodeURIComponent);
  } catch {
    return path;
  }
}

function linkTo(href: string): Link | null {
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  return { href, label: `${url.host}${decoded(`${url.pathname}${url.search}${url.hash}`.replace(/\/$/, ''))}` };
}

export function messageParts(text: string): Array<string | Link> {
  const parts: Array<string | Link> = [];
  let end = 0;
  for (const match of text.matchAll(ADDRESS)) {
    const link = linkTo(trimmed(match[0]));
    if (!link) continue;
    if (match.index > end) parts.push(text.slice(end, match.index));
    parts.push(link);
    end = match.index + link.href.length;
  }
  if (end < text.length) parts.push(text.slice(end));
  return parts;
}

/**
 * The web addresses in a message's text. A customer's place on the map and an
 * Instagram story reach the conversation as an address
 * (server/services/channels/messageParts.ts), and so does a product.
 *
 * What a link shows begins with the host it really opens, whatever the
 * address was dressed up as.
 */

const ADDRESS = /https?:\/\/[^\s<>"«»]+/gi;
const SHOWN = 60;

type Link = { href: string; label: string };

/** Marks that end the sentence, not the address. */
function trimmed(address: string): string {
  const cut = address.replace(/[.,;:!?'،؛؟…]+$/u, '');
  // `(see https://a.example/b)`, but not `https://a.example/b_(c)`.
  return /[)\]]$/.test(cut) && !/[([]/.test(cut) ? trimmed(cut.slice(0, -1)) : cut;
}

function decoded(path: string): string {
  try {
    return decodeURI(path);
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
  const label = `${url.host}${decoded(`${url.pathname}${url.search}`.replace(/\/$/, ''))}`;
  return { href, label: label.length > SHOWN ? `${label.slice(0, SHOWN)}…` : label };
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

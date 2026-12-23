/** Blocks the editor writes; text on either side of one is on another line. */
const BLOCK = /^(P|DIV|H[1-6]|UL|OL|LI|BLOCKQUOTE|PRE|HR)$/;

/**
 * The text/plain part of a mail written in the rich text editor: what the
 * reader sees, without markup. Characters instead of entities, a blank line
 * between paragraphs, one line per list item and per line break.
 */
export function htmlToPlainText(html: string): string {
  const body = new DOMParser().parseFromString(html, 'text/html').body;
  let out = '';
  // Line breaks owed before the next text, so empty blocks add none of their own.
  let breaks = 0;

  const walk = (node: Node, inPre: boolean, inItem: boolean) => {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = node.textContent ?? '';
      const shown = inPre ? text : text.replace(/[ \t\r\n]+/g, ' ');
      const atLineStart = breaks > 0 || !out;
      const piece = atLineStart && !inPre ? shown.replace(/^ /, '') : shown;
      if (!piece) return;
      if (out) out += '\n'.repeat(breaks);
      breaks = 0;
      out += piece;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const tag = (node as Element).tagName;
    if (tag === 'BR') {
      breaks += 1;
      return;
    }
    const block = BLOCK.test(tag);
    const gap = inItem || tag === 'LI' ? 1 : 2;
    if (block) breaks = Math.max(breaks, gap);
    node.childNodes.forEach((child) => walk(child, inPre || tag === 'PRE', inItem || tag === 'LI'));
    if (block) breaks = Math.max(breaks, gap);
  };
  body.childNodes.forEach((child) => walk(child, false, false));

  return out.replace(/\u00a0/g, ' ').replace(/[ \t]+$/gm, '').trim();
}

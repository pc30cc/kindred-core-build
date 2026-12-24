/**
 * What the rich text editor cannot hold, made ready for it.
 *
 * A pasted table: the editor has none, and its cells ran together into one
 * word. Each row becomes a line of its own with ` | ` between the cells.
 */

/** Blocks a cell may hold that must stay blocks: its row is page layout, not data. */
const BLOCKS = 'h1,h2,h3,h4,h5,h6,ul,ol,pre,blockquote,hr,table';

/** `cell`'s content on one line. */
function inline(cell: HTMLElement): Node[] {
  cell.querySelectorAll('br').forEach((br) => br.replaceWith(' '));
  cell.querySelectorAll('p,div').forEach((block) => block.replaceWith(' ', ...block.childNodes, ' '));
  return [...cell.childNodes];
}

export function tablesAsLines(html: string): string {
  if (!/<table\b/i.test(html)) return html;
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const layout = new Set([...doc.querySelectorAll('tr')].filter((row) => [...row.cells].some((cell) => cell.querySelector(BLOCKS))));
  // From the innermost: a table inside a cell is lines by the time its row is read.
  for (const table of [...doc.querySelectorAll('table')].reverse()) {
    const lines: HTMLElement[] = [];
    const line = (tag: string, ...content: Array<Node | string>) => {
      const el = doc.createElement(tag);
      el.append(...content);
      if (el.textContent?.trim() || el.querySelector('hr')) lines.push(el);
    };
    if (table.caption) line('p', ...table.caption.childNodes);
    for (const row of table.rows) {
      const cells = [...row.cells];
      if (layout.has(row)) for (const cell of cells) line('div', ...cell.childNodes);
      else if (cells.some((cell) => cell.textContent?.trim())) line('p', ...cells.flatMap((cell, i) => (i ? [' | ', ...inline(cell)] : inline(cell))));
    }
    table.replaceWith(...lines);
  }
  return doc.body.innerHTML;
}

/** Whether a paste or a drop carries a picture. */
export function hasPicture(data: DataTransfer | null): boolean {
  return /<img\b/i.test(data?.getData('text/html') ?? '') || isPictureOnly(data);
}

/** Picture files and nothing to read beside them (a spreadsheet also puts a picture of its cells there). */
export function isPictureOnly(data: DataTransfer | null): boolean {
  if (!data || data.getData('text/html') || data.getData('text/plain')) return false;
  return [...data.files].some((file) => file.type.startsWith('image/'));
}

/**
 * The link an address someone typed stands for, or null when it cannot be
 * one: http, https, mailto or tel. Without a scheme `example.com/page` is a
 * web page and `name@example.com` an e-mail address; `/page` and `#part`
 * stay relative.
 */
export function linkAddress(typed: string): string | null {
  const address = typed.trim();
  if (/^[/#]/.test(address)) return /\s/.test(address) ? null : address;
  if (/^(mailto|tel):\S+$/i.test(address)) return address;
  if (/^[^\s:/@]+@[^\s:/@]+\.[^\s:/@]+$/.test(address)) return `mailto:${address}`;
  const web = /^https?:\/\//i.test(address) ? address : /^[^\s/:]+\.[^\s/:]+/.test(address) ? `https://${address}` : null;
  if (!web || /\s/.test(web)) return null;
  try {
    return new URL(web).hostname ? web : null;
  } catch {
    return null;
  }
}

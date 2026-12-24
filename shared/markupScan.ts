/**
 * Reading HTML and markdown somebody else wrote, in one pass.
 *
 * The page crawlers, the knowledge base, the shop connectors and the bot
 * channels all take tags out of text whose author we do not know. A pattern
 * like `<[^>]*>` or `<script[\s\S]*?</script>` reads to the end of the text
 * again for every opening that is never closed, so its cost grows with the
 * square of the text. The readers here walk the text once: what is not closed
 * is looked for once and never again, and the cost grows with the length only.
 *
 * PURE module: no I/O and no imports. Core, the workers and the gateway use it.
 *
 * Names given to these functions are plain element names (letters and
 * digits), from our own code. As in the patterns they replace, a name ends at
 * a word boundary: `header` also opens at `<header-drawer>`.
 */

const LETTER = /[a-zA-Z]/;
const SPACE = /\s/;

/** Whether the "<" at `at` opens or closes an element, rather than standing in a text. */
function isTag(html: string, at: number): boolean {
  return LETTER.test(html.charAt(html.charAt(at + 1) === '/' ? at + 2 : at + 1));
}

/**
 * Where the tags of one text end. The answer for the "<" at `from` is the
 * index of its ">", or -1 when no ">" follows it, so none follows a later
 * "<" either.
 *
 * A ">" inside a quoted attribute value (`title="a > b"`, `class="[&>svg]:p-2"`)
 * does not end the tag, as in a browser. When the quotes do not close, or
 * hold every ">" that follows, the tag ends at its first ">".
 */
function tagEnds(html: string): (from: number) => number {
  // The quoted values from which no end was found, each read once.
  const endless = new Set<number>();
  return (from) => {
    const first = html.indexOf('>', from + 1);
    if (first < 0) return -1;
    const read: number[] = [];
    for (let at = from + 1; at < html.length; at++) {
      const char = html.charAt(at);
      if (char === '>') return at;
      if (char !== '=') continue;
      let quote = at + 1;
      while (quote < html.length && SPACE.test(html.charAt(quote))) quote++;
      if (html.charAt(quote) !== '"' && html.charAt(quote) !== "'") {
        at = quote - 1;
        continue;
      }
      if (endless.has(quote)) break;
      read.push(quote);
      const close = html.indexOf(html.charAt(quote), quote + 1);
      if (close < 0) break;
      at = close;
    }
    for (const quote of read) endless.add(quote);
    return first;
  };
}

/** Every "<…>" of a text, up to the first ">", replaced: what `/<[^>]*>/g` finds. For text that is not a page. */
export function stripAngles(text: string, replacement: string): string {
  let out = '';
  let from = 0;
  for (let at = text.indexOf('<'); at >= 0; at = text.indexOf('<', from)) {
    const end = text.indexOf('>', at + 1);
    if (end < 0) break;
    out += text.slice(from, at) + replacement;
    from = end + 1;
  }
  return out + text.slice(from);
}

/**
 * The HTML with everything between "<" and ">" replaced, comments and
 * declarations up to their first ">" included. "<>" stays, as does a "<" with
 * no ">" after it.
 */
export function stripTags(html: string, replacement: string): string {
  const endOf = tagEnds(html);
  let out = '';
  let from = 0;
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    if (html.charAt(at + 1) === '>') continue;
    const end = isTag(html, at) ? endOf(at) : html.indexOf('>', at + 1);
    if (end < 0) break;
    out += html.slice(from, at) + replacement;
    from = end + 1;
    at = end;
  }
  return out + html.slice(from);
}

export interface HtmlTag {
  /** The element's name in lower case, as a browser reads it: up to a space, "/" or ">". */
  name: string;
  /** What follows the name, up to the ">". */
  attrs: string;
  /** `</name>` */
  closing: boolean;
}

/** Each start and end tag as `replace` answers. Comments, declarations and a bare "<" stay. */
export function replaceTags(html: string, replace: (tag: HtmlTag) => string): string {
  const endOf = tagEnds(html);
  let out = '';
  let from = 0;
  for (let at = html.indexOf('<'); at >= 0; at = html.indexOf('<', at + 1)) {
    if (!isTag(html, at)) continue;
    const end = endOf(at);
    if (end < 0) break;
    const closing = html.charAt(at + 1) === '/';
    const inside = html.slice(at + (closing ? 2 : 1), end);
    const name = /^[^\s/]*/.exec(inside)?.[0] ?? '';
    out += html.slice(from, at) + replace({ name: name.toLowerCase(), attrs: inside.slice(name.length), closing });
    from = end + 1;
    at = end;
  }
  return out + html.slice(from);
}

/**
 * The attributes of every `<name …>`, in order: the text between the name and
 * the ">".
 */
export function* startTags(html: string, name: string): Generator<string> {
  const endOf = tagEnds(html);
  const opener = new RegExp(`<${name}\\b`, 'gi');
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const end = endOf(m.index);
    if (end < 0) return;
    yield html.slice(opener.lastIndex, end);
    opener.lastIndex = end + 1;
  }
}

/** The HTML with every `<name …>` replaced; end tags stay. */
export function replaceStartTags(html: string, name: string, replacement: string): string {
  const endOf = tagEnds(html);
  const opener = new RegExp(`<${name}\\b`, 'gi');
  let out = '';
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const end = endOf(m.index);
    if (end < 0) break;
    out += html.slice(from, m.index) + replacement;
    from = end + 1;
    opener.lastIndex = from;
  }
  return out + html.slice(from);
}

/**
 * Every `<name …>` with what it holds up to the next `</name>`; what is
 * nested inside is part of it.
 */
export function* elements(html: string, name: string): Generator<{ attrs: string; inner: string }> {
  const endOf = tagEnds(html);
  const opener = new RegExp(`<${name}\\b`, 'gi');
  const closer = new RegExp(`</${name}>`, 'gi');
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const end = endOf(m.index);
    if (end < 0) return;
    const attrs = html.slice(opener.lastIndex, end);
    opener.lastIndex = end + 1;
    closer.lastIndex = end + 1;
    const close = closer.exec(html);
    if (!close) return; // nor after a later opener
    yield { attrs, inner: html.slice(end + 1, close.index) };
    opener.lastIndex = closer.lastIndex;
  }
}

/**
 * The HTML without the elements named: each opener and everything up to the
 * next closer of its own name. An opener without one stays (its tag is still
 * a tag, for stripTags to take out).
 *
 * `spaced`: also reads `< script >` and `</ script >`, which no browser does.
 */
export function removeElements(
  html: string,
  names: readonly string[],
  replacement: string,
  { spaced = false }: { spaced?: boolean } = {},
): string {
  const gap = spaced ? '\\s*' : '';
  const opener = new RegExp(`<${gap}(${names.join('|')})\\b`, 'gi');
  // One search per name; null once no closer of that name is left.
  const closers = new Map<string, RegExp | null>(
    names.map((name) => [name, new RegExp(`<${gap}/${gap}${name}${gap}>`, 'gi')]),
  );
  let out = '';
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const name = m[1].toLowerCase();
    const closer = closers.get(name);
    if (!closer) continue;
    closer.lastIndex = opener.lastIndex;
    if (!closer.exec(html)) {
      closers.set(name, null);
      continue;
    }
    out += html.slice(from, m.index) + replacement;
    from = closer.lastIndex;
    opener.lastIndex = from;
  }
  return out + html.slice(from);
}

/** The HTML without its comments; one that is never closed stays. */
export function removeComments(html: string): string {
  let out = '';
  let from = 0;
  for (let at = html.indexOf('<!--'); at >= 0; at = html.indexOf('<!--', from)) {
    const end = html.indexOf('-->', at + 4);
    if (end < 0) break;
    out += html.slice(from, at);
    from = end + 3;
  }
  return out + html.slice(from);
}

/**
 * A page split as a browser splits it before it reads the tags: `markup` is
 * the HTML without its comments, scripts, styles and templates, none of which
 * holds a tag of the page, and `scripts` are its scripts. Whichever opens
 * first holds the other: a "<!--" in a script opens no comment, and a script
 * inside a comment is none. What is never closed stays in the markup, and so
 * does a template a browser shows: the content of an element's shadow root.
 */
export function splitPage(html: string): { markup: string; scripts: { attrs: string; inner: string }[] } {
  const endOf = tagEnds(html);
  // `<style-guide>` is an element of the page's own.
  const opener = /<!--|<(script|style|template)(?=[\s/>])/gi;
  // One search per kind ('' the comments); null once no closer of it is left.
  const closers = new Map<string, RegExp | null>([
    ['', /-->/g], ['script', /<\/script\s*>/gi], ['style', /<\/style\s*>/gi], ['template', /<\/template\s*>/gi],
  ]);
  const scripts: { attrs: string; inner: string }[] = [];
  let markup = '';
  let from = 0;
  for (let m = opener.exec(html); m; m = opener.exec(html)) {
    const name = (m[1] ?? '').toLowerCase();
    const closer = closers.get(name);
    if (!closer) continue;
    // `<!-->` is a whole comment.
    const inside = name ? endOf(m.index) + 1 : m.index + 2;
    if (inside === 0) break; // no ">" is left
    const attrs = html.slice(opener.lastIndex, inside - 1);
    if (name === 'template' && attributesOf(attrs).has('shadowrootmode')) {
      opener.lastIndex = inside;
      continue;
    }
    closer.lastIndex = inside;
    const close = closer.exec(html);
    if (!close) {
      closers.set(name, null);
      continue;
    }
    if (name === 'script') scripts.push({ attrs, inner: html.slice(inside, close.index) });
    markup += html.slice(from, m.index) + (name ? ' ' : '');
    from = closer.lastIndex;
    opener.lastIndex = from;
  }
  return { markup: markup + html.slice(from), scripts };
}

/**
 * Markdown links (`[label](target)`), or images (`![label](target)`) with
 * `image`, as `replace` answers; null keeps one as it is written. The target
 * ends at the first ")". With `bare`, one with white space in it is no link.
 */
export function replaceMarkdownLinks(
  text: string,
  replace: (label: string, target: string) => string | null,
  { image = false, bare = false }: { image?: boolean; bare?: boolean } = {},
): string {
  const opener = image ? '![' : '[';
  const stop = bare ? /[)\s]/g : /\)/g;
  let end = -1; // the first stop at or after the last target read
  let out = '';
  let from = 0;
  let open = text.indexOf(opener);
  while (open >= 0) {
    // Every opener before this "]" has the same one: one look answers for all of them.
    const close = text.indexOf(']', open + opener.length);
    if (close < 0) break;
    let next = close + 1;
    if (text.charAt(close + 1) === '(') {
      if (end < close + 2) {
        stop.lastIndex = close + 2;
        end = stop.exec(text)?.index ?? -1;
        if (end < 0) break;
      }
      const link = text.charAt(end) === ')'
        ? replace(text.slice(open + opener.length, close), text.slice(close + 2, end))
        : null;
      if (link !== null) {
        out += text.slice(from, open) + link;
        from = end + 1;
        next = from;
      }
    }
    open = text.indexOf(opener, next);
  }
  return out + text.slice(from);
}

const ENTITIES = new Map(Object.entries({
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  zwnj: '\u200c', zwj: '\u200d', lrm: '\u200e', rlm: '\u200f',
  ndash: '–', mdash: '—', hellip: '…', laquo: '«', raquo: '»', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”',
  bull: '•', middot: '·', times: '×', copy: '©', reg: '®', trade: '™',
}));

/** The text its entities stand for: the common names, and every character given by its number. Decoded once. */
export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (entity[0] !== '#') return ENTITIES.get(entity.toLowerCase()) ?? match;
    const hex = entity[1] === 'x' || entity[1] === 'X';
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    const half = code >= 0xd800 && code <= 0xdfff;
    return code > 0 && code <= 0x10ffff && !half ? String.fromCodePoint(code) : match;
  });
}

const ATTRIBUTE = /([^\s/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']\S*)))?/g;

/**
 * The attributes of a tag (`attrs` of the readers above) as a browser reads
 * them: by their whole name, in lower case, with or without quotes, the first
 * of two with one name, entities decoded; '' for one without a value.
 */
export function attributesOf(attrs: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const [, written, double, single, bare] of attrs.matchAll(ATTRIBUTE)) {
    const name = written.toLowerCase();
    if (!found.has(name)) found.set(name, decodeEntities(double ?? single ?? bare ?? ''));
  }
  return found;
}

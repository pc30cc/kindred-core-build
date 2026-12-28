/**
 * A text of the workspace cut into what the model is asked, and put together
 * again (docs/visitor-widget/P2D.md §7.2). What must come back as it was is a
 * mark (shared/translationProtect.ts): links, numbers, codes and placeholders,
 * and in an article every tag, image and code block too.
 *
 * An article is cut at its headings and, past `unitChars`, between two blocks
 * or two sentences: a change in one section asks for that section again and
 * for no other. The text between two marks is plain text for the model and is
 * escaped again on its way back, so an answer can add no tag.
 *
 * `html` is what sanitizeKbArticleHtml() gives (well formed, `<` and `>`
 * escaped in texts and attributes); its output goes through it once more.
 *
 * Pure: no I/O.
 */
import { CONTENT_TRANSLATION_LIMITS, type ContentFormat } from './contentTranslation.js';
import { hasWordsToTranslate, protectText, readableParts, restoreText, type ProtectedText } from './translationProtect.js';

export interface ContentUnit {
  /** What the model gets, and what the unit's identity is made of: a changed link or number format costs nothing. */
  readonly text: string;
  /** False: no word in it, it stays as it is. */
  readonly words: boolean;
  /** Too long to send, and it cannot be cut. */
  readonly tooLong: boolean;
  /** The answer with every part back in its place; null when a part is missing, comes twice, or no longer opens and closes. */
  restore(answer: string, target: string): string | null;
}

export interface ContentUnits {
  readonly units: readonly ContentUnit[];
  /** The whole text from the restored units, in their order (a unit without words: pass null). */
  join(restored: ReadonlyArray<string | null>): string;
}

const SHIFT = /⟦(\d+)((?:\|[^⟦⟧]*)?)⟧/g;

type Piece = string | { keep: string };

/** Pieces in a row as one protected text: a string is text, `{ keep }` stays as it is (`kept`: which parts those are). */
function protectPieces(pieces: readonly Piece[]): ProtectedText & { kept: ReadonlySet<number> } {
  const parts: string[] = [];
  const kept = new Set<number>();
  let text = '';
  for (const piece of pieces) {
    if (typeof piece !== 'string') {
      kept.add(parts.length);
      parts.push(piece.keep);
      text += `⟦${parts.length}⟧`;
      continue;
    }
    const before = parts.length;
    const one = protectText(piece);
    text += one.text.replace(SHIFT, (_, n: string, shown: string) => `⟦${Number(n) + before}${shown}⟧`);
    parts.push(...one.parts);
  }
  return { text, parts, kept };
}

const PLACEHOLDER = /(\{\{[\s\S]*?\}\})/;

/** The units of a text; `html` is one of an article. */
export function contentUnits(source: string, format: ContentFormat): ContentUnits {
  if (format === 'html') return htmlUnits(source);
  const pieces = format === 'template'
    ? source.split(PLACEHOLDER).map((s, i) => (i % 2 ? { keep: s } : s))
    : [source];
  const parts = protectPieces(pieces);
  const unit: ContentUnit = {
    text: parts.text,
    words: hasWordsToTranslate(parts),
    tooLong: parts.text.length > CONTENT_TRANSLATION_LIMITS.unitMaxChars,
    restore: (answer, target) => restoreText(answer, readableParts(parts, target)),
  };
  return { units: [unit], join: ([only]) => only ?? source };
}

// ─── An article ───────────────────────────────────────────────────────────

/** The tags inside a sentence; every other tag ends one. */
const INLINE = new Set(['a', 'abbr', 'b', 'bdi', 'bdo', 'cite', 'del', 'dfn', 'em', 'i', 'img', 'ins', 'kbd', 'mark', 'q', 's', 'small', 'span', 'strike', 'strong', 'sub', 'sup', 'time', 'u', 'var', 'wbr']);
const VOID = new Set(['br', 'hr', 'img', 'col', 'wbr', 'source', 'input']);
/** Kept whole, with what is in them. */
const OPAQUE = new Set(['pre', 'code', 'kbd', 'samp']);

type Token = { kind: 'text' | 'inline' | 'block'; raw: string; heading: boolean };

const tagName = (tag: string): string => /^<\/?([a-z0-9]+)/i.exec(tag)?.[1].toLowerCase() ?? '';

function tokensOf(html: string): Token[] {
  const tokens: Token[] = [];
  const pattern = /<[^>]*>|[^<]+|</g;
  // Looked for from here on only, and not again once there is none: a page of code has thousands. (Lower-casing the
  // text would move the places: a Turkish «İ» becomes two characters.)
  const unclosed = new Set<string>();
  // Behind the last ">" no tag ends: the rest is text, and is not searched for one from each "<" in it.
  const lastEnd = html.lastIndexOf('>');
  for (let hit = pattern.exec(html); hit; hit = pattern.exec(html)) {
    if (hit.index > lastEnd) {
      tokens.push({ kind: 'text', raw: html.slice(hit.index), heading: false });
      break;
    }
    let raw = hit[0];
    const name = tagName(raw);
    if (!name) {
      tokens.push({ kind: 'text', raw, heading: false });
      continue;
    }
    if (OPAQUE.has(name) && !raw.startsWith('</') && !unclosed.has(name)) {
      const closing = new RegExp(`</${name}>`, 'gi');
      closing.lastIndex = pattern.lastIndex;
      if (closing.test(html)) {
        raw = html.slice(hit.index, closing.lastIndex);
        pattern.lastIndex = closing.lastIndex;
        tokens.push({ kind: name === 'pre' ? 'block' : 'inline', raw, heading: false });
        continue;
      }
      unclosed.add(name);
    }
    tokens.push({ kind: INLINE.has(name) ? 'inline' : 'block', raw, heading: /^<h[1-6][\s>]/i.test(raw) });
  }
  return tokens;
}

const NAMED: Readonly<Record<string, string>> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0' };

/** A text as a reader sees it; an entity this does not know stays as it is written. */
function decode(text: string): string {
  return text.replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]+));/gi, (whole, dec?: string, hex?: string, name?: string) => {
    if (name) return NAMED[name.toLowerCase()] ?? whole;
    const code = dec ? Number(dec) : parseInt(hex!, 16);
    return code > 0 && code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : whole;
  });
}
const encode = (text: string): string => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** An article as it is read: its words with a line for each block, where its links lead, and its code. */
export function readableHtml(html: string): { text: string; links: string[]; code: string[] } {
  const links: string[] = [];
  const code: string[] = [];
  let text = '';
  for (const { kind, raw } of tokensOf(html)) {
    if (kind === 'text') text += decode(raw);
    else if (OPAQUE.has(tagName(raw)) && !raw.startsWith('</')) {
      code.push(decode(raw.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim());
      text += kind === 'block' ? '\n' : ' ';
    } else {
      const link = /^<a\s(?:[^>]*\s)?href="([^"]*)"/i.exec(raw)?.[1];
      if (link) links.push(decode(link));
      if (kind === 'block') text += '\n';
    }
  }
  return { text, links, code };
}

/**
 * The tags of a piece of HTML by what they do to the page: its blocks in their
 * order, and what is closed or left open (a unit may end inside a list that
 * the next one goes on with).
 */
function shapeOf(html: string): string {
  const blocks: string[] = [];
  const open: string[] = [];
  const closed: string[] = [];
  for (const [tag] of html.matchAll(/<[^>]*>/g)) {
    const name = tagName(tag);
    if (!INLINE.has(name)) blocks.push(tag);
    if (!name || VOID.has(name) || tag.endsWith('/>')) continue;
    if (!tag.startsWith('</')) open.push(name);
    else if (open[open.length - 1] === name) open.pop();
    else closed.push(name);
  }
  return JSON.stringify([blocks, closed, open]);
}

/** Tokens between two block tags (`run`), or the block tags between two runs (`glue`). */
type Stretch = { run: boolean; tokens: Token[]; length: number; heading: boolean };

function stretchesOf(tokens: Token[]): Stretch[] {
  const out: Stretch[] = [];
  for (const token of tokens) {
    const run = token.kind !== 'block';
    let last = out[out.length - 1];
    if (!last || last.run !== run) out.push(last = { run, tokens: [], length: 0, heading: false });
    last.tokens.push(token);
    last.length += token.kind === 'text' ? token.raw.length : 4;
    last.heading ||= token.heading;
  }
  // Only spaces and empty tags between two blocks: part of what is around it.
  const merged: Stretch[] = [];
  for (const s of out) {
    const empty = s.run && s.tokens.every((t) => t.kind === 'text' && !t.raw.trim());
    const one = empty ? { ...s, run: false } : s;
    const last = merged[merged.length - 1];
    if (last && !last.run && !one.run) {
      last.tokens.push(...one.tokens);
      last.heading ||= one.heading;
    } else merged.push(one);
  }
  return merged;
}

/** A long run in parts, each ending with a sentence that is inside no tag. */
function cutRun(run: Stretch): Stretch[] {
  if (run.length <= CONTENT_TRANSLATION_LIMITS.unitChars) return [run];
  const parts: Stretch[] = [];
  let part: Stretch = { run: true, tokens: [], length: 0, heading: false };
  let depth = 0;
  const end = () => {
    if (part.tokens.length) parts.push(part);
    part = { run: true, tokens: [], length: 0, heading: false };
  };
  for (const token of run.tokens) {
    if (token.kind === 'text' && depth === 0) {
      for (const sentence of token.raw.match(/[^.!?؟。！？\n]*(?:[.!?؟。！？\n]+\s*|$)/gu) ?? []) {
        if (!sentence) continue;
        if (part.length && part.length + sentence.length > CONTENT_TRANSLATION_LIMITS.unitChars) end();
        part.tokens.push({ ...token, raw: sentence });
        part.length += sentence.length;
      }
      continue;
    }
    if (token.kind === 'inline' && !token.raw.endsWith('/>') && !VOID.has(tagName(token.raw)) && !OPAQUE.has(tagName(token.raw))) {
      depth += token.raw.startsWith('</') ? -1 : 1;
    }
    part.tokens.push(token);
    part.length += token.kind === 'text' ? token.raw.length : 4;
  }
  end();
  return parts;
}

const raw = (stretches: readonly Stretch[]): string => stretches.flatMap((s) => s.tokens.map((t) => t.raw)).join('');

function htmlUnits(html: string): ContentUnits {
  /** The text as it is put together: what stays (string), and the units by number. */
  const frame: Array<string | number> = [];
  const units: ContentUnit[] = [];
  const originals: string[] = [];
  let open: Stretch[] = [];
  let size = 0;

  const close = () => {
    // What ends a unit is a run: the blocks after it belong to nobody.
    const tail = open.length && !open[open.length - 1].run ? open.pop()! : null;
    if (open.length) {
      frame.push(units.length);
      units.push(htmlUnit(open));
      originals.push(raw(open));
    }
    if (tail) frame.push(raw([tail]));
    open = [];
    size = 0;
  };

  for (const stretch of stretchesOf(tokensOf(html))) {
    if (!stretch.run) {
      if (stretch.heading) close();
      if (open.length) open.push(stretch);
      else frame.push(raw([stretch]));
      continue;
    }
    for (const part of cutRun(stretch)) {
      if (open.length && (size + part.length > CONTENT_TRANSLATION_LIMITS.unitChars || open[open.length - 1].run)) close();
      open.push(part);
      size += part.length;
    }
  }
  close();

  return { units, join: (restored) => frame.map((f) => (typeof f === 'string' ? f : restored[f] ?? originals[f])).join('') };
}

function htmlUnit(stretches: readonly Stretch[]): ContentUnit {
  const pieces: Piece[] = [];
  let line = '';
  let tags = '';
  const flush = () => {
    if (line) pieces.push(line);
    if (tags) pieces.push({ keep: tags });
    line = tags = '';
  };
  for (const s of stretches) {
    if (s.run) {
      for (const token of s.tokens) {
        if (token.kind === 'text') {
          if (tags) flush();
          line += decode(token.raw);
        } else tags += token.raw;
      }
      continue;
    }
    // A block on a line of its own, so that the model sees where one ends.
    flush();
    pieces.push('\n', { keep: raw([s]) });
    line = '\n';
  }
  flush();

  const source = raw(stretches);
  const [before] = /^\s*/.exec(source)!;
  const [after] = /\s*$/.exec(source)!;
  const parts = protectPieces(pieces);
  return {
    text: parts.text.trim(),
    words: hasWordsToTranslate(parts),
    tooLong: parts.text.length > CONTENT_TRANSLATION_LIMITS.unitMaxChars,
    restore(answer, target) {
      const values = readableParts(parts, target).map((part, i) => (parts.kept.has(i) ? part : encode(part)));
      const text = restoreText(encode(answer.trim()), values);
      return text !== null && shapeOf(text) === shapeOf(source) ? before + text + after : null;
    },
  };
}

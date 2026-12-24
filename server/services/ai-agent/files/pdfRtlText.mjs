/**
 * The text of a PDF page with right-to-left letters, put together from its
 * glyphs.
 *
 * A PDF holds glyphs at places, no text. pdf.js hands them out in the order
 * they are drawn, which for Persian, Arabic and Hebrew is mostly their order
 * on the page from left to right: «سلام» printed by a browser comes out as
 * «مالس», in the letters' contextual shapes, and a lam-alef is turned round
 * inside every word. No question matches such a text. So the glyphs of a line
 * are put here in the order they stand in, and the line is read as its script
 * is: the Unicode bidirectional rules, backwards.
 *
 * Plain JavaScript and no import: it runs in the reader's own process
 * (pdfText.child.mjs).
 */

/** The operators of pdf.js that place text (its `OPS`, which fileParsers.test.ts compares). */
export const OPS = {
  save: 10, restore: 11, transform: 12,
  beginText: 31, setCharSpacing: 33, setWordSpacing: 34, setHScale: 35, setLeading: 36, setFont: 37,
  setTextRise: 39, moveText: 40, setLeadingMoveText: 41, setTextMatrix: 42, nextLine: 43, showText: 44,
  paintFormXObjectBegin: 74, paintFormXObjectEnd: 75,
};

const ZWNJ = '\u200c';
/** What of the Hebrew to Arabic blocks is a letter: their digits and punctuation have no direction of their own. */
const RTL_LETTER = /(?=\p{L})[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/u;
const ARABIC_LETTER = /(?=\p{L})[\u0600-\u06ff\u0750-\u077f\u08a0-\u08ff\ufb50-\ufdff\ufe70-\ufefc]/u;
const LETTER = /\p{L}/u;
const DIGIT = /\p{Nd}/u;
const MARKS_ONLY = /^\p{M}+$/u;
/** Characters without a shape; the joiner that splits a word (U+200C) is one that is read. */
const UNSEEN = /(?!\u200c)[\p{Cc}\p{Cf}]/gu;
/** Shapes and ligatures of letters, "ffi" to the last Arabic one. */
const PRESENTATION_FORM = /[\ufb00-\ufdff\ufe70-\ufefc]/gu;

/** Drawn turned round in a right-to-left line: its "(" is the glyph ")". */
const MIRRORED = new Map([...'()[]{}«»‹›<>≤≥'].map((c, i, all) => [c, all[i ^ 1]]));
const OPENS = '([{«‹';
const CLOSES = ')]}»›';

/** A page with more glyphs than this (a dense one has some 10,000) is left as pdf.js reads it. */
const MAX_GLYPHS = 500_000;

/** Whether pdf.js' text of a page has letters that are read from right to left. */
export const hasRtlLetters = (text) => RTL_LETTER.test(text);

const times = (m, n) => [
  m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5],
];

/**
 * Every glyph of a page with its place: `from`..`to` along its line and `off`
 * across it, in page units. null for a page with vertical writing or with too
 * many glyphs.
 */
function placedGlyphs({ fnArray, argsArray }, fontOf) {
  const glyphs = [];
  const withWidths = new Set();
  let state = { ctm: [1, 0, 0, 1, 0, 0], font: null, size: 0, charSpacing: 0, wordSpacing: 0, scale: 1, leading: 0, rise: 0 };
  const saved = [];
  let matrix = [1, 0, 0, 1, 0, 0];
  let line = [0, 0];
  let x = 0;
  const startAt = (dx, dy) => { line = [line[0] + dx, line[1] + dy]; x = line[0]; };

  const show = (items) => {
    const { font, scale, charSpacing, wordSpacing } = state;
    const flipped = state.size < 0 ? -1 : 1;
    const size = Math.abs(state.size);
    const step = size * (font?.fontMatrix?.[0] ?? 0.001);
    const m = times(state.ctm, matrix);
    const y = line[1] + state.rise;
    // The line's direction on the page, turned to the reader's left to right
    // when the glyphs themselves are drawn as in a mirror.
    const length = Math.hypot(m[0], m[1]) || 1;
    const turned = (m[0] * m[3] - m[1] * m[2]) * scale < 0 ? -1 : 1;
    const towards = Math.sign(scale * flipped) || 1;
    const ax = (m[0] / length) * towards * turned;
    const ay = (m[1] / length) * towards * turned;
    const height = size * Math.hypot(m[2], m[3]);
    for (const item of items) {
      if (typeof item === 'number') { x -= (item * size / 1000) * scale * flipped; continue; }
      const width = item.width * step * scale * flipped;
      if (width) withWidths.add(font);
      const text = String(item.unicode ?? '').replace(UNSEEN, '');
      if (text && height) {
        const at = (dx) => [m[0] * (x + dx) + m[2] * y + m[4], m[1] * (x + dx) + m[3] * y + m[5]];
        const [x0, y0] = at(0);
        const [x1, y1] = at(width);
        const a = x0 * ax + y0 * ay;
        const b = x1 * ax + y1 * ay;
        glyphs.push({ text, from: Math.min(a, b), to: Math.max(a, b), off: y0 * ax - x0 * ay, height, ax, ay, font });
      }
      x += width + (charSpacing + (item.isSpace ? wordSpacing : 0)) * scale;
    }
  };

  for (let i = 0; i < fnArray.length; i++) {
    const args = argsArray[i];
    switch (fnArray[i]) {
      case OPS.save: saved.push({ ...state }); break;
      case OPS.paintFormXObjectBegin:
        saved.push({ ...state });
        if (args?.[0]) state.ctm = times(state.ctm, args[0]);
        break;
      case OPS.restore:
      case OPS.paintFormXObjectEnd: state = saved.pop() ?? state; break;
      case OPS.transform: state.ctm = times(state.ctm, args); break;
      case OPS.beginText: matrix = [1, 0, 0, 1, 0, 0]; line = [0, 0]; x = 0; break;
      case OPS.setCharSpacing: state.charSpacing = args[0]; break;
      case OPS.setWordSpacing: state.wordSpacing = args[0]; break;
      case OPS.setHScale: state.scale = args[0] / 100; break;
      case OPS.setLeading: state.leading = -args[0]; break;
      case OPS.setTextRise: state.rise = args[0]; break;
      case OPS.setFont:
        state.font = fontOf(args[0]);
        state.size = args[1];
        if (state.font?.vertical) return null;
        break;
      case OPS.moveText: startAt(args[0], args[1]); break;
      case OPS.setLeadingMoveText: state.leading = args[1]; startAt(args[0], args[1]); break;
      case OPS.nextLine: startAt(0, state.leading); break;
      case OPS.setTextMatrix: matrix = args[0]; line = [0, 0]; x = 0; break;
      case OPS.showText:
        show(args[0]);
        if (glyphs.length > MAX_GLYPHS) return null;
        break;
      default:
    }
  }
  // A letter that takes no room in a font whose others do is a mark the file
  // has no character for.
  return glyphs.filter((g) => g.to > g.from || !withWidths.has(g.font) || MARKS_ONLY.test(g.text) || isGap(g));
}

/** The glyphs that follow each other on one line. A mark or a raised figure stands off it a little. */
function linesOf(glyphs) {
  const lines = [];
  let line = null;
  for (const glyph of glyphs) {
    const isMark = MARKS_ONLY.test(glyph.text);
    const near = (isMark || line?.marksOnly ? 1.2 : 0.4) * Math.max(glyph.height, line?.height ?? 0);
    if (!line || line.ax * glyph.ax + line.ay * glyph.ay < 0.999 || Math.abs(line.off - glyph.off) > near) {
      lines.push(line = { ax: glyph.ax, ay: glyph.ay, glyphs: [], marksOnly: true });
    }
    // The line lies where its letters stand, not a mark drawn before them.
    if (line.marksOnly) Object.assign(line, { off: glyph.off, height: glyph.height, marksOnly: isMark });
    line.glyphs.push(glyph);
  }
  return lines.map((l) => l.glyphs);
}

/** A space, or the joiner inside a word. */
const isGap = (glyph) => !glyph.text.trim() || glyph.text === ZWNJ;

/**
 * Puts each mark (a hamza, a vowel) on its letter. The letter is the one drawn
 * next to it, as a mark's own place says little (fonts draw it far beside its
 * origin): the one after it where a right-to-left word is drawn from left to
 * right, the one before it otherwise.
 */
function withMarks(glyphs) {
  const out = [];
  let marks = [];
  let before = null;
  const settle = (after) => {
    for (const mark of marks) {
      const isNear = (l) => l && Math.max(l.from - mark.to, mark.from - l.to) <= 0.7 * mark.height;
      const next = after && RTL_LETTER.test(after.text) && !(before && after.from < before.from);
      const letter = (next ? [after, before] : [before, after]).find(isNear);
      if (letter) letter.marks += mark.text;
    }
    marks = [];
  };
  for (const glyph of glyphs) {
    if (MARKS_ONLY.test(glyph.text)) { marks.push(glyph); continue; }
    const own = { ...glyph, marks: '' };
    out.push(own);
    if (isGap(own)) continue;
    settle(own);
    before = own;
  }
  settle(null);
  return out;
}

/**
 * The line's glyphs from left to right, cut where a column or a table cell
 * begins; `after` is what stands between a glyph and the next: a space, the
 * joiner inside a word (some makers draw it as a space that takes no room), or
 * nothing.
 */
function cellsOf(glyphs) {
  // A gap that takes no room begins where the glyph after it does.
  const place = (glyph) => (isGap(glyph) ? glyph.from - 0.1 * glyph.height : glyph.from);
  const sorted = withMarks(glyphs).sort((a, b) => place(a) - place(b));
  const items = [];
  let last = null;
  let between = [];
  for (const glyph of sorted) {
    if (isGap(glyph)) { between.push(glyph); continue; }
    const text = glyph.text + glyph.marks;
    if (last) {
      const em = Math.max(glyph.height, last.height);
      // The same glyph again at the same place: bold print made by drawing twice.
      if (last.text === text && glyph.from - last.from < 0.1 * em) continue;
      const gap = glyph.from - last.to;
      const spaced = gap > 0.16 * em
        || between.some((s) => s.text !== ZWNJ && Math.max(glyph.from - s.from, s.from - last.to) > 0.08 * em);
      Object.assign(items[items.length - 1], { after: spaced ? ' ' : between.length ? ZWNJ : '', gap, wide: gap > em });
    }
    between = [];
    items.push({ text, after: '', gap: 0, wide: false });
    last = { text, from: glyph.from, to: Math.max(glyph.to, last?.to ?? glyph.to), height: glyph.height };
  }
  // Words set apart by equal gaps are one line stretched to its full width.
  const gaps = items.filter((item) => item.after === ' ').map((item) => item.gap).sort((a, b) => a - b);
  const stretched = gaps.length > 2 && gaps[gaps.length - 1] < 1.1 * gaps[0];
  const cells = [];
  let cell = null;
  for (const item of items) {
    if (!cell) cells.push(cell = []);
    cell.push(item);
    if (item.wide && !stretched) { item.after = ''; cell = null; }
  }
  return cells;
}

const NUMBER = '\\p{Nd}+(?:[.,:/٫٬،]\\p{Nd}+)*';
const IN_ARABIC = new RegExp(`${NUMBER}|[^]`, 'gu');
const OUTSIDE_ARABIC = new RegExp(`${NUMBER}(?:[+-]${NUMBER})*|[^]`, 'gu');
const NUMBER_CHAIN = /(?<!\p{Nd})(?:\+?\p{Nd}+(?:[ -]\p{Nd}+)+|\+\p{Nd}+)/gu;
const AREA_CODE = /^[0\u0660\u06f0]\p{Nd}{2}/u;

/**
 * Whether numbers in a row stand from left to right, as a phone number set
 * apart in a right-to-left line does: only then is its plus or its area code
 * on the left.
 */
function isLeftToRight(chain) {
  const parts = chain.split(/[ -]/);
  return chain.startsWith('+') || (AREA_CODE.test(parts[0]) && !AREA_CODE.test(parts[parts.length - 1]));
}

/** Figures and signs without a letter, in reading order: each number from left to right, one number after the other from right to left. */
function numbers(shown, afterArabic) {
  const parts = [];
  let done = 0;
  const cut = (text) => { for (const part of text.match(afterArabic ? IN_ARABIC : OUTSIDE_ARABIC) ?? []) parts.push(part); };
  for (const chain of shown.matchAll(NUMBER_CHAIN)) {
    if (!isLeftToRight(chain[0])) continue;
    cut(shown.slice(done, chain.index));
    parts.push(chain[0]);
    done = chain.index + chain[0].length;
  }
  cut(shown.slice(done));
  parts.reverse();
  // A percent sign is read after its number, on whichever side it stands.
  for (let i = 0; i + 1 < parts.length; i++) {
    if (/^[%٪]$/.test(parts[i]) && DIGIT.test(parts[i + 1]) && !DIGIT.test(parts[i - 1] ?? '')) {
      [parts[i], parts[i + 1]] = [parts[i + 1], parts[i]];
      i++;
    }
  }
  return parts;
}

const shownText = (items) => items.map((item, i) => item.text + (i < items.length - 1 ? item.after : '')).join('');

/**
 * Glyphs of a right-to-left line in reading order, as pieces of text; `own`
 * marks those read from right to left, whose brackets are drawn turned round.
 */
function rightToLeft(items) {
  const pieces = [];
  const own = (text) => { if (text) pieces.push({ text, own: true }); };
  let end = items.length;
  while (end > 0) {
    let start = end - 1;
    if (RTL_LETTER.test(items[start].text)) {
      own(items[start].text);
    } else {
      while (start > 0 && !RTL_LETTER.test(items[start - 1].text)) start--;
      const stretch = items.slice(start, end);
      const strong = (item) => LETTER.test(item.text) || DIGIT.test(item.text);
      if (stretch.some((item) => LETTER.test(item.text))) {
        // Latin words, their figures and what stands between them are one
        // piece; the signs around it belong to the line.
        const first = stretch.findIndex(strong);
        let last = stretch.length - 1;
        while (!strong(stretch[last])) last--;
        for (let i = stretch.length - 1; i > last; i--) { own(stretch[i].text); own(stretch[i - 1].after); }
        pieces.push({ text: shownText(stretch.slice(first, last + 1)), own: false });
        for (let i = first - 1; i >= 0; i--) { own(stretch[i].after); own(stretch[i].text); }
      } else {
        const afterArabic = end < items.length && ARABIC_LETTER.test(items[end].text);
        numbers(shownText(stretch), afterArabic).forEach(own);
      }
    }
    if (start > 0) own(items[start - 1].after);
    end = start;
  }
  return pieces;
}

/**
 * What the marks that close a word say of the line's direction: they stand
 * right behind it, with a space after them. Above 0: from right to left.
 * Inside Latin words of a right-to-left line they say nothing.
 */
function closingMarks(items) {
  let sum = 0;
  items.forEach((item, i) => {
    if (!/^[.,:;!?،؛؟]$/.test(item.text)) return;
    const left = i > 0 && !items[i - 1].after ? items[i - 1] : null;
    const right = i < items.length - 1 && !item.after ? items[i + 1] : null;
    if (right && !left) sum++;
    if (left && !right && (i === items.length - 1 || RTL_LETTER.test(left.text))) sum--;
  });
  return sum;
}

/** Whether a cell is read from right to left. `rtlPage`: most of the page is. */
function isRightToLeft(items, rtlPage) {
  const letters = items.filter((item) => LETTER.test(item.text));
  const rtl = letters.filter((item) => RTL_LETTER.test(item.text)).length;
  if (!letters.length) return rtlPage;
  const marks = closingMarks(items);
  if (!rtl) return rtlPage && marks > 0;
  if (marks) return marks > 0;
  const [first, last] = [letters[0], letters[letters.length - 1]].map((item) => RTL_LETTER.test(item.text));
  if (first && last) return true;
  return rtl >= letters.length - rtl || (rtlPage && first !== last);
}

/** A cell in reading order. */
function readCell(items, rtlPage) {
  if (isRightToLeft(items, rtlPage)) return rightToLeft(items);
  // Right-to-left words inside a left-to-right line.
  const pieces = [];
  let i = 0;
  while (i < items.length) {
    let end = i;
    if (RTL_LETTER.test(items[i].text)) {
      for (let j = i; j < items.length && !(LETTER.test(items[j].text) && !RTL_LETTER.test(items[j].text)); j++) {
        if (RTL_LETTER.test(items[j].text)) end = j;
      }
      pieces.push(...rightToLeft(items.slice(i, end + 1)));
    } else {
      while (end + 1 < items.length && !RTL_LETTER.test(items[end + 1].text)) end++;
      pieces.push({ text: shownText(items.slice(i, end + 1)), own: false });
    }
    if (end < items.length - 1) pieces.push({ text: items[end].after, own: false });
    i = end + 1;
  }
  return pieces;
}

/** 1: the first pair of brackets closes before it opens, so they are glyphs as drawn; -1: they are the text's own; 0: no pair. */
function bracketsTurned(text) {
  const lastOf = (chars) => [...chars].map((c) => text.lastIndexOf(c));
  const [lastOpening, lastClosing] = [lastOf(OPENS), lastOf(CLOSES)];
  for (let i = 0; i < text.length; i++) {
    if (lastOpening[CLOSES.indexOf(text[i])] > i) return 1;
    if (lastClosing[OPENS.indexOf(text[i])] > i) return -1;
  }
  return 0;
}

/** The letters that join on both sides, by the first of their four shapes: alone, at the end, at the start, inside. */
const FOUR_SHAPES = [
  0xfb56, 0xfb7a, 0xfb8e, 0xfb92, 0xfbfc, 0xfe89, 0xfe8f, 0xfe95, 0xfe99, 0xfe9d, 0xfea1, 0xfea5, 0xfeb1, 0xfeb5, 0xfeb9, 0xfebd,
  0xfec1, 0xfec5, 0xfec9, 0xfecd, 0xfed1, 0xfed5, 0xfed9, 0xfedd, 0xfee1, 0xfee5, 0xfee9, 0xfef1,
];
const shapes = (from, to) => FOUR_SHAPES.flatMap((first) => [first + from, first + to]).map((c) => String.fromCharCode(c)).join('');
const NEXT_LETTER = '(?=(?=\\p{L})[\\u0621-\\u06ff\\ufb50-\\ufdff\\ufe70-\\ufefc])';
const UNJOINED = new RegExp(`([${shapes(0, 1)}]\\p{M}*)${NEXT_LETTER}`, 'gu');
const JOINED = new RegExp(`[${shapes(2, 3)}]\\p{M}*${NEXT_LETTER}`, 'gu');

/** The letters themselves for the shapes a font draws them in. */
const plainLetters = (text) => text
  .replace(/[\ufe70-\ufe7f]/gu, (mark) => mark.normalize('NFKC').replace(/[ \u0640]/g, ''))
  // Fonts give the sign for "Allah" to the shape that follows its first letter.
  .replace(/(?<=[\u0627\ufe8d\ufe8e])\ufdf2/gu, '\u0644\u0644\u0647')
  .replace(PRESENTATION_FORM, (shape) => shape.normalize('NFKC'))
  // The stroke that stretches a word to the line's width is no letter.
  .replace(/(?=\u0640)(?<=\p{L}\p{M}{0,4})\u0640+(?=\p{L})/gu, '')
  .normalize('NFC');

/**
 * The text of a page: its operator list from pdf.js, `fontOf` the font object
 * behind a name in it. null when it cannot be read here (see placedGlyphs).
 */
export function rtlPageText(operators, fontOf) {
  const glyphs = placedGlyphs(operators, fontOf);
  if (!glyphs) return null;
  const count = (what) => glyphs.filter((g) => what.test(g.text)).length;
  const rtl = count(RTL_LETTER);
  const rtlPage = rtl >= count(LETTER) - rtl;

  const lines = linesOf(glyphs).map(cellsOf).filter((cells) => cells.length).map((cells) => {
    const read = cells.map((cell) => readCell(cell, rtlPage));
    const fromRight = rtlPage || read.every((pieces) => pieces.some((p) => p.own));
    return fromRight ? read.reverse() : read;
  });

  const ownText = (pieces) => pieces.filter((p) => p.own).map((p) => p.text).join('');
  const turned = lines.flat().reduce((sum, pieces) => sum + bracketsTurned(ownText(pieces)), 0);
  const text = lines.map((cells) => cells.map((pieces) => {
    const turn = (bracketsTurned(ownText(pieces)) || turned) >= 0;
    return pieces
      .map((p) => ((p.own ? turn : bracketsTurned(p.text) > 0) ? p.text.replace(/[^]/gu, (c) => MIRRORED.get(c) ?? c) : p.text))
      .join('')
      .trim();
  }).join('\t')).join('\n');

  // A letter in the shape that ends a word, with the next one right behind it:
  // the joiner between them («می‌شود») has no glyph. Not where a font names
  // every letter by that shape.
  const broken = (text.match(UNJOINED) ?? []).length;
  const joined = (text.match(JOINED) ?? []).length;
  return plainLetters(joined > 4 * broken ? text.replace(UNJOINED, `$1${ZWNJ}`) : text)
    .replace(/\u200c{2,}/g, ZWNJ)
    .replace(/\u200c(?=\s|$)|(?<=^|\s)\u200c/gm, '');
}

/**
 * The layout matrix (docs/visitor-widget/P2C.md §8.2): every visitor language
 * in every template, at phone, tablet and desktop widths. The chat and the
 * call widget's language specs run it on every push at the widths a word is
 * most likely cut at; `WIDGET_MATRIX=full` runs every width, and the call
 * widget's camera screens (.github/workflows/widget-language-matrix.yml).
 *
 * A full run keeps what it measured in `test-results/visitor-language-fit.json`,
 * for `node scripts/visitor-language-review.mjs --fit <that file>`: written
 * once every part has been measured, with the same layout and the same words,
 * so a run cut short never says that a language fits.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { widgetLayoutPrint } from '../../scripts/build/widgetLayoutPrint.mjs';
import { reviewWords } from '../../scripts/visitor-language-review.mjs';
import { VISITOR_LANGUAGE_IDS } from '../../shared/visitorLanguages';

export const FULL_MATRIX = process.env.WIDGET_MATRIX === 'full';
/** From 641px the panel is a box of one size: the wider screens differ by where it stands. */
export const CHAT_WIDTHS = FULL_MATRIX ? [320, 390, 768, 1024, 1440] : [320, 768];
export const CALL_PHONE_WIDTHS = [390, 320];
export const CALL_DESKTOP_WIDTHS = FULL_MATRIX ? [1280, 768] : [1280];

export const CHAT_TEMPLATES = ['default', 'intl', 't1', 't1-intl', 't2', 't2-intl'];
const PARTS = [...CHAT_TEMPLATES, 'call webyar', 'call respok', 'camera webyar', 'camera respok'];
const FIT_FILE = path.join(process.cwd(), 'test-results/visitor-language-fit.json');
const PARTIAL = path.join(process.cwd(), 'test-results/visitor-language-fit.part.json');

export interface Fault { lang: string; /** "home · 320" */ where: string; text: string; over: number; what: string }
export const faultLine = (f: Fault) => `${f.lang} ${f.where}: "${f.text}" +${f.over}px (${f.what})`;

interface Measured { print: string; words: Record<string, string>; parts: Record<string, Fault[]> }

/** Keeps one finished part of a full run; the last one writes the fit file. */
export function recordFit(part: string, faults: Fault[]): void {
  if (!FULL_MATRIX) return;
  if (!PARTS.includes(part)) throw new Error(`"${part}" is no part of the matrix`);
  const print = widgetLayoutPrint();
  const review = reviewWords() as Record<string, { print: string }>;
  const words = Object.fromEntries(VISITOR_LANGUAGE_IDS.map((id) => [id, review[id].print]));
  mkdirSync(path.dirname(PARTIAL), { recursive: true });
  const before = existsSync(PARTIAL) ? JSON.parse(readFileSync(PARTIAL, 'utf8')) as Measured : null;
  // A file edited meanwhile: what was measured before it belongs to another layout.
  const same = before && before.print === print && JSON.stringify(before.words) === JSON.stringify(words);
  const now: Measured = { print, words, parts: { ...(same ? before.parts : {}), [part]: faults } };
  writeFileSync(PARTIAL, JSON.stringify(now));
  if (PARTS.some((p) => !now.parts[p])) return;
  writeFileSync(FIT_FILE, `${JSON.stringify({
    at: new Date().toISOString().slice(0, 10), print,
    chat: CHAT_WIDTHS, call: [...CALL_PHONE_WIDTHS, ...CALL_DESKTOP_WIDTHS].sort((a, b) => a - b),
    languages: Object.fromEntries(VISITOR_LANGUAGE_IDS.map((id) => [id, {
      words: words[id],
      cut: PARTS.flatMap((p) => now.parts[p].filter((f) => f.lang === id).map((f) => `${p} · ${f.where} · "${f.text}" +${f.over}px`)),
    }])),
  }, null, 1)}\n`);
}

/**
 * What the automatic checks say about each visitor language, for Super
 * Admin's list (docs/visitor-widget/P2C.md §6). The server cannot run them:
 * the widget's own files, which hold the reference words, are not in its
 * image. So `scripts/visitor-language-review.mjs` runs them and writes
 * shared/visitorLanguageReview.json, which is committed with the packs;
 * src/test/widget/visitorLanguageReview.test.ts fails while it is not what
 * the packs in the tree give.
 *
 * Two parts. `words` is read from the texts alone. `fit` is measured in a
 * real browser by the layout matrix (docs/visitor-widget/P2C.md §8), so it
 * belongs to the stylesheets and templates it was measured with: `print` says
 * which, and a build with others says "not measured for this version"
 * (fitState) and never that it passed.
 *
 * Neither says that a person read the translation: that is the pack's
 * `review` ('machine' or 'native').
 *
 * Pure, without imports but types.
 */
import type { PackCheck, PackProblem } from './visitorLanguagePack.js';

/** The checks a row names, in order; `width` and `form` are told as one ("well formed"). */
export const LANGUAGE_WORD_CHECKS = ['missing', 'untranslated', 'placeholders', 'plurals', 'direction', 'width', 'form'] as const satisfies readonly PackCheck[];

export interface LanguageWordsReview {
  /** How many texts its pack has: the widgets', the AI's fixed lines and the reply e-mail. */
  total: number;
  /** Of them the same as English, each with its reason in the pack. */
  sameAsEnglish: number;
  problems: PackProblem[];
}

export interface LanguageFitReview {
  /** The day it was measured, `YYYY-MM-DD`. */
  at: string;
  /** The layout it was measured with (scripts/build/widgetLayoutPrint.mjs), and the words (`VisitorLanguageReview.print`). */
  print: string;
  words: string;
  /** The widths in px, per widget. */
  chat: number[];
  call: number[];
  /** Each word cut off, "t1 · chat · 320 · …"; [] = every word fits. */
  cut: string[];
}

export interface VisitorLanguageReview {
  /** Of the language's words in the two widgets (the AI's lines and the e-mail are in neither, so they never undo a measured layout). */
  print: string;
  words: LanguageWordsReview;
  fit: LanguageFitReview | null;
}

/** The file: registry id → its review. */
export type VisitorLanguageReviewFile = Record<string, VisitorLanguageReview>;

/** A language's review out of the file's JSON; null when it has none or it is not one. */
export function readLanguageReview(file: unknown, id: string): VisitorLanguageReview | null {
  if (!file || typeof file !== 'object' || !Object.prototype.hasOwnProperty.call(file, id)) return null;
  const review = (file as Record<string, VisitorLanguageReview | null>)[id];
  return review && typeof review.print === 'string' && Array.isArray(review.words?.problems) ? review : null;
}

export type LanguageFitState = 'fits' | 'cut' | 'stale' | 'unmeasured';

/** Whether every word fits, in the layout with `layoutPrint` (the panel's build knows its own). */
export function fitState(review: VisitorLanguageReview | null, layoutPrint: string | null | undefined): LanguageFitState {
  const fit = review?.fit;
  if (!review || !fit) return 'unmeasured';
  if (fit.words !== review.print || fit.print !== layoutPrint) return 'stale';
  return fit.cut.length ? 'cut' : 'fits';
}

/**
 * Whether a language may be published: its words were checked and none has a
 * problem. A layout that was not measured, or was with another version, is
 * told and refuses nothing.
 */
export function mayPublish(review: VisitorLanguageReview | null): boolean {
  return !!review && review.words.problems.length === 0;
}

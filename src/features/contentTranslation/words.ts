/** What a refusal of a translation of the workspace's own texts says (docs/visitor-widget/P2D.md §9), and what a text is called. */
import type { TranslationKey } from '@/i18n';
import { languageLabel, type Translate } from '@/components/inbox/translation/words';
import { isolateBidi } from '@/lib/bidi';
import { CONTENT_TRANSLATION_FAILURES, CONTENT_TRANSLATION_REFUSALS, type ContentTextView, type ContentTranslationsOverview } from '../../../shared/contentTranslation';

const CODES: ReadonlySet<string> = new Set([...CONTENT_TRANSLATION_FAILURES, ...CONTENT_TRANSLATION_REFUSALS]);

export function contentErrorWords(t: Translate, code: string | null | undefined): string {
  return t(`contentTranslation.errors.${code && CODES.has(code) ? code : 'generic'}` as TranslationKey);
}

/** A field's name, with the owner's own words in it kept apart from the sentence's direction. */
export function fieldName(t: Translate, { label }: Pick<ContentTextView, 'label'>): string {
  return t(label.key as TranslationKey, Object.fromEntries(Object.entries(label.params ?? {}).map(([key, value]) => [key, isolateBidi(value)])));
}

export const kindName = (t: Translate, kind: string) => t(`contentTranslation.kinds.${kind}` as TranslationKey);

export const languageName = (language: string, locale: string) => isolateBidi(languageLabel(language, locale));

export interface LanguageTotals { total: number; done: number; outdated: number; generated: number; reviewed: number }

/**
 * One language over some kinds. A text that is in this language itself is not
 * counted; one written in it on its own screen is done.
 */
export function languageTotals(kinds: ContentTranslationsOverview['kinds'], language: string): LanguageTotals {
  const sum = { total: 0, done: 0, outdated: 0, generated: 0, reviewed: 0 };
  for (const kind of kinds) {
    const counts = kind.counts[language] ?? {};
    sum.total += kind.total - (counts.original ?? 0);
    sum.done += (counts.published ?? 0) + (counts.own ?? 0);
    sum.outdated += counts.outdated ?? 0;
    sum.generated += counts.draft_generated ?? 0;
    sum.reviewed += counts.draft_reviewed ?? 0;
  }
  return sum;
}

/** Whether a translation of these kinds is stored: what there is to see without the plan. Words on a text's own screen are none. */
export const hasTranslations = (kinds: ContentTranslationsOverview['kinds']): boolean => kinds.some(({ counts }) => Object.values(counts)
  .some((one) => !!(one.outdated || one.draft_generated || one.draft_reviewed || one.published)));

/** A sentence that warns: marked by its box, in the page's own ink, so that it can be read. */
export const WARNING_NOTE = 'rounded-lg border border-warning/40 bg-warning/10 px-3 py-2 leading-relaxed text-foreground';

/** 44 px where fingers press it. */
export const ROW_BUTTON = 'h-11 text-xs sm:h-9';

/** The article's own page, at its translation in this language. */
export const articleTranslationPath = (screen: string, language: string) => `/${screen}${screen.includes('?') ? '&' : '?'}tab=translations&language=${encodeURIComponent(language)}`;

/** The words an editor works on: the draft, else what visitors read. */
export const storedWords = (text: ContentTextView): string => (text.draft ? text.draft.text : text.published?.text) ?? '';

/**
 * The platform's words of the forms in a visitor's language
 * (shared/widgetFormWords.ts): English, Persian and Turkish from there, every
 * other language from its pack. The language that comes back is the one the
 * words are really in.
 */
import { FORM_WORDS, type FormWordKey, type FormWordLocale } from '../../../shared/widgetFormWords.js';
import { isPackLanguage, resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { visitorPackWords } from './visitorLanguages.js';

export function visitorFormWords(language: string | null | undefined): { language: string; words: Record<FormWordKey, string> } {
  const tag = String(language || 'en').toLowerCase();
  const own = (Object.keys(FORM_WORDS) as FormWordLocale[]).find((id) => tag === id || tag.startsWith(`${id}-`));
  if (own) return { language: own, words: { ...FORM_WORDS[own] } };
  const id = resolveVisitorLanguage(tag);
  const pack = isPackLanguage(id) ? visitorPackWords(id, 'form') : null;
  // All of a pack's words or none: a form half in another language is no form.
  const whole = !!pack && Object.keys(FORM_WORDS.en).every((key) => pack[key]);
  return whole ? { language: id!, words: { ...FORM_WORDS.en, ...pack } } : { language: 'en', words: { ...FORM_WORDS.en } };
}

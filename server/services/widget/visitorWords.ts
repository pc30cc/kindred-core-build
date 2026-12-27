/**
 * The platform's words of the forms and of the guided flows in a visitor's
 * language (shared/widgetFormWords.ts, shared/widgetFlowWords.ts): English,
 * Persian and Turkish from there, every other language from its pack. The
 * language that comes back is the one the words are really in.
 */
import { FLOW_WORDS, type FlowWordKey } from '../../../shared/widgetFlowWords.js';
import { FORM_WORDS, type FormWordKey } from '../../../shared/widgetFormWords.js';
import { isPackLanguage, resolveVisitorLanguage } from '../../../shared/visitorLanguages.js';
import { visitorPackWords } from './visitorLanguages.js';

type OwnLocale = 'en' | 'fa' | 'tr';
type Words<K extends string> = { language: string; words: Record<K, string> };

function wordsIn<K extends string>(table: Readonly<Record<OwnLocale, Readonly<Record<K, string>>>>, section: 'form' | 'flow', language: string | null | undefined): Words<K> {
  const tag = String(language || 'en').toLowerCase();
  const own = (Object.keys(table) as OwnLocale[]).find((id) => tag === id || tag.startsWith(`${id}-`));
  if (own) return { language: own, words: { ...table[own] } };
  const id = resolveVisitorLanguage(tag);
  const pack = isPackLanguage(id) ? visitorPackWords(id, section) : null;
  // All of a pack's words or none: a form half in another language is no form.
  const whole = !!pack && Object.keys(table.en).every((key) => pack[key]);
  return whole ? { language: id!, words: { ...table.en, ...pack } } : { language: 'en', words: { ...table.en } };
}

export const visitorFormWords = (language: string | null | undefined): Words<FormWordKey> => wordsIn(FORM_WORDS, 'form', language);
export const visitorFlowWords = (language: string | null | undefined): Words<FlowWordKey> => wordsIn(FLOW_WORDS, 'flow', language);

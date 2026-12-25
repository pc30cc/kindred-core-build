/** What the translation of a conversation says: why it did not work, and what a language is called. */
import type { TranslationKey } from '@/i18n';
import { TRANSLATION_FAILURES, TRANSLATION_REFUSALS } from '../../../../shared/messageTranslation';
import { visitorLanguage } from '../../../../shared/visitorLanguages';

export type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

const CODES: ReadonlySet<string> = new Set([...TRANSLATION_FAILURES, ...TRANSLATION_REFUSALS]);

/** One sentence for a code of shared/messageTranslation.ts; anything else is a general one. */
export function translationErrorWords(t: Translate, code: string | null | undefined): string {
  const known = code === 'limited' ? 'rate_limited' : code && CODES.has(code) ? code : 'generic';
  return t(`messageTranslation.errors.${known}` as TranslationKey);
}

/** Whether the server refused a send because of its translation. */
export function isTranslationRefusal(code: string): boolean {
  return CODES.has(code) && code.startsWith('translation_');
}

/**
 * A language in the panel's own words ("German", «آلمانی», "Almanca"), for a
 * sentence; its own name where the browser cannot say it. A language list
 * shows own names (visitorLanguage().name).
 */
export function languageLabel(tag: string | null | undefined, locale: string): string {
  if (!tag) return '';
  const own = visitorLanguage(tag)?.name ?? tag;
  try {
    const said = new Intl.DisplayNames([locale], { type: 'language' }).of(tag);
    return said && said !== tag ? said : own;
  } catch {
    return own;
  }
}

/** How a text of a language is set; the text itself decides where the language is not one of ours. */
export function textAttributes(tag: string | null | undefined): { dir: 'ltr' | 'rtl' | 'auto'; lang?: string } {
  const language = visitorLanguage(tag);
  return language ? { dir: language.dir, lang: language.id } : { dir: 'auto', lang: tag || undefined };
}

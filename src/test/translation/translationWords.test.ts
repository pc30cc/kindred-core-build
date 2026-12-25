/**
 * What the translation of a conversation says: one sentence in each language
 * of the panel for every code the server can answer, and a language by the
 * name people use for it.
 */
import { describe, expect, it } from 'vitest';
import { messageTranslationEn, messageTranslationFa, messageTranslationTr } from '@/i18n/messageTranslation';
import { isTranslationRefusal, languageLabel, textAttributes, translationErrorWords, type Translate } from '@/components/inbox/translation/words';
import { aiErrorIsKnown } from '@/components/inbox/aiErrorWords';
import { TRANSLATION_FAILURES, TRANSLATION_REFUSALS } from '../../../shared/messageTranslation';
import { VISITOR_LANGUAGES } from '../../../shared/visitorLanguages';

const LOCALES = { en: messageTranslationEn, fa: messageTranslationFa, tr: messageTranslationTr };
const flat = (words: object, at = ''): Array<[string, string]> => Object.entries(words).flatMap(([key, value]) =>
  (typeof value === 'string' ? [[`${at}${key}`, value] as [string, string]] : flat(value as object, `${at}${key}.`)));

describe.each(Object.entries(LOCALES))('words in %s', (locale, words) => {
  it.each([...TRANSLATION_FAILURES, ...TRANSLATION_REFUSALS])('has a sentence of its own for %s', (code) => {
    const said = (words.errors as Record<string, string>)[code];
    expect(said).toBeTruthy();
    expect(said).not.toBe(words.errors.generic);
  });

  it('has every text, with the same values in it', () => {
    const values = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const own = new Map(flat(words));
    for (const [key, text] of flat(messageTranslationEn)) {
      expect(own.get(key)?.trim(), `${locale} ${key}`).toBeTruthy();
      expect(values(own.get(key)!), `${locale} ${key}`).toEqual(values(text));
      if (locale !== 'en') expect(own.get(key), `${locale} ${key}`).not.toBe(text);
    }
  });

  it('can name every language', () => {
    for (const { id } of VISITOR_LANGUAGES) expect(languageLabel(id, locale)).not.toBe(id);
  });
});

it('a code nobody knows is said in general, and the limit as the limit', () => {
  const t = ((key: string) => key) as Translate;
  expect(translationErrorWords(t, 'something_new')).toBe('messageTranslation.errors.generic');
  expect(translationErrorWords(t, null)).toBe('messageTranslation.errors.generic');
  expect(translationErrorWords(t, 'limited')).toBe('messageTranslation.errors.rate_limited');
  expect(translationErrorWords(t, 'constructor')).toBe('messageTranslation.errors.generic');
});

it('only a refusal of the translation itself is told as one when a reply is not sent', () => {
  expect(isTranslationRefusal('translation_changed')).toBe(true);
  expect(isTranslationRefusal('conversation_locked')).toBe(false);
  expect(isTranslationRefusal('plan_locked')).toBe(false);
});

it('says languages as the panel does, also one no widget speaks', () => {
  expect(languageLabel('de', 'en')).toBe('German');
  expect(languageLabel('de', 'fa')).toBe('آلمانی');
  expect(languageLabel('de', 'tr')).toBe('Almanca');
  expect(languageLabel('sv', 'en')).toBe('Swedish');
  expect(languageLabel('not a tag', 'en')).toBe('not a tag');
});

it('sets a text by its language, and by its letters where the language is not known', () => {
  expect(textAttributes('fa')).toEqual({ dir: 'rtl', lang: 'fa' });
  expect(textAttributes('de')).toEqual({ dir: 'ltr', lang: 'de' });
  expect(textAttributes('sv')).toEqual({ dir: 'auto', lang: 'sv' });
  expect(textAttributes(null)).toEqual({ dir: 'auto', lang: undefined });
});

it('the AI tools have words for a model without a price and a request already on its way', () => {
  expect(aiErrorIsKnown('billing_rate_not_configured')).toBe(true);
  expect(aiErrorIsKnown('idempotency_conflict')).toBe(true);
});

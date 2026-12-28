/** What the panel calls a kind, a state and every refusal of the workspace's own texts, in each language of the panel. */
import { describe, expect, it } from 'vitest';
import { contentTranslationEn, contentTranslationFa, contentTranslationTr } from '@/i18n/contentTranslation';
import { contentTranslationHelpEn, contentTranslationHelpFa, contentTranslationHelpTr } from '@/i18n/contentTranslationHelp';
import { CONTENT_KINDS, CONTENT_STATUSES, CONTENT_TRANSLATION_FAILURES, CONTENT_TRANSLATION_REFUSALS } from '../../../shared/contentTranslation';

const LOCALES = {
  en: { ...contentTranslationEn, help: contentTranslationHelpEn },
  fa: { ...contentTranslationFa, help: contentTranslationHelpFa },
  tr: { ...contentTranslationTr, help: contentTranslationHelpTr },
};
const flat = (words: object, at = ''): Array<[string, string]> => Object.entries(words).flatMap(([key, value]) =>
  (typeof value === 'string' ? [[`${at}${key}`, value] as [string, string]] : flat(value as object, `${at}${key}.`)));

describe.each(Object.entries(LOCALES))('words in %s', (locale, words) => {
  it('name every kind, every state and every code', () => {
    for (const { id } of CONTENT_KINDS) expect((words.kinds as Record<string, string>)[id], id).toBeTruthy();
    for (const id of CONTENT_STATUSES) expect(words.status[id], id).toBeTruthy();
    for (const code of [...CONTENT_TRANSLATION_FAILURES, ...CONTENT_TRANSLATION_REFUSALS]) {
      expect((words.errors as Record<string, string>)[code], code).toBeTruthy();
      expect((words.errors as Record<string, string>)[code], code).not.toBe(words.errors.generic);
    }
  });

  it('have every text, translated, with the same values in it', () => {
    const values = (text: string) => [...text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
    const own = new Map(flat(words));
    for (const [key, text] of flat(LOCALES.en)) {
      expect(own.get(key)?.trim(), `${locale} ${key}`).toBeTruthy();
      expect(values(own.get(key)!), `${locale} ${key}`).toEqual(values(text));
      if (locale !== 'en') expect(own.get(key), `${locale} ${key}`).not.toBe(text);
    }
  });
});

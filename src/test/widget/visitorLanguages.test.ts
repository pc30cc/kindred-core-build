/**
 * The visitor languages' rules (shared/visitorLanguages.ts): the registry,
 * how a browser's tag becomes one of them, and which one a visitor reads.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import {
  BUILT_IN_VISITOR_LANGUAGES,
  NO_VISITOR_LANGUAGE_POLICY,
  VISITOR_LANGUAGES,
  VISITOR_LANGUAGE_IDS,
  isPackLanguage,
  offeredVisitorLanguages,
  offersLanguageChoice,
  parseVisitorLanguagePolicy,
  preferredVisitorLanguage,
  publicVisitorLanguagePolicy,
  readVisitorLanguagePolicy,
  resolveVisitorLanguage,
  resolveVisitorUiLanguage,
  visitorLanguageState,
  visitorLanguagesOn,
  widgetVisitorLanguage,
  withVisitorLanguageState,
} from '../../../shared/visitorLanguages';
import { RUNTIME_LOCALES } from '../../../server/services/widget/manifest';
import { widgetLocaleFor } from '../../../server/services/widget/configSnapshot';

describe('the registry', () => {
  it('has the twenty languages, the three built-in ones being runtime.js\'s', () => {
    expect(VISITOR_LANGUAGE_IDS).toEqual(['en', 'fa', 'tr', 'ar', 'de', 'fr', 'es', 'it', 'pt-BR', 'nl', 'ru', 'uk', 'pl', 'hi', 'zh-Hans', 'ja', 'ko', 'he', 'id', 'ur']);
    expect(BUILT_IN_VISITOR_LANGUAGES).toEqual([...RUNTIME_LOCALES]);
    expect(VISITOR_LANGUAGE_IDS.filter(isPackLanguage)).toHaveLength(17);
  });

  it('every id is a canonical BCP 47 tag and every file name is its own on any disk', () => {
    for (const l of VISITOR_LANGUAGES) {
      expect(Intl.getCanonicalLocales(l.id)).toEqual([l.id]);
      expect(l.file).toBe(l.id.toLowerCase());
      expect(l.file).toMatch(/^[a-z]{2}(-[a-z]{2,4})?$/);
    }
    expect(new Set(VISITOR_LANGUAGES.map((l) => l.file)).size).toBe(VISITOR_LANGUAGES.length);
  });

  it('the direction and the script are what Unicode says, and Intl knows every tag', () => {
    for (const l of VISITOR_LANGUAGES) {
      const locale = new Intl.Locale(l.id).maximize();
      expect(locale.script, l.id).toBe(l.script);
      expect(l.dir, l.id).toBe(['Arab', 'Hebr'].includes(l.script) ? 'rtl' : 'ltr');
      expect(Intl.DateTimeFormat.supportedLocalesOf(l.intl), l.id).toHaveLength(1);
    }
  });

  it('only Persian counts in its own digits', () => {
    for (const l of VISITOR_LANGUAGES) {
      expect(new Intl.NumberFormat(l.intl).format(27), l.id).toBe(l.id === 'fa' ? '۲۷' : '27');
      expect(/[\u0660-\u0669\u06f0-\u06f9]/.test(new Intl.DateTimeFormat(l.intl).format(0)), l.id).toBe(l.id === 'fa');
    }
  });
});

describe('a browser\'s tag', () => {
  it.each([
    ['de', 'de'], ['de-AT', 'de'], ['DE_de', 'de'], ['en-GB', 'en'], ['fa-AF', 'fa'],
    ['pt', 'pt-BR'], ['pt-BR', 'pt-BR'], ['pt-PT', 'pt-BR'],
    ['zh', 'zh-Hans'], ['zh-CN', 'zh-Hans'], ['zh-SG', 'zh-Hans'], ['zh-Hans-HK', 'zh-Hans'],
    ['zh-TW', ''], ['zh-HK', ''], ['zh-MO', ''], ['zh-Hant', ''], ['zh-Hant-CN', ''],
    ['iw-IL', 'he'], ['in', 'id'], ['sv', ''], ['constructor', ''], ['', ''], ['*', ''], ['de-x-<script>', 'de'],
  ])('%s → "%s"', (tag, id) => { expect(resolveVisitorLanguage(tag)).toBe(id); });

  it('is held to a list, and anything but a string is none', () => {
    expect(resolveVisitorLanguage('de', ['fa', 'en'])).toBe('');
    for (const value of [null, undefined, 5, {}, ['de']]) expect(resolveVisitorLanguage(value)).toBe('');
  });

  it('a header is read by its q-values, past what is not offered', () => {
    const all = VISITOR_LANGUAGE_IDS;
    expect(preferredVisitorLanguage('sv, pt-PT;q=0.5, en;q=0.6', all)).toBe('en');
    expect(preferredVisitorLanguage('de;q=0, *', all)).toBe('');
    expect(preferredVisitorLanguage('de-CH,fr-CH;q=0.9', ['fr', 'en'])).toBe('fr');
  });
});

describe('a Traditional Chinese browser', () => {
  // What Chrome sends: it adds the bare language after the tag itself.
  it.each([
    ['zh-TW,zh;q=0.9,en-US;q=0.8,en;q=0.7', 'en'],
    ['zh-HK,zh-TW;q=0.9,zh;q=0.8,en-US;q=0.7,en;q=0.6', 'en'],
    ['zh-Hant-TW, zh;q=0.9, ja;q=0.8', 'ja'],
    ['zh-TW,zh;q=0.9', ''],
    // One that also names Simplified reads it.
    ['zh-TW,zh;q=0.9,zh-CN;q=0.8,en;q=0.7', 'zh-Hans'],
    ['zh-CN,zh;q=0.9,zh-TW;q=0.8,en;q=0.7', 'zh-Hans'],
    ['zh,en;q=0.7', 'zh-Hans'],
  ])('%s → "%s"', (header, id) => { expect(preferredVisitorLanguage(header, ['en', 'zh-Hans', 'ja'])).toBe(id); });
});

describe('the Super Admin\'s list', () => {
  it('is read leniently and saved strictly', () => {
    expect(readVisitorLanguagePolicy({ enabled: ['de', 'xx', 'DE', 'pt-br'], fallback: 'fr' })).toEqual({ enabled: ['de', 'pt-BR'], fallback: null });
    for (const value of [null, undefined, [], 'de', 5, { enabled: 'de' }]) expect(readVisitorLanguagePolicy(value)).toEqual(NO_VISITOR_LANGUAGE_POLICY);
    expect(parseVisitorLanguagePolicy({ enabled: ['de', 'xx'] })).toEqual({ ok: false, code: 'visitor_language_unknown' });
    expect(parseVisitorLanguagePolicy({ enabled: ['de'], fallback: 'fa' })).toEqual({ ok: false, code: 'visitor_language_fallback_not_enabled' });
    expect(parseVisitorLanguagePolicy({ enabled: ['fa', 'de'], fallback: 'fa' })).toEqual({ ok: true, policy: { enabled: ['fa', 'de'], fallback: 'fa' } });
    expect(parseVisitorLanguagePolicy({ enabled: [] })).toEqual({ ok: true, policy: NO_VISITOR_LANGUAGE_POLICY });
  });

  it('a language in preview: kept apart from the published ones, and in nothing a visitor or a workspace is given (P2C)', () => {
    const stored = { enabled: ['fa', 'de'], preview: ['fr', 'de', 'xx', 'FR'], fallback: 'fr' };
    const policy = readVisitorLanguagePolicy(stored);
    expect(policy).toEqual({ enabled: ['fa', 'de'], preview: ['fr'], fallback: null });
    expect(publicVisitorLanguagePolicy(policy)).toEqual({ enabled: ['fa', 'de'], fallback: null });
    expect(offeredVisitorLanguages(policy, ['fr', 'de'])).toEqual(['de']);
    expect(widgetVisitorLanguage({ policy, workspace: { widget_language: 'fr' }, choice: 'fr', header: 'fr' })).toEqual({ id: 'fa', options: [] });
    expect(widgetVisitorLanguage({ policy, workspace: {}, choice: 'fr', header: 'fr' })?.options).toEqual(['fa', 'de']);
    // A preview alone switches nothing on.
    const only = readVisitorLanguagePolicy({ preview: ['de'] });
    expect(visitorLanguagesOn(only)).toBe(false);
    expect(widgetVisitorLanguage({ policy: only, workspace: { widget_language: 'de' }, choice: 'de', header: 'de' })).toBeNull();
    expect(readVisitorLanguagePolicy({ enabled: [], preview: 'de' })).toEqual({ enabled: [], fallback: null });
  });

  it('a save without a preview keeps the stored one, less what it publishes; one that names it replaces it', () => {
    const stored = { preview: ['fr', 'de'] };
    expect(parseVisitorLanguagePolicy({ enabled: ['de'] }, stored)).toEqual({ ok: true, policy: { enabled: ['de'], preview: ['fr'], fallback: null } });
    expect(parseVisitorLanguagePolicy({ enabled: ['de'], preview: [], fallback: 'de' }, stored)).toEqual({ ok: true, policy: { enabled: ['de'], fallback: 'de' } });
    expect(parseVisitorLanguagePolicy({ enabled: [], preview: ['pt-br'] }, stored)).toEqual({ ok: true, policy: { enabled: [], preview: ['pt-BR'], fallback: null } });
    expect(parseVisitorLanguagePolicy({ enabled: [], preview: ['xx'] })).toEqual({ ok: false, code: 'visitor_language_preview_unknown' });
    expect(parseVisitorLanguagePolicy({ enabled: ['de'], preview: ['fr'], fallback: 'fr' })).toEqual({ ok: false, code: 'visitor_language_fallback_not_enabled' });
  });

  it('the three states of a language, one at a time', () => {
    const start = { enabled: ['fa', 'de'], preview: ['fr'], fallback: 'de' };
    expect(['de', 'fr', 'ru'].map((id) => visitorLanguageState(start, id))).toEqual(['published', 'preview', 'disabled']);
    expect(withVisitorLanguageState(start, 'fr', 'published')).toEqual({ enabled: ['fa', 'de', 'fr'], fallback: 'de' });
    expect(withVisitorLanguageState(start, 'de', 'preview')).toEqual({ enabled: ['fa'], preview: ['fr', 'de'], fallback: null });
    expect(withVisitorLanguageState(start, 'fr', 'disabled')).toEqual({ enabled: ['fa', 'de'], fallback: 'de' });
    expect(withVisitorLanguageState(start, 'de', 'published')).toBe(start);
  });

  it('bounds a workspace\'s own, and a language this build does not ship is not offered', () => {
    const policy = { enabled: ['fa', 'de', 'ja'], fallback: null };
    expect(offeredVisitorLanguages(policy, null)).toEqual(['fa', 'de', 'ja']);
    expect(offeredVisitorLanguages(policy, ['ja', 'fr', 'fa'])).toEqual(['fa', 'ja']);
    expect(offeredVisitorLanguages(policy, ['fr'])).toEqual(['fa', 'de', 'ja']);
    expect(offeredVisitorLanguages(policy, ['ja', 'fa'], (id) => id !== 'ja')).toEqual(['fa']);
  });
});

describe('the language a visitor reads', () => {
  const allowed = ['fa', 'en', 'de', 'ja'];
  const read = (input: Partial<Parameters<typeof resolveVisitorUiLanguage>[0]>) => resolveVisitorUiLanguage({ allowed, ...input });

  it('choice, browser, workspace, fallback, first, in that order', () => {
    expect(read({ choice: 'ja', header: 'de', workspaceLocale: 'en', fallback: 'fa' })).toBe('ja');
    expect(read({ choice: 'fr', header: 'de', workspaceLocale: 'en', fallback: 'fa' })).toBe('de');
    expect(read({ header: 'fr', workspaceLocale: 'en', fallback: 'de' })).toBe('en');
    expect(read({ header: 'fr', workspaceLocale: 'tr', fallback: 'de' })).toBe('de');
    expect(read({ fallback: 'tr' })).toBe('fa');
    expect(resolveVisitorUiLanguage({ allowed: [] })).toBe('en');
  });

  it('a fixed language wins over a stored choice; one the platform took away is the fallback', () => {
    expect(read({ fixed: 'de', choice: 'ja', header: 'en' })).toBe('de');
    expect(read({ fixed: 'tr', choice: 'ja', header: 'en', fallback: 'en' })).toBe('en');
    expect(read({ fixed: 'auto', choice: 'ja' })).toBe('ja');
  });

  it('a selector only with two languages or more, and no fixed one', () => {
    expect(offersLanguageChoice(['fa'], 'auto')).toBe(false);
    expect(offersLanguageChoice(['fa', 'de'], 'auto')).toBe(true);
    expect(offersLanguageChoice(['fa', 'de'], null)).toBe(true);
    expect(offersLanguageChoice(['fa', 'de'], 'de')).toBe(false);
  });

  it('nothing set up is null; a fixed language ignores the workspace\'s own list', () => {
    expect(widgetVisitorLanguage({ policy: NO_VISITOR_LANGUAGE_POLICY, workspace: { widget_language: 'de', widget_languages: ['de'] }, choice: 'de' })).toBeNull();
    const policy = { enabled: ['fa', 'de', 'ja'], fallback: 'fa' };
    expect(widgetVisitorLanguage({ policy, workspace: { widget_language: 'de', widget_languages: ['ja'] } })).toEqual({ id: 'de', options: [] });
    expect(widgetVisitorLanguage({ policy, workspace: { widget_language: 'auto', widget_languages: ['ja', 'de'] }, header: 'ja' })).toEqual({ id: 'ja', options: ['de', 'ja'] });
    expect(widgetVisitorLanguage({ policy, workspace: {}, shipped: () => false })).toBeNull();
  });

  it('with today\'s languages enabled, automatic says what it said before', () => {
    const headers = [undefined, '', 'tr-TR,tr;q=0.9,en;q=0.8', 'de,en;q=0.5', 'en;q=0.4, fa;q=0.8', 'de, *;q=0.1', 'fa;q=0', 'en-GB'];
    for (const list of [['fa'], ['en', 'tr', 'fa'], ['en', 'fa']]) {
      for (const header of headers) {
        for (const locale of ['en', 'fa', 'tr', null]) {
          for (const widget_language of ['auto', null, 'fa', 'en', 'tr']) {
            const now = widgetVisitorLanguage({ policy: { enabled: list, fallback: null }, workspace: { widget_language, locale }, header });
            expect(now?.id, JSON.stringify({ list, header, locale, widget_language })).toBe(widgetLocaleFor({ widget_language, locale }, header, list));
          }
        }
      }
    }
  });
});

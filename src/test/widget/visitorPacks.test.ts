/**
 * The seventeen visitor language packs (shared/visitorPacks/*.json), as they
 * ship: every word there, in its language's script and punctuation, short
 * enough, counting without a plural form, English only where a reason says
 * so (docs/visitor-widget/P2A.md §4 and §11). The rules themselves are
 * tested in visitorLanguagePack.test.ts, the size of a language's file in
 * templateRules.test.ts; whether a native reader would say
 * it so is not a test's to answer (`review`).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { readPack, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';
import { COUNTED, PACK_SECTIONS, packProblems, type VisitorLanguagePackFile, type WidgetWords } from '../../../shared/visitorLanguagePack';
import { VISITOR_LANGUAGES, isPackLanguage, type VisitorLanguage } from '../../../shared/visitorLanguages';

const DIR = resolve(process.cwd(), 'shared/visitorPacks');
const REFERENCE = readWidgetWords() as WidgetWords;
const LANGUAGES = VISITOR_LANGUAGES.filter((l) => isPackLanguage(l.id));

/** The commas of this one separate the six groups' names; the widget splits it there. */
const LIST = 't1x.cats';

type Word = { at: string; text: string; en: string };
function wordsOf(pack: VisitorLanguagePackFile): Word[] {
  return PACK_SECTIONS.flatMap((section) => Object.entries(REFERENCE[section].en)
    .map(([key, en]) => ({ at: `${section}.${key}`, text: pack[section]?.[key] ?? '', en })));
}
/** The words a rule finds something in, named with their text: [] is what a test wants. */
const failing = (words: Word[], bad: (text: string, word: Word) => boolean) => words.filter((w) => bad(w.text, w)).map((w) => `${w.at}: ${w.text}`);
/** A text without what is not a word of the language: placeholders, an example address, the byte units. */
const bare = (text: string) => text.replace(/\{\w+\}/g, ' ').replace(/\S+@\S+/g, ' ').replace(/^[KM]?B$/, '');

/** The letters each script writes its words in; a word in another script was left untranslated. */
const SCRIPTS: Record<string, RegExp> = {
  Latn: /\p{Script=Latin}/u,
  Cyrl: /\p{Script=Cyrillic}/u,
  Arab: /\p{Script=Arabic}/u,
  Hebr: /\p{Script=Hebrew}/u,
  Deva: /\p{Script=Devanagari}/u,
  Hans: /\p{Script=Han}/u,
  Jpan: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u,
  Kore: /\p{Script=Hangul}/u,
};
/** Latin abbreviations every language writes as they are. */
const LATIN_EVERYWHERE = /\b(?:AI|URL|SMS|HTTPS|MB|PDF)(?![A-Za-z])/g;

/**
 * Letters that look right and belong to another language of the same script.
 * Traditional characters for Simplified Chinese: the common ones of a
 * widget's words.
 */
const FOREIGN_LETTERS: Record<string, RegExp> = {
  ar: /[\u06a9\u06cc\u06af\u067e\u0686\u0698\u06c1\u06d2\u0679\u06f0-\u06f9\u0660-\u0669]/,
  ur: /[\u0643\u064a\u0649\u0629\u06f0-\u06f9\u0660-\u0669]/,
  hi: /[\u0966-\u096f]/,
  uk: /[ыэъё]/i,
  ru: /[іїєґ]/i,
  'zh-Hans': /[們這個請發開關閉線連視頻郵話號訊題間時後麥務斷錄選擇語讀寫幫員]/,
};

/** What a language never puts in a sentence, and what is written instead (§4.6). */
const PUNCTUATION: Record<string, { bad: RegExp; why: string }[]> = {
  ar: [{ bad: /[?;]|,(?!\d)/, why: '؟ ؛ ،' }],
  ur: [{ bad: /[?;]|,(?!\d)/, why: '؟ ؛ ،' }, { bad: /[\p{Script=Arabic}\p{M}]\./u, why: '۔' }],
  hi: [{ bad: /[\p{Script=Devanagari}\p{M}]\./u, why: '।' }],
  'zh-Hans': [{ bad: /[?!;:()]|,(?!\d)|\p{Script=Han}\./u, why: '？！；：（），。' }],
  ja: [{ bad: /[?!;:()]|,(?!\d)|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]\./u, why: '？！：（）、。' }],
  fr: [
    { bad: /[^\u00a0\u202f][?!:;»](?!\/\/)/, why: 'a no-break space before ? ! : ; »' },
    { bad: /«[^\u00a0\u202f]/, why: 'a no-break space after «' },
  ],
  es: [
    { bad: /^[^¿]*\?/, why: '¿ before a question' },
    { bad: /^[^¡]*!/, why: '¡ before an exclamation' },
  ],
};

it('every pack language has its file, and there is no other', () => {
  expect(LANGUAGES).toHaveLength(17);
  expect(readdirSync(DIR).sort()).toEqual(LANGUAGES.map((l) => `${l.file}.json`).sort());
});

describe.each(LANGUAGES.map((l) => [l.id, l] as const))('%s', (id, language: VisitorLanguage) => {
  const there = existsSync(resolve(DIR, `${language.file}.json`));
  const pack = (there ? readPack(id) : {}) as VisitorLanguagePackFile;
  const words = wordsOf(pack);

  it('may ship: complete, with its placeholders, not English, not too long, no word that changes with a number', () => {
    expect(there, `shared/visitorPacks/${language.file}.json`).toBe(true);
    expect(packProblems(pack, REFERENCE, id).map((p) => `${p.at}: ${p.problem}`)).toEqual([]);
  });

  it('says honestly that no native reader has read it', () => {
    expect(pack.review).toBe('machine');
  });

  it('keeps few words of English, each with a reason', () => {
    const same = Object.entries(pack.sameAsEnglish ?? {});
    expect(same.length).toBeLessThanOrEqual(25);
    for (const [at, why] of same) expect(why.trim().length, at).toBeGreaterThan(9);
  });

  it('names no unit it does not use, and counts with the same text for every plural form', () => {
    const counted = words.filter((w) => COUNTED[w.at]);
    expect(counted.length).toBe(Object.keys(COUNTED).length);
    const after = words.map((w) => w.text).filter((text) => /\{\w+\}/.test(text)).join('\n');
    for (const unit of pack.units ?? []) {
      expect(new RegExp(`\\}[\\s\\u00a0\\u202f-]*${unit.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}`).test(after), `unit "${unit}"`).toBe(true);
    }
    // One sentence serves 1, 2, 5, 21…: it holds the number once and nothing else of it.
    for (const w of counted) expect(w.text.split(`{${COUNTED[w.at]}}`), w.at).toHaveLength(2);
  });

  it('is written in its own script', () => {
    const own = SCRIPTS[language.script];
    // "Powered by" stands before the brand's Latin name, as other products
    // write it: kept in English where the pack says so, and that line alone.
    const credit = ['core.poweredBy', 'call.powered_by'].filter((at) => at in (pack.sameAsEnglish ?? {}));
    expect(failing(words, (text, w) => {
      if (credit.includes(w.at)) return text !== w.en;
      const letters = [...bare(text).replace(LATIN_EVERYWHERE, '')].filter((ch) => /\p{L}/u.test(ch));
      return letters.some((ch) => !own.test(ch));
    })).toEqual([]);
    const foreign = FOREIGN_LETTERS[id];
    if (foreign) expect(failing(words, (text) => foreign.test(bare(text)))).toEqual([]);
  });

  it('is punctuated as the language is', () => {
    for (const { bad, why } of PUNCTUATION[id] ?? []) {
      expect(failing(words, (text, w) => w.at !== LIST && bad.test(bare(text))), why).toEqual([]);
    }
    expect(failing(words, (text) => /\.\.\.|\s{2}|[\u200e\u200f\u202a-\u202e\u2066-\u2069]/.test(text)), '… as one sign, no double space, no bidi control').toEqual([]);
  });

  it('keeps what the widget takes apart: the lines, the six emoji groups, the joiners', () => {
    expect(failing(words, (text, w) => text.split('\n').length !== w.en.split('\n').length)).toEqual([]);
    const groups = pack.t1x.cats.split(',');
    expect(groups).toHaveLength(6);
    expect(new Set(groups.map((g) => g.trim())).size).toBe(6);
    for (const key of ['sep', 'semi']) expect(pack.t2[key], key).toMatch(/(?:[^\s] |[，；、。])$/);
    // Between two names: a space before it, or a language that writes none.
    expect(pack.t2.and).toMatch(['Hans', 'Jpan'].includes(language.script) ? /^\S+$/ : /^\s\S/);
    // The panel cuts the reason and the colon off this one when there is no reason.
    expect(pack.call.room_failed.endsWith('{error}')).toBe(true);
    expect(pack.call.room_failed.replace('{error}', '')).toMatch(/[:：]\s?$/);
  });

  it('calls the end of a chat the same in every template', () => {
    expect(new Set([pack.core.wyEnded, pack.t1x.convEnded, pack.t2x.convClosed]).size).toBe(1);
    expect(new Set([pack.core.wyEndedBy, pack.t1x.convEndedBy, pack.t2x.convClosedBy]).size).toBe(1);
    expect(new Set([pack.core.wyPastClosed, pack.t1x.pastClosed, pack.t2x.pastClosed]).size).toBe(1);
    for (const key of ['csatTranscript', 'csatTranscriptSent', 'csatTranscriptFailed', 'csatSub', 'moreOptions', 'menuSound']) {
      expect(pack.t2x[key], key).toBe(pack.t1x[key]);
    }
  });
});

it('no pack is a copy of another, or of Persian or Turkish', () => {
  const texts = new Map<string, Word[]>(LANGUAGES.map((l) => [l.id, wordsOf((readPack(l.id) ?? {}) as VisitorLanguagePackFile)]));
  for (const id of ['fa', 'tr']) {
    texts.set(id, PACK_SECTIONS.flatMap((s) => Object.keys(REFERENCE[s].en).map((key) => ({ at: `${s}.${key}`, text: REFERENCE[s][id][key] ?? '', en: '' }))));
  }
  const ids = [...texts.keys()];
  for (const [i, a] of ids.entries()) {
    for (const b of ids.slice(i + 1)) {
      const other = texts.get(b)!;
      const equal = texts.get(a)!.filter((w, n) => w.text && w.text === other[n].text).length;
      expect(equal / other.length, `${a} and ${b}`).toBeLessThan(0.2);
    }
  }
});

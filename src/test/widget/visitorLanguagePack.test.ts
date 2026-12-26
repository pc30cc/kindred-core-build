/**
 * The pack rules (shared/visitorLanguagePack.ts) and the reference they hold
 * a pack to, read out of the widget's own files
 * (scripts/build/widgetLocales.mjs). The packs themselves are
 * visitorPacks.test.ts's.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import vm from 'node:vm';
import { chatLanguageFiles, chatPackScript, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';
import {
  COUNTED,
  PACK_SECTIONS,
  chatPackOf,
  maxTextWidth,
  packProblems,
  placeholdersOf,
  textWidth,
  wantedPlaceholders,
  type PackSection,
  type VisitorLanguagePackFile,
  type WidgetWords,
} from '../../../shared/visitorLanguagePack';
import { WIDGET_TEXT_DEFAULTS } from '../../../shared/widgetTextDefaults';
import { CHAT_TEMPLATE_TOPIC_CONTACT } from '../../../shared/chatTemplateCatalog';

const REFERENCE = readWidgetWords() as WidgetWords;

/** A pack that passes: Turkish, whose words are in the widget's files, written the way a pack must be. */
function goodPack(): VisitorLanguagePackFile {
  const pack = { id: 'ja', review: 'machine', sameAsEnglish: {}, units: [] } as unknown as VisitorLanguagePackFile;
  for (const section of PACK_SECTIONS) {
    pack[section] = Object.fromEntries(Object.entries(REFERENCE[section].en).map(([key, en]) => {
      const own = REFERENCE[section].tr[key] ?? REFERENCE[section].fa[key] ?? en;
      return [key, own];
    }));
  }
  pack.sameAsEnglish = Object.fromEntries(packProblems(pack, REFERENCE, 'ja').filter((p) => /same as English/.test(p.problem)).map((p) => [p.at, 'the same word']));
  return pack;
}
const problemsOf = (change: (pack: VisitorLanguagePackFile) => void, id = 'ja') => {
  const pack = goodPack();
  pack.id = id;
  change(pack);
  return packProblems(pack, REFERENCE, id).map((p) => `${p.at}: ${p.problem}`);
};

describe('the reference', () => {
  it('has every section in the three built-in languages, with the same placeholders', () => {
    expect(Object.keys(REFERENCE)).toEqual([...PACK_SECTIONS]);
    for (const section of PACK_SECTIONS) {
      const { en, fa, tr } = REFERENCE[section];
      expect(Object.keys(en).length, section).toBeGreaterThan(4);
      for (const [key, text] of Object.entries(en)) {
        for (const own of [fa[key], tr[key]]) {
          if (own !== undefined) expect(placeholdersOf(own), `${section}.${key}`).toBe(wantedPlaceholders(`${section}.${key}`, text));
        }
      }
    }
  });

  it('is the server\'s own tables for the words the server sends', () => {
    for (const id of ['en', 'fa', 'tr'] as const) {
      expect(REFERENCE.server[id]).toMatchObject({ ...WIDGET_TEXT_DEFAULTS[id], topicContact: CHAT_TEMPLATE_TOPIC_CONTACT[id] });
    }
    expect(REFERENCE.server.en.availOnline).toBe("We're online");
  });

  it('no renderer and its extras name two different words the same way (a page gets them as one list)', () => {
    for (const [a, b] of [['t1', 't1x'], ['t2', 't2x'], ['t1x', 'csat'], ['t1', 'csat'], ['t2x', 'csat'], ['t2', 'csat']] as Array<[PackSection, PackSection]>) {
      expect(Object.keys(REFERENCE[a].en).filter((key) => key in REFERENCE[b].en), `${a} / ${b}`).toEqual([]);
    }
  });

  it('the rating says the same in the three renderers, so a pack says it once', () => {
    const source = (name: string) => readFileSync(resolve(process.cwd(), 'public/widget', name), 'utf8');
    for (const name of ['presentation-t1-x.js', 'presentation-t2-x.js']) {
      const code = source(name);
      const keys = /var COPY_KEYS = '([^']+)'/.exec(code)![1].split(' ');
      for (const key of Object.keys(REFERENCE.csat.en)) expect(keys, `${name} ${key}`).toContain(key);
      for (const key of ['csatTitle', 'csatThanks', 'csatFailed']) expect(code, `${name} ${key}`).toContain(REFERENCE.csat.en[key].replace(/'/g, "\\'"));
    }
  });

  it('names a counted sentence only where one is', () => {
    for (const [at, name] of Object.entries(COUNTED)) {
      const [section, key] = at.split('.') as [PackSection, string];
      expect(REFERENCE[section].en[key], at).toContain(`{${name}}`);
    }
  });
});

describe('a pack', () => {
  it('that is complete has no problem', () => { expect(problemsOf(() => {})).toEqual([]); });

  it('with a word missing, empty, unknown or of another section has one', () => {
    expect(problemsOf((p) => { delete p.core.chat; })).toEqual(['core.chat: missing']);
    expect(problemsOf((p) => { p.loader.dismiss = '  '; })).toEqual(['loader.dismiss: missing']);
    expect(problemsOf((p) => { p.t1.nope = 'x'; })).toEqual(['t1.nope: the widget has no such word']);
    expect(problemsOf((p) => { delete (p as Partial<VisitorLanguagePackFile>).call; })).toContain('call: missing');
    expect(problemsOf((p) => { p.id = 'de'; })).toEqual(['pack: id is "de", not ja']);
    expect(packProblems(null, REFERENCE, 'ja')).toEqual([{ at: 'pack', check: 'form', problem: 'not an object' }]);
  });

  it('with other placeholders, markup or a stray space has one', () => {
    expect(problemsOf((p) => { p.core.kbFound = 'x'; })).toEqual(['core.kbFound: placeholders none, not {n}']);
    expect(problemsOf((p) => { p.t2.arts = '{n} makale{s}'; })).toEqual(['t2.arts: placeholders {n} {s}, not {n}']);
    expect(problemsOf((p) => { p.core.chat = '<b>x</b>'; })).toEqual(['core.chat: a control character, "<" or ">"']);
    expect(problemsOf((p) => { p.core.chat = 'x '; })).toEqual(['core.chat: space at an end']);
    expect(problemsOf((p) => { p.t2.sep = '、'; })).toEqual([]);
  });

  it('filled in with English has one, unless it says why; a reason for nothing has one too', () => {
    expect(problemsOf((p) => { p.core.help = REFERENCE.core.en.help; })).toEqual([`core.help: the same as English: "${REFERENCE.core.en.help}"`]);
    expect(problemsOf((p) => { p.core.help = REFERENCE.core.en.help; p.sameAsEnglish!['core.help'] = 'a loan word'; })).toEqual([]);
    expect(problemsOf((p) => { p.sameAsEnglish!['core.closeWidget'] = 'no'; })).toEqual(['core.closeWidget: named in sameAsEnglish, but it is not the same as English']);
  });

  it('too long for its place has one', () => {
    expect(problemsOf((p) => { p.core.chat = 'Donaudampfschifffahrtsgesellschaft'; })[0]).toMatch(/^core\.chat: too long: 34 for at most/);
    expect(textWidth('简体中文')).toBe(8);
    expect(textWidth('हिन्दी')).toBe(3);
    expect(maxTextWidth('OK')).toBe(12);
  });

  it('whose word changes with a number has one, in a language with plurals only', () => {
    const only = (id: string, change: (p: VisitorLanguagePackFile) => void) => problemsOf(change, id).filter((p) => p.startsWith('core.kbFound'));
    expect(only('ru', (p) => { p.core.kbFound = '{n} статьи'; })[0]).toMatch(/would change with the number/);
    expect(only('ru', (p) => { p.core.kbFound = 'Статей: {n}'; })).toEqual([]);
    expect(only('ru', (p) => { p.core.kbFound = '{n} мин.'; p.units = ['мин']; })).toEqual([]);
    expect(only('ja', (p) => { p.core.kbFound = '{n}件'; })).toEqual([]);
  });
});

describe('what a page gets', () => {
  it('a template\'s own word over its extras\' and the rating\'s, never over Core\'s', () => {
    const pack = goodPack();
    pack.t1.retry = 'T1'; pack.core.retry = 'CORE'; pack.csat.csatSend = 'SEND';
    const page = chatPackOf(pack, { dir: 'ltr', intl: 'ja-JP' });
    expect(page.core.retry).toBe('CORE');
    expect(page.words!.t1.retry).toBe('T1');
    for (const renderer of ['default', 't1', 't2'] as const) expect(page.words![renderer].csatSend).toBe('SEND');
    expect(page.words!.default).toEqual(pack.csat);
  });

  it('a language file fills window.__gs_i18n, whatever is in it already; the built-in ones are runtime.js\'s own words', () => {
    const window: Record<string, Record<string, { core: Record<string, string>; dir: string }>> = {};
    const files = new Map(chatLanguageFiles() as Array<[string, string]>);
    for (const file of ['en', 'fa', 'tr']) vm.runInNewContext(files.get(`runtime-i18n-${file}.js`)!, { window });
    vm.runInNewContext(chatPackScript('ja', { dir: 'ltr', intl: 'ja-JP', core: { chat: 'チャット' } }), { window });
    expect(Object.keys(window.__gs_i18n)).toEqual(['en', 'fa', 'tr', 'ja']);
    expect(window.__gs_i18n.fa.dir).toBe('rtl');
    expect({ ...window.__gs_i18n.tr.core }).toEqual({ ...REFERENCE.core.tr });
  });
});

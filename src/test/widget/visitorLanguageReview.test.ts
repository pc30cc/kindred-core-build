/**
 * What Super Admin says about each visitor language
 * (shared/visitorLanguageReview.ts and .json, docs/visitor-widget/P2C.md §6):
 * the committed file is what the packs in this tree give, each kind of fault
 * is found and named, and a measured layout is never claimed for another one.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REVIEW_FILE, buildReview, reviewWords } from '../../../scripts/visitor-language-review.mjs';
import { widgetLayoutPrint } from '../../../scripts/build/widgetLayoutPrint.mjs';
import { readPack, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';
import { directionProblem, packProblems, type VisitorLanguagePackFile, type WidgetWords } from '../../../shared/visitorLanguagePack';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../../../shared/visitorLanguages';
import { fitState, mayPublish, readLanguageReview, type VisitorLanguageReviewFile } from '../../../shared/visitorLanguageReview';

const FILE = JSON.parse(readFileSync(resolve(process.cwd(), REVIEW_FILE), 'utf8')) as VisitorLanguageReviewFile;
const REFERENCE = readWidgetWords() as WidgetWords;

describe('the committed review', () => {
  it('is what the packs give (else: node scripts/visitor-language-review.mjs)', () => {
    const now = reviewWords() as Record<string, unknown>;
    expect(Object.keys(FILE)).toEqual([...VISITOR_LANGUAGE_IDS]);
    expect(Object.fromEntries(Object.entries(FILE).map(([id, { print, words }]) => [id, { print, words }]))).toEqual(now);
  });

  it('has no word with a problem, so every language may be published', () => {
    for (const id of VISITOR_LANGUAGE_IDS) {
      const review = readLanguageReview(FILE, id);
      expect(review?.words.problems, id).toEqual([]);
      expect(review?.words.total).toBeGreaterThan(600);
      expect(mayPublish(review), id).toBe(true);
    }
    expect(readLanguageReview(FILE, 'constructor')).toBeNull();
    expect(readLanguageReview(null, 'de')).toBeNull();
    expect(mayPublish(null)).toBe(false);
  });
});

describe('each fault has its check', () => {
  const faults = (id: string, change: (pack: VisitorLanguagePackFile) => void) => {
    const pack = structuredClone(readPack(id)) as VisitorLanguagePackFile;
    change(pack);
    return packProblems(pack, REFERENCE, id, visitorLanguage(id)!).map((p) => `${p.check} ${p.at}`);
  };

  it('missing, untranslated, placeholders, plurals, direction, width, form', () => {
    expect(faults('ru', () => {})).toEqual([]);
    expect(faults('ru', (p) => { delete p.core.poweredBy; })).toEqual(['missing core.poweredBy']);
    expect(faults('ru', (p) => { p.core.availOffline = REFERENCE.core.en.availOffline; }))
      .toEqual(['untranslated core.availOffline']);
    expect(faults('ru', (p) => { p.core.kbFound = 'Найдено'; })).toEqual(['placeholders core.kbFound']);
    expect(faults('ru', (p) => { p.core.kbFound = '{n} статей'; })).toEqual(['plurals core.kbFound']);
    expect(faults('ru', (p) => { p.core.availOffline = 'Сейчас offline مرحبا'; })).toEqual(['direction core.availOffline']);
    expect(faults('ru', (p) => { p.core.close = 'Закрыть это окно прямо сейчас и насовсем'; })).toEqual(['width core.close']);
    expect(faults('ru', (p) => { p.core.close = ' Закрыть'; })).toEqual(['form core.close']);
  });

  it('direction: a word without a letter of the language\'s script, the wrong script, a direction mark', () => {
    const ar = visitorLanguage('ar')!; const ja = visitorLanguage('ja')!; const de = visitorLanguage('de')!;
    expect(directionProblem('Send', ar)).toMatch(/Arab/);
    expect(directionProblem('WhatsApp', ar, true)).toBe('');
    expect(directionProblem('أرسل {name}', ar)).toBe('');
    expect(directionProblem('{n}', ar)).toBe('');
    expect(directionProblem('\u202eأرسل', ar)).toMatch(/control/);
    expect(directionProblem('Senden سلام', de)).toMatch(/right-to-left/);
    expect(directionProblem('Senden', de)).toBe('');
    expect(directionProblem('送信', ja)).toBe('');
    expect(directionProblem('Send', ja)).toMatch(/Jpan/);
  });
});

describe('the measured layout', () => {
  const measured = (over: Record<string, unknown> = {}) => buildReview({
    before: FILE,
    fit: { at: '2026-12-25', print: 'aaaa', chat: [320, 768], call: [320], languages: { de: { words: FILE.de.print, cut: [], ...over } } },
  }) as VisitorLanguageReviewFile;

  it('is taken in for the languages measured, and kept for the others and by a later reading of the words', () => {
    const next = measured();
    expect(next.de.fit).toEqual({ at: '2026-12-25', print: 'aaaa', words: FILE.de.print, chat: [320, 768], call: [320], cut: [] });
    expect(next.fr.fit).toEqual(FILE.fr.fit);
    expect((buildReview({ before: next }) as VisitorLanguageReviewFile).de.fit).toEqual(next.de.fit);
  });

  it('counts only for the layout and the words it was measured with', () => {
    expect(fitState(measured().de, 'aaaa')).toBe('fits');
    expect(fitState(measured({ cut: ['t1 · home · 320 · Senden'] }).de, 'aaaa')).toBe('cut');
    expect(fitState(measured().de, 'bbbb')).toBe('stale');
    expect(fitState(measured().de, null)).toBe('stale');
    expect(fitState(measured({ words: 'older' }).de, 'aaaa')).toBe('stale');
    expect(fitState({ ...FILE.de, fit: null }, 'aaaa')).toBe('unmeasured');
    expect(fitState(null, 'aaaa')).toBe('unmeasured');
  });

  it('a word of a widget undoes the measured layout; the AI\'s lines and the e-mail, which no widget draws, do not', () => {
    const root = mkdtempSync(join(tmpdir(), 'language-review-'));
    try {
      for (const name of ['public', 'server', 'src']) symlinkSync(resolve(process.cwd(), name), join(root, name));
      mkdirSync(join(root, 'shared'));
      for (const name of readdirSync(resolve(process.cwd(), 'shared'))) {
        if (name === 'visitorPacks') cpSync(resolve(process.cwd(), 'shared', name), join(root, 'shared', name), { recursive: true });
        else symlinkSync(resolve(process.cwd(), 'shared', name), join(root, 'shared', name));
      }
      const file = join(root, 'shared/visitorPacks/de.json');
      const printWith = (change: (pack: VisitorLanguagePackFile) => void) => {
        const pack = structuredClone(readPack('de')) as VisitorLanguagePackFile;
        change(pack);
        writeFileSync(file, JSON.stringify(pack));
        return (reviewWords(root) as VisitorLanguageReviewFile).de.print;
      };
      expect(printWith(() => {})).toBe(FILE.de.print);
      expect(printWith((p) => { p.ai.handoff = 'Einen Moment bitte.'; p.mail.subject = 'Antwort von {site}'; })).toBe(FILE.de.print);
      expect(printWith((p) => { p.core.close = 'Zu'; })).not.toBe(FILE.de.print);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('the print changes with a stylesheet, not with a hashed copy of it', () => {
    const root = mkdtempSync(join(tmpdir(), 'layout-print-'));
    try {
      cpSync('public/widget/presentation-t1.css', join(root, 'public/widget/presentation-t1.css'), { recursive: true });
      const before = widgetLayoutPrint(root);
      expect(before).toMatch(/^[0-9a-f]{12}$/);
      writeFileSync(join(root, 'public/widget/presentation-t1.0123abcd4567.css'), 'x');
      expect(widgetLayoutPrint(root)).toBe(before);
      writeFileSync(join(root, 'public/widget/presentation-t1.css'), 'x');
      expect(widgetLayoutPrint(root)).not.toBe(before);
      expect(widgetLayoutPrint(join(root, 'nothing'))).toBe('');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

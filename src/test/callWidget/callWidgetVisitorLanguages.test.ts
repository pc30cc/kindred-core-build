/**
 * @vitest-environment node
 *
 * The call widget in a visitor language that comes as a pack
 * (docs/visitor-widget/P2A.md §8): its words, direction, dates and digits
 * from `runtime-i18n-<file>.js` and the bootstrap's `i18n.languages`, its
 * switcher, and what is shown when the pack does not load. The real engine,
 * presentation and panel, with the packs a build ships.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { callLanguageFiles, readPack } from '../../../scripts/build/widgetLocales.mjs';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import { callBootstrap, closeCallWidgets, mountCallWidget, type Brand, type Mounted } from './mountCallWidget';

const FILES = new Map(callLanguageFiles() as Array<[string, string]>);
const fileOf = (id: string) => FILES.get(`runtime-i18n-${visitorLanguage(id)!.file}.js`)!;
const words = (id: string) => readPack(id)!.call as Record<string, string>;
const rows = (ids: string[]) => ids.map((id) => {
  const { name, short, dir, intl } = visitorLanguage(id)!;
  return { id, name, short, dir, intl };
});
/** The bootstrap's i18n as the server sends it once a pack language is offered. */
const i18n = (def: string, available: string[]) => ({ default_locale: def, available_locales: available, languages: rows(available) });
// Friday 2027-01-15, 14:30 in Tehran.
const NOW = Date.parse('2027-01-15T11:00:00Z');

function mount(def: string, available: string[], opts: { packs?: string[]; stored?: string; edition?: 'iran' | 'international'; loadLocale?: (id: string, cb: () => void) => void } = {}): Mounted {
  return mountCallWidget({
    edition: opts.edition ?? 'iran',
    now: NOW,
    bootstrap: { time_zone: 'Asia/Tehran', i18n: i18n(def, available) },
    // A visitor's own page, not the dashboard's preview: the pick is read and kept.
    fetch: () => new Promise(() => {}),
    mountExtra: { ...(opts.loadLocale ? { loadLocale: opts.loadLocale } : {}) },
    setup: (win) => {
      if (opts.stored) win.localStorage.setItem('ccw_locale', opts.stored);
      for (const id of opts.packs ?? []) win.eval(fileOf(id));
    },
  });
}
afterEach(() => closeCallWidgets());

describe('a call widget that speaks a pack language', () => {
  it('German: its words, left to right, its own clock and weekday, its name in the switcher', () => {
    const m = mount('de', ['de', 'fa', 'en'], { packs: ['de'] });
    m.open();
    expect(m.ctrl.locale).toBe('de');
    expect(m.root.getAttribute('lang')).toBe('de');
    expect(m.root.getAttribute('dir')).toBe('ltr');
    expect(m.ctrl.t('talk_now')).toBe(words('de').talk_now);
    expect(m.root.textContent).toContain(words('de').talk_now);
    expect(m.H()!.fmtTime('2027-01-15T13:00:00Z')).toBe('16:30');
    expect(m.H()!.fmtDay('2027-01-18T13:00:00Z')).toBe('Mo');
    expect(m.H()!.dig(12)).toBe('12');
    const pick = m.q<HTMLSelectElement>('.lang select')!;
    expect([...pick.options].map((o) => [o.value, o.textContent])).toEqual([['de', 'Deutsch'], ['fa', 'فارسی'], ['en', 'English']]);
    expect(m.q('.lang span')!.textContent).toBe('DE');
  });

  it('Arabic: right to left, Western digits, the Arabic comma', () => {
    const m = mount('ar', ['ar', 'en'], { packs: ['ar'] });
    m.open();
    expect(m.root.getAttribute('dir')).toBe('rtl');
    expect(m.H()!.fmtClock(75_000)).toBe('1:15');
    expect(m.H()!.fmtTime('2027-01-15T13:00:00Z')).toMatch(/^4:30/);
  });

  it('every word of every pack is what the widget says, on both brands\' shipped files, and no key is ever shown', () => {
    for (const shipped of ['iran', 'respok'] as Brand[]) {
      for (const name of FILES.keys()) {
        const id = ['ar', 'de', 'fr', 'es', 'it', 'pt-BR', 'nl', 'ru', 'uk', 'pl', 'hi', 'zh-Hans', 'ja', 'ko', 'he', 'id', 'ur']
          .find((x) => name === `runtime-i18n-${visitorLanguage(x)!.file}.js`)!;
        const m = mountCallWidget({ shipped, edition: shipped === 'iran' ? 'iran' : 'international', bootstrap: { i18n: i18n(id, [id]) }, setup: (win) => { win.eval(FILES.get(name)!); } });
        expect(m.ctrl.locale, name).toBe(id);
        for (const [key, word] of Object.entries(words(id))) {
          if (/\{/.test(word)) continue;
          expect(m.ctrl.t(key), `${id} ${key}`).toBe(word);
        }
        closeCallWidgets();
      }
    }
    expect(FILES.size).toBe(17);
  }, 60_000);

  it('without its pack: the first of the workspace\'s languages the widget has itself, else English', () => {
    expect(mount('de', ['de', 'tr', 'en']).ctrl.locale).toBe('tr');
    const alone = mount('de', ['de']);
    alone.open();
    expect(alone.ctrl.locale).toBe('en');
    expect(alone.root.textContent).toContain('Talk now');
    expect(alone.root.textContent).not.toMatch(/talk_now|\b[a-z]+_[a-z]+\b/);
  });

  it('asks the loader for the pack, then for the language shown in its place', () => {
    const m = mount('de', ['de', 'tr'], {});
    const engine = m.ctrl as unknown as { missingLocale(b: unknown): string | null };
    const bootstrap = callBootstrap({ i18n: i18n('pt-BR', ['pt-BR', 'tr']) });
    expect(engine.missingLocale(bootstrap)).toBe('pt-BR');
    expect(engine.missingLocale(bootstrap)).toBeNull(); // Turkish is in runtime.js
    m.win.eval(fileOf('pt-BR'));
    expect(engine.missingLocale(bootstrap)).toBeNull();
  });
});

describe('choosing it in the switcher', () => {
  it('the pack is fetched, then the widget turns; the pick is remembered by its registry id', () => {
    const asked: Array<[string, () => void]> = [];
    const m = mount('fa', ['fa', 'pt-BR', 'ar'], { loadLocale: (id, cb) => { asked.push([id, cb]); } });
    m.open();
    const pick = m.q<HTMLSelectElement>('.lang select')!;
    pick.value = 'pt-BR';
    pick.dispatchEvent(new m.win.Event('change'));
    expect(asked.map(([id]) => id)).toEqual(['pt-BR']);
    expect(m.ctrl.locale).toBe('fa'); // until its words are here
    m.win.eval(fileOf('pt-BR'));
    asked[0][1]();
    expect(m.ctrl.locale).toBe('pt-BR');
    expect(m.root.getAttribute('dir')).toBe('ltr');
    expect(m.root.textContent).toContain(words('pt-BR').talk_now);
    expect(m.win.localStorage.getItem('ccw_locale')).toBe('pt-BR');
  });

  it('a pack that does not load leaves the widget as it was, and remembers nothing', () => {
    const m = mount('fa', ['fa', 'de'], { loadLocale: (_id, cb) => cb() });
    m.open();
    m.ctrl.setLocale('de');
    expect(m.ctrl.locale).toBe('fa');
    expect(m.win.localStorage.getItem('ccw_locale')).toBeNull();
  });

  it('two quick picks: the last one wins, whichever arrives first', () => {
    const asked: Array<[string, () => void]> = [];
    const m = mount('en', ['en', 'de', 'ja'], { loadLocale: (id, cb) => { asked.push([id, cb]); } });
    m.ctrl.setLocale('de');
    m.ctrl.setLocale('ja');
    m.win.eval(fileOf('ja'));
    asked[1][1]();
    m.win.eval(fileOf('de'));
    asked[0][1]();
    expect(m.ctrl.locale).toBe('ja');
  });

  it('the next page starts in the pick, and drops one the workspace no longer offers', () => {
    expect(mount('fa', ['fa', 'zh-Hans'], { packs: ['zh-Hans'], stored: 'zh-Hans' }).ctrl.locale).toBe('zh-Hans');
    expect(mount('fa', ['fa', 'en'], { packs: ['de'], stored: 'de' }).ctrl.locale).toBe('fa');
  });
});

describe('without a visitor language list (every workspace today)', () => {
  it('a pick or a default the bootstrap does not describe is not a language of the widget', () => {
    const m = mountCallWidget({ bootstrap: { i18n: { default_locale: 'de', available_locales: ['de', 'en'] } }, setup: (win) => { win.eval(fileOf('de')); } });
    expect(m.ctrl.locale).toBe('en');
  });
});

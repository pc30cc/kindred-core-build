/**
 * @vitest-environment node
 *
 * The visitor changes the call widget's language, and the workspace's own
 * texts change with it (docs/visitor-widget/P2D.md §5.4): the shipped
 * runtime-i18n-content.js over the real engine, presentation and panel. The
 * last pick wins, no answer in 1.5 s does not hold the switch, and a language
 * whose file does not load keeps the texts it had. l.js asks for the file
 * only where the bootstrap names such a language.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { callLanguageFiles } from '../../../scripts/build/widgetLocales.mjs';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import { closeCallWidgets, mountCallWidget, type Mounted } from './mountCallWidget';

const FILES = new Map(callLanguageFiles() as Array<[string, string]>);
const CONTENT = readFileSync('public/call-widget/runtime-i18n-content.js', 'utf8');
const WS = '22222222-2222-4222-8222-222222222222';
const LANGUAGES = ['en', 'de', 'ar', 'fa'];
const department = (id: string) => [{ id: 'd1', name: `sales·${id}·`, sort_order: 0 }, { id: 'd2', name: `support·${id}·`, sort_order: 1 }];
/** GET /content: every text ends in its language. */
const contentIn = (id: string) => ({
  locale: id, display_name: `shop·${id}·`,
  departments: { voice: department(id), video: department(id), callback: department(id) },
  form: [{ id: 'topic', type: 'select', label: `topic·${id}·`, required: true, options: [{ value: 'one', label: `one·${id}·` }] }],
  custom_texts: { [id]: { talk_now: `talk·${id}·` } },
});
type Answer = { ok: boolean; json: () => Promise<unknown> };
const answered = (body: unknown, ok = true): Answer => ({ ok, json: async () => body });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };

function mount(opts: { packs?: string[]; loadLocale?: (id: string, cb: () => void) => void; respond?: (id: string) => Promise<Answer> } = {}) {
  const asked: string[] = [];
  const timers: Array<{ run: () => void; ms: number }> = [];
  const m = mountCallWidget({
    edition: 'international',
    bootstrap: {
      workspace_id: WS, content_languages: ['de'],
      i18n: { default_locale: 'en', available_locales: LANGUAGES, languages: LANGUAGES.map((id) => { const { name, short, dir, intl } = visitorLanguage(id)!; return { id, name, short, dir, intl }; }) },
      departments: contentIn('en').departments,
      config: { display_name: 'shop·en·', pre_call_form_enabled: true, pre_call_form_schema: contentIn('en').form, custom_texts: contentIn('en').custom_texts },
    },
    fetch: ((url: string) => {
      if (!url.includes('/api/call-widget/content?')) return new Promise(() => {});
      const at = new URL(url);
      expect(at.origin + at.pathname).toBe('https://api.example/api/call-widget/content');
      expect(at.searchParams.get('workspaceId')).toBe(WS);
      const id = at.searchParams.get('locale')!;
      asked.push(id);
      return opts.respond ? opts.respond(id) : Promise.resolve(answered(contentIn(id)));
    }) as never,
    mountExtra: opts.loadLocale ? { loadLocale: opts.loadLocale } : {},
    setup: (win) => { for (const id of opts.packs ?? ['de', 'ar']) win.eval(FILES.get(`runtime-i18n-${id}.js`)!); },
  });
  const real = m.win.setTimeout.bind(m.win);
  (m.win as unknown as { setTimeout: unknown }).setTimeout = (run: () => void, ms?: number) => (ms === 1500 ? timers.push({ run, ms }) : real(run, ms));
  m.win.eval(CONTENT);
  m.open();
  return { m, asked, timeout: () => timers.at(-1)!.run() };
}
const pick = (m: Mounted, id: string) => {
  const select = m.q<HTMLSelectElement>('.lang select')!;
  select.value = id;
  select.dispatchEvent(new m.win.Event('change'));
};
const marks = (m: Mounted) => [...new Set(m.root.innerHTML.match(/·\w\w·/g) ?? [])].map((x) => x.slice(1, -1));
afterEach(() => closeCallWidgets());

it('there and back: every text of the workspace is in the language spoken', async () => {
  const { m, asked } = mount();
  expect(marks(m)).toEqual(['en']);
  for (const id of ['de', 'fa', 'ar', 'en']) {
    pick(m, id);
    await settle();
    expect(m.ctrl.locale).toBe(id);
    expect(marks(m), id).toEqual([id]);
    expect(m.root.textContent).toContain(`talk·${id}·`);
    m.click('[data-action="voice"]');
    await settle();
    // The form and the departments.
    expect(m.screenId()).toMatch(/pre/);
    for (const text of ['topic', 'one', 'sales', 'support']) expect(m.screen()!.innerHTML, `${text} in ${id}`).toContain(`${text}·${id}·`);
    expect(marks(m), `${id}, the next screen`).toEqual([id]);
    m.click('.scr.on [data-action="back"]');
    await settle();
  }
  expect(asked).toEqual(['de', 'fa', 'ar', 'en']);
});

it('nothing changes before the texts are here, then all of it at once', async () => {
  let release!: (a: Answer) => void;
  const { m } = mount({ respond: () => new Promise((r) => { release = r; }) });
  pick(m, 'de');
  await settle();
  expect([m.ctrl.locale, marks(m)]).toEqual(['en', ['en']]);
  release(answered(contentIn('de')));
  await settle();
  expect([m.ctrl.locale, marks(m)]).toEqual(['de', ['de']]);
});

it('two quick picks: the last one is spoken, whichever answers first', async () => {
  const held: Record<string, (a: Answer) => void> = {};
  const { m } = mount({ respond: (id) => new Promise((r) => { held[id] = r; }) });
  pick(m, 'de');
  pick(m, 'fa');
  held.fa(answered(contentIn('fa')));
  await settle();
  held.de(answered(contentIn('de')));
  await settle();
  expect([m.ctrl.locale, marks(m)]).toEqual(['fa', ['fa']]);
});

it('no answer in 1.5 seconds: the widget switches, and the texts follow when they come', async () => {
  let release!: (a: Answer) => void;
  const { m, timeout } = mount({ respond: () => new Promise((r) => { release = r; }) });
  pick(m, 'de');
  timeout();
  expect(m.ctrl.locale).toBe('de');
  release(answered(contentIn('de')));
  await settle();
  expect(marks(m)).toEqual(['de']);
});

it.each([
  ['an error', async () => answered({ error: 'x' }, false)],
  ['no network', async () => { throw new TypeError('Failed to fetch'); }],
] as Array<[string, () => Promise<Answer>]>)('%s: the widget switches all the same, with the texts it has', async (_name, respond) => {
  const { m } = mount({ respond });
  pick(m, 'de');
  await settle();
  expect(m.ctrl.locale).toBe('de');
  expect(m.root.textContent).toContain('shop·en·');
});

it('a language whose own file comes later: its texts come with it, not before', async () => {
  let loaded!: () => void;
  const { m } = mount({ packs: ['ar'], loadLocale: (_id, cb) => { loaded = cb; } });
  pick(m, 'de');
  await settle();
  expect([m.ctrl.locale, marks(m)]).toEqual(['en', ['en']]);
  m.win.eval(FILES.get('runtime-i18n-de.js')!);
  loaded();
  expect([m.ctrl.locale, marks(m)]).toEqual(['de', ['de']]);
});

it('a language whose own file does not load, or one picked away from while it loads, changes nothing', async () => {
  let loaded!: () => void;
  const { m } = mount({ packs: ['ar'], loadLocale: (_id, cb) => { loaded = cb; } });
  pick(m, 'de');
  await settle();
  loaded();
  expect([m.ctrl.locale, marks(m)]).toEqual(['en', ['en']]);
  pick(m, 'ar');
  m.win.eval(FILES.get('runtime-i18n-de.js')!);
  loaded();
  expect(m.ctrl.locale).toBe('en');
  await settle();
  expect([m.ctrl.locale, marks(m)]).toEqual(['ar', ['ar']]);
});

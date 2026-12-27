/**
 * What a visitor downloads of the chat for what the workspace has on
 * (docs/operations/WIDGET_TEMPLATE_RULES.md §2, "Core's parts"), real
 * Chromium, the files each brand's build ships, all six templates:
 *
 *   · with everything off no part of Core and no module of an option is asked
 *     for, through home, the chat and Help;
 *   · with an option on, its part (and no other) comes with the first files,
 *     by its hashed name, once, before the panel is painted.
 *
 * The files each opening asked for are printed as they were asked.
 */
import { test, expect, type Browser } from '@playwright/test';
import { buildWidgets, LanguageSite, wordsOf, type LanguageBuild, type SiteOptions } from './harness/languageWidget';
import { CHAT_TEMPLATES as TEMPLATES } from './harness/layoutMatrix';
import { resolveChromium } from './harness/widgetHarness';
import { TicketServer } from '../src/test/widget/tickets/ticketServer';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const builds = new Map<string, LanguageBuild>();
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

/** Every file that is an option's: Core's parts and the modules drawn by them. */
const OPTIONAL = /^runtime-(part-[a-z]+|form|flow|shop|ticket|menu|window|print|lang|home|queue|i18n-.*|fab)\.(js|css)$/;
const parts = (s: LanguageSite) => s.files().filter((f) => f.startsWith('runtime-part-')).sort();

async function opened(browser: Browser, template: string, options: Partial<SiteOptions>, add?: (s: LanguageSite) => Record<string, unknown>): Promise<LanguageSite> {
  const spoken = template.includes('intl') ? 'en' : 'fa';
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
  const s = new LanguageSite(await context.newPage(), buildFor(template), { template, offered: [spoken], spoken, ...options });
  if (add) s.options.config = add(s);
  await s.route(context);
  await s.startAt(null);
  await s.visit();
  await s.open();
  await s.page.locator('gs-widget .wy-home-scroll').first().waitFor();
  await s.page.waitForLoadState('networkidle');
  return s;
}
const close = async (s: LanguageSite) => { await s.page.context().unrouteAll({ behavior: 'ignoreErrors' }); await s.page.context().close(); };

for (const template of TEMPLATES) {
  test(`${template}: nothing of an option is asked for while all are off`, async ({ browser }) => {
    const s = await opened(browser, template, {});
    for (const tab of ['chat', 'help', 'home']) {
      await s.inst(`i.setTab('${tab}')`);
      await s.page.waitForLoadState('networkidle');
    }
    console.log(`${template}, all off: ${s.files().join(' ')}`);
    expect(s.files().filter((f) => OPTIONAL.test(f))).toEqual([]);
    expect(s.errors).toEqual([]);
    await close(s);
  });

  test(`${template}: each option brings its own part, once, with the first files`, async ({ browser }) => {
    test.setTimeout(120_000);
    const spoken = template.includes('intl') ? 'en' : 'fa';
    const card = { id: 'c1', type: 'contact', items: [{ kind: 'phone', value: '+982100000000', label: 'Phone' }] };
    const cases: Array<[string, Partial<SiteOptions>, string[], ((s: LanguageSite) => Record<string, unknown>)?]> = [
      ['forms', { forms: true }, ['forms']],
      ['flows', { flows: true }, ['flows']],
      ['shop', { shop: true }, ['shop']],
      ['tickets', { tickets: { server: new TicketServer(), mode: 'both' } }, ['controls', 'forms', 'tickets']],
      ['languages', { offered: [spoken, 'de'] }, ['lang']],
      ['controls', {}, ['controls'], (s) => ({
        controls: { menu: true, window: false, end: true, export: false, words: wordsOf(spoken, 'controls'), styleUrl: s.url('runtime-menu.css') },
        modules: { ...(s.config().modules as object), menu: s.url('runtime-menu.js'), 'part-controls': s.url('runtime-part-controls.js') },
      })],
      ['home cards', {}, ['home'], (s) => ({
        homeCards: [card], homeStyleUrl: s.url('runtime-home.css'),
        modules: { ...(s.config().modules as object), home: s.url('runtime-home.js'), 'part-home': s.url('runtime-part-home.js') },
      })],
    ];
    for (const [name, options, own, add] of cases) {
      const s = await opened(browser, template, options, add);
      console.log(`${template}, ${name}: ${s.files().filter((f) => OPTIONAL.test(f)).join(' ')}`);
      expect(parts(s), name).toEqual(own.map((id) => `runtime-part-${id}.js`));
      expect(s.requests.filter((u) => u.includes('runtime-part-')).every((u) => /\.[0-9a-f]{8,12}\.js$/.test(u)), `${name}: hashed`).toBe(true);
      const all = s.files();
      const first = all.findIndex((f) => f === 'runtime-chat.js');
      expect(first, `${name}: the chat's module is Core's to ask for`).toBeGreaterThan(-1);
      expect(all.slice(first).some((f) => f.startsWith('runtime-part-')), `${name}: before Core asks for anything`).toBe(false);
      expect(s.errors, name).toEqual([]);
      await close(s);
    }
  });
}

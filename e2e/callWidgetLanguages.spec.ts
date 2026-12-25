/**
 * The call center widget in visitor languages (docs/visitor-widget/P2A.md
 * §12): every screen of the handoff's boards, desktop and phone, of both
 * editions' designs, in all twenty languages, from the files a build ships.
 * Its words come from the language's one file, in its direction, and no
 * button, label or title is cut off. SHOTS_DIR=<folder> keeps the pictures of
 * Arabic, German and Simplified Chinese.
 */
import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../shared/visitorLanguages';
import { LiveRenderer } from './harness/callScreens';
import { BRAND_INFO, BRANDS, callStates, type Brand, type JsonObject } from './harness/callScreensFixture';
import { atOnce, buildWidgets, cutWords, wordsOf, type Cut, type LanguageBuild } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const builds = new Map<Brand, LanguageBuild>();
function buildFor(brand: Brand): LanguageBuild {
  if (!builds.has(brand)) builds.set(brand, buildWidgets(BRAND_INFO[brand].build));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const HOST = '#call-center-widget-host';
const SHOWN = ['ar', 'de', 'zh-Hans'];
/** The screens a caller meets (the camera ones need the boards' own footage). */
const screens = (brand: Brand) => callStates(brand).filter((s) => (s.kind === 'P' || s.kind === 'M') && s.live.media !== 'video' && !s.id.includes('--radius'));
const i18n = (id: string): JsonObject => {
  const ids = [id, ...['en', 'fa', 'de'].filter((x) => x !== id)];
  return { default_locale: id, available_locales: ids, languages: ids.map((x) => { const { name, short, dir, intl } = visitorLanguage(x)!; return { id: x, name, short, dir, intl }; }) };
};

for (const brand of BRANDS) {
  test(`${brand}: every screen in its language's words, none cut off, in twenty languages`, async ({ browser }) => {
    test.setTimeout(300_000);
    const cut: string[] = [];
    const wrong: string[] = [];
    const { dist } = buildFor(brand);
    await atOnce(VISITOR_LANGUAGE_IDS, async (id) => {
      const own = Object.values(wordsOf(id, 'call'));
      const renderer = new LiveRenderer(browser, {
        brand, mode: 'built', dist, review: true, noPicture: !(process.env.SHOTS_DIR && SHOWN.includes(id)), i18n: i18n(id),
        inspect: async (page, state) => {
          const root = page.locator(`${HOST} .ccw-root`);
          if ((await root.getAttribute('lang')) !== id || (await root.getAttribute('dir')) !== visitorLanguage(id)!.dir) wrong.push(`${id} ${state.id}: lang/dir`);
          const found: Cut[] = await cutWords(page, state.id, [HOST, state.live.open ? '.ccw-panel' : '.ccw-root']);
          cut.push(...found.map((c) => `${id} ${c.view}: "${c.text}" +${c.over}px (${c.what})`));
          const said = await root.evaluate((el) => (el as HTMLElement).innerText);
          if (state.live.open && !own.some((w) => w.length > 1 && said.includes(w))) wrong.push(`${id} ${state.id}: none of its words`);
        },
      });
      for (const state of screens(brand)) {
        const shot = await renderer.shoot(state);
        if (shot.status !== 'review') wrong.push(`${id} ${state.id}: ${shot.status} ${shot.reason}`);
        if (shot.errors.length) wrong.push(`${id} ${state.id}: ${shot.errors.join(' | ')}`);
        if (shot.foreign.length) wrong.push(`${id} ${state.id}: asked ${shot.foreign.join(' ')}`);
        const files = shot.requests.filter((r) => /runtime-i18n-/.test(r)).map((r) => path.basename(r).replace(/\..*/, ''));
        if (files.join() !== `runtime-i18n-${visitorLanguage(id)!.file}`) wrong.push(`${id} ${state.id}: language files ${files.join()}`);
        shot.screens?.forEach((png, n) => writeFileSync(path.join(process.env.SHOTS_DIR!, `call-${brand}--${id}--${state.id}${n ? `-${n}` : ''}.png`), png));
      }
    });
    expect(wrong).toEqual([]);
    expect(cut).toEqual([]);
  });
}

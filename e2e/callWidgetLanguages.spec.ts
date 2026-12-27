/**
 * The call center widget in visitor languages (docs/visitor-widget/P2A.md
 * §12): every screen of the handoff's boards, on a desktop and on phones of
 * 390 and 320 px, of both editions' designs, in all twenty languages, from the
 * files a build ships. Its words come from the language's one file, in its
 * direction, no button, label or title is cut off, and in the languages of
 * another script nothing but names is left in Latin letters. WIDGET_MATRIX=full
 * (harness/layoutMatrix.ts) adds a tablet and the camera's screens.
 * SHOTS_DIR=<folder> keeps the pictures of a few languages.
 */
import { test, expect, type Page } from '@playwright/test';
import path from 'node:path';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../shared/visitorLanguages';
import { LiveRenderer } from './harness/callScreens';
import { BRAND_INFO, BRANDS, DEMO, callStates, mergeJson, type Brand, type JsonObject } from './harness/callScreensFixture';
import { inCall, live, minimise, openCallSession, type CallSession, type CallWin } from './harness/callSession';
import { atOnce, buildWidgets, cutWords, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { CALL_DESKTOP_WIDTHS, CALL_PHONE_WIDTHS, FULL_MATRIX, faultLine, recordFit, type Fault } from './harness/layoutMatrix';
import { FAKE_MEDIA_ARGS, resolveChromium } from './harness/widgetHarness';
import { callNames, leftoverWords } from './harness/leftoverWords';

test.use({ launchOptions: { executablePath: resolveChromium(), args: [...FAKE_MEDIA_ARGS, '--autoplay-policy=no-user-gesture-required'] } });

const builds = new Map<Brand, LanguageBuild>();
function buildFor(brand: Brand): LanguageBuild {
  if (!builds.has(brand)) builds.set(brand, buildWidgets(BRAND_INFO[brand].build));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const HOST = '#call-center-widget-host';
const SHOWN = ['ar', 'de', 'zh-Hans', 'ru', 'uk', 'nl', 'pt-BR'];
/** The screens a caller meets (the camera's have a test of their own). */
const screens = (brand: Brand) => callStates(brand).filter((s) => (s.kind === 'P' || s.kind === 'M') && s.live.media !== 'video' && !s.id.includes('--radius'));
const i18n = (id: string): JsonObject => {
  const ids = [id, ...['en', 'fa', 'de'].filter((x) => x !== id)];
  return { default_locale: id, available_locales: ids, languages: ids.map((x) => { const { name, short, dir, intl } = visitorLanguage(x)!; return { id: x, name, short, dir, intl }; }) };
};

/** Names the design shortens with an ellipsis: the workspace's and people's own, of any length, never a word of a language. */
const ownText = (brand: Brand, text: string) => [DEMO[brand].displayName, DEMO[brand].operatorName, ...DEMO[brand].departments].includes(text);

/** The words cut off in `frame` at each of `widths`, the last one kept until the caller moves on. */
async function faultsAt(page: Page, brand: Brand, lang: string, view: string, frame: string, widths: readonly number[], keep?: (width: number) => Promise<void>): Promise<Fault[]> {
  const out: Fault[] = [];
  for (const width of widths) {
    const now = page.viewportSize()!;
    if (now.width !== width) {
      await page.setViewportSize({ width, height: now.height });
      await page.waitForTimeout(250);
    }
    out.push(...(await cutWords(page, view, [HOST, frame])).filter((c) => !ownText(brand, c.text))
      .map(({ text, over, what }) => ({ lang, where: `${view} · ${width}`, text, over, what })));
    await keep?.(width);
  }
  return out;
}

for (const brand of BRANDS) {
  test(`${brand}: every screen in its language's words, none cut off, in twenty languages`, async ({ browser }) => {
    test.setTimeout(600_000);
    const cut: Fault[] = [];
    const wrong: string[] = [];
    const left = new Set<string>();
    const { dist } = buildFor(brand);
    await atOnce(VISITOR_LANGUAGE_IDS, async (id) => {
      const own = Object.values(wordsOf(id, 'call'));
      const shots = process.env.SHOTS_DIR && SHOWN.includes(id) ? process.env.SHOTS_DIR : null;
      const renderer = new LiveRenderer(browser, {
        brand, mode: 'built', dist, review: true, noPicture: true, i18n: i18n(id),
        inspect: async (page, state) => {
          const root = page.locator(`${HOST} .ccw-root`);
          if ((await root.getAttribute('lang')) !== id || (await root.getAttribute('dir')) !== visitorLanguage(id)!.dir) wrong.push(`${id} ${state.id}: lang/dir`);
          const said = await root.evaluate((el) => (el as HTMLElement).innerText);
          if (state.live.open && !own.some((w) => w.length > 1 && said.includes(w))) wrong.push(`${id} ${state.id}: none of its words`);
          for (const word of await leftoverWords(page, id, callNames(brand, [id, 'en', 'fa', 'de']), HOST)) left.add(word);
          cut.push(...await faultsAt(page, brand, id, state.id, state.live.open ? '.ccw-panel' : '.ccw-root', state.live.mobile ? CALL_PHONE_WIDTHS : CALL_DESKTOP_WIDTHS,
            async (width) => { if (shots) await page.screenshot({ path: path.join(shots, `call-${brand}--${id}--${state.id}--${width}.png`) }); }));
        },
      });
      for (const state of screens(brand)) {
        const shot = await renderer.shoot(state);
        if (shot.status !== 'review') wrong.push(`${id} ${state.id}: ${shot.status} ${shot.reason}`);
        if (shot.errors.length) wrong.push(`${id} ${state.id}: ${shot.errors.join(' | ')}`);
        if (shot.foreign.length) wrong.push(`${id} ${state.id}: asked ${shot.foreign.join(' ')}`);
        const files = shot.requests.filter((r) => /runtime-i18n-/.test(r)).map((r) => path.basename(r).replace(/\..*/, ''));
        if (files.join() !== `runtime-i18n-${visitorLanguage(id)!.file}`) wrong.push(`${id} ${state.id}: language files ${files.join()}`);
      }
    });
    expect(wrong).toEqual([]);
    recordFit(`call ${brand}`, cut);
    expect(cut.map(faultLine)).toEqual([]);
    expect([...left]).toEqual([]);
  });
}

for (const brand of BRANDS) {
  test(`${brand}: a screen shown in a call, by either side and asked for, in twenty languages`, async ({ browser }) => {
    test.setTimeout(900_000);
    const cut: Fault[] = [];
    const wrong: string[] = [];
    const { dist, manifest } = buildFor(brand);
    const files = { script: manifest['runtime-share.js'], style: manifest['runtime-share.css'] };
    const looks = VISITOR_LANGUAGE_IDS.flatMap((id) => (['voice', 'video'] as const).flatMap((type) => [false, true].map((mobile) => ({ id, type, mobile }))));
    await atOnce(looks, async ({ id, type, mobile }) => {
      const words = wordsOf(id, 'callx'), dir = visitorLanguage(id)!.dir;
      const options = inCall(brand, type, { mode: 'built', dist, mobile, share: { files } });
      options.boot = mergeJson(options.boot as JsonObject, { i18n: i18n(id) });
      const s = await openCallSession(browser, options);
      const room = (act: 'ask' | 'show') => s.page.evaluate((a) => {
        const lk = (window as unknown as CallWin).__lk;
        if (a === 'ask') lk.say('operator:ref-a', '{"v":1,"t":"ask"}'); else lk.show('operator:ref-a');
      }, act);
      const look = async (view: string, said: string[]) => {
        const at = `${id} ${type} ${view} ${mobile ? 'phone' : 'desktop'}`;
        cut.push(...await faultsAt(s.page, brand, id, `${type}-${view}`, '.ccw-root', mobile ? CALL_PHONE_WIDTHS : CALL_DESKTOP_WIDTHS, async (width) => {
          // Each part inside its own box, and off the call's buttons and the cameras.
          const out = await s.w('.ccw-root').evaluate((root) => {
            const shown = (el: Element) => el.checkVisibility();
            const faults: string[] = [];
            for (const box of root.querySelectorAll('.gs-share, .gs-share-bar')) {
              if (!shown(box)) continue;
              const b = box.getBoundingClientRect();
              if (b.left < 0 || b.right > innerWidth || b.top < 0 || b.bottom > innerHeight) faults.push('out of the screen');
              for (const it of box.querySelectorAll('button, p, figure')) {
                if (!shown(it) || !it.textContent) continue;
                const r = it.getBoundingClientRect();
                if (r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1) faults.push(`"${it.textContent}" sticks out`);
              }
              if (box.matches('.gs-share-bar')) continue;
              for (const near of root.querySelectorAll('.scr.on > :is(.dock, .vdock)')) if (b.bottom > near.getBoundingClientRect().top + 1) faults.push('on the buttons');
              for (const cam of root.querySelectorAll('.scr.on > :is(.feed, .pip)')) {
                const c = cam.getBoundingClientRect();
                if (c.width > 200 || !shown(cam)) continue; // (The operator's camera over the whole stage.)
                for (const it of box.querySelectorAll('button, p, figcaption')) {
                  const r = it.getBoundingClientRect();
                  if (shown(it) && it.textContent && r.left < c.right - 1 && c.left < r.right - 1 && r.top < c.bottom - 1 && c.top < r.bottom - 1) faults.push(`"${it.textContent}" on a camera`);
                }
              }
            }
            return faults;
          });
          wrong.push(...out.map((f) => `${at} ${width}: ${f}`));
          if (process.env.SHOTS_DIR && SHOWN.includes(id)) await s.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `share-${brand}--${id}--${type}-${view}--${width}.png`) });
        }));
        const text = await s.w('.ccw-root').evaluate((el) => (el as HTMLElement).innerText);
        for (const key of said) if (!text.includes(words[key])) wrong.push(`${at}: "${words[key]}" is not there`);
        for (const it of await s.w('.gs-share, .gs-share-bar').all()) {
          if ((await it.getAttribute('lang')) !== id || (await it.getAttribute('dir')) !== dir) wrong.push(`${at}: lang/dir`);
        }
      };
      try {
        await live(s, type);
        await expect(s.w('.gs-share [data-share-start]')).toHaveText(words.share);
        await look('ready', ['share', 'warn']);
        await room('ask');
        await look('asked', ['asked', 'warn', 'share', 'decline']);
        await s.w('.gs-share-bar [data-share-accept]').click();
        await s.w('.gs-share-bar[data-mode="live"]').waitFor();
        await look('live', ['live', 'stop', 'preview']);
        await s.w('.gs-share-bar [data-share-stop]').click();
        await look('ended', ['ended', 'share']);
        await room('show');
        await look('theirs', ['viewing', 'full']);
        for (const e of [...s.log.errors, ...s.log.foreign]) wrong.push(`${id} ${type}: ${e}`);
      } finally { await s.close(); }
    });
    expect(wrong).toEqual([]);
    expect(cut.map(faultLine)).toEqual([]);
  });
}

if (FULL_MATRIX) {
  for (const brand of BRANDS) {
    test(`${brand}: a video call, the camera off, minimised and refused, in twenty languages`, async ({ browser }) => {
      test.setTimeout(900_000);
      const cut: Fault[] = [];
      const wrong: string[] = [];
      const { dist } = buildFor(brand);
      const looks = VISITOR_LANGUAGE_IDS.flatMap((id) => [false, true].map((mobile) => ({ id, mobile })));
      await atOnce(looks, async ({ id, mobile }) => {
        const widths = mobile ? CALL_PHONE_WIDTHS : CALL_DESKTOP_WIDTHS;
        const options = inCall(brand, 'video', { mode: 'built', dist, mobile });
        options.boot = mergeJson(options.boot as JsonObject, { i18n: i18n(id) });
        const look = async (s: CallSession, view: string, frame: string) => {
          const at = `${id} ${view} ${mobile ? 'phone' : 'desktop'}`;
          cut.push(...await faultsAt(s.page, brand, id, view, frame, widths, async (width) => {
            const covered = await s.w('.ccw-root').evaluate((root) => {
              const pip = root.querySelector('.scr.on .pip')?.getBoundingClientRect();
              const dock = root.querySelector('.scr.on .dock')?.getBoundingClientRect();
              return !!pip && !!dock && pip.width > 0 && dock.width > 0 && pip.bottom > dock.top + 1 && pip.top < dock.bottom && pip.right > dock.left && pip.left < dock.right;
            });
            if (covered) wrong.push(`${at} ${width}: the self-view covers the buttons`);
            if (process.env.SHOTS_DIR && SHOWN.includes(id)) await s.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `camera-${brand}--${id}--${view}--${width}.png`) });
          }));
          const { lang, dir } = await s.w('.ccw-root').evaluate((el) => ({ lang: el.getAttribute('lang'), dir: el.getAttribute('dir') }));
          if (lang !== id || dir !== visitorLanguage(id)!.dir) wrong.push(`${at}: ${lang} ${dir}`);
          for (const e of [...s.log.errors, ...s.log.foreign]) wrong.push(`${at}: ${e}`);
        };
        const s = await openCallSession(browser, options);
        try {
          await live(s, 'video');
          await look(s, 'video', '.ccw-panel');
          await s.w('.scr.on [data-action=cam]').first().click();
          await look(s, 'camera-off', '.ccw-panel');
          await minimise(s);
          await look(s, 'minimised', '.ccw-root');
        } finally { await s.close(); }
        const refused = await openCallSession(browser, { ...options, liveKit: { present: [{ id: 'op-a' }], camDenials: 1 } });
        try {
          await refused.waitScreen('video');
          await expect(refused.w('.scr.on .bnr')).toContainText(wordsOf(id, 'call').camera_denied);
          await look(refused, 'camera-refused', '.ccw-panel');
        } finally { await refused.close(); }
      }, 3);
      expect(wrong).toEqual([]);
      recordFit(`camera ${brand}`, cut);
      expect(cut.map(faultLine)).toEqual([]);
    });
  }
}

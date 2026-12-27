/**
 * A screen shown in a call of the call center's widget, in a real browser
 * (docs/visitor-widget/P7.md §7.3): the live widget through the real l.js on a
 * customer's page, the module both widgets use (public/widget/runtime-share.js
 * and .css) from its real files, against an in-memory call server and a fake
 * media room (e2e/harness/callSession.ts). Mocked: the server, the room and
 * the browser's own question, which is answered as each test says and counted.
 * What a real room does is e2e/callActionsFullStack.spec.ts's (LIVEKIT_REAL=1); the module's own
 * rules are src/test/widget/share's.
 *
 * Every test ends with no page error, no console error and no request to a
 * host other than the store and the platform. SHOTS_DIR=<folder> keeps a
 * picture of each look.
 */
import { test, expect, type Browser, type Locator } from '@playwright/test';
import path from 'node:path';
import {
  inCall, live, minimise, openCallSession, shareWordsOf, type CallSession, type CallWin, type SessionOptions,
} from './harness/callSession';
import { BRAND_INFO, BRANDS, mergeJson, type Brand, type JsonObject } from './harness/callScreensFixture';
import { resolveCallChromium } from './harness/callReference';

test.use({
  launchOptions: {
    executablePath: resolveCallChromium(),
    args: ['--autoplay-policy=no-user-gesture-required'],
  },
});

const OPERATOR = 'operator:ref-a';
const START = '.gs-share [data-share-start]', STOP = '.gs-share-bar [data-share-stop]', SAY = '.gs-share [data-share-say]';
const THEIRS = '.gs-share [data-share-video]', PREVIEW = '.gs-share [data-share-preview]';
const BAR = '.gs-share-bar', LIVE = '.gs-share-bar[data-mode="live"]', ASKED = '.gs-share-bar[data-mode="asked"]';
const wordsOf = (brand: Brand) => shareWordsOf(BRAND_INFO[brand].locale);

type Controls = CallWin['__lk'];
/** Something happens in the room, or is read from it. */
function lk<K extends keyof Controls>(s: CallSession, what: K, ...given: unknown[]): Promise<Controls[K] extends (...a: never[]) => infer R ? R : Controls[K]> {
  return s.page.evaluate(({ what: k, given: a }) => {
    const all = (window as unknown as { __lk: Record<string, unknown> }).__lk;
    return typeof all[k] === 'function' ? (all[k] as (...x: unknown[]) => unknown)(...a) : all[k];
  }, { what: what as string, given }) as never;
}
const claims = (s: CallSession) => s.server.calls('POST', /\/screen-share(\/stop)?$/).map((c) => (c.path.endsWith('/stop') ? `stop: ${(c.body as { reason: string }).reason}` : 'claim'));
const NOTHING = { shown: 0, captured: 0 };

/** A call in progress whose workspace shares screens, until its button (or, where there is none to press, its picture) can be there. */
async function withCall(browser: Browser, brand: Brand, type: 'voice' | 'video', more: Partial<SessionOptions>, fn: (s: CallSession) => Promise<void>): Promise<void> {
  const s = await openCallSession(browser, inCall(brand, type, { share: {}, ...more }));
  try {
    await live(s, type);
    await s.w('.scr.on > .gs-share').waitFor({ state: 'attached' });
    await expect.poll(() => s.server.calls('GET', /\/screen-share$/).length, 'its words are asked for').toBeGreaterThan(0);
    await fn(s);
    expect(s.log.errors, 'page errors and console errors').toEqual([]);
    expect(s.log.foreign, 'requests to other hosts').toEqual([]);
  } finally {
    await s.close();
  }
}

async function shot(s: CallSession, name: string): Promise<void> {
  if (process.env.SHOTS_DIR) await s.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `share-${name}.png`) });
}

/** The visitor's own click, until their screen is shown. */
async function show(s: CallSession): Promise<void> {
  await s.w(START).click();
  await s.w(LIVE).waitFor();
}

interface Box { left: number; top: number; right: number; bottom: number; width: number; height: number }
const boxOf = (where: Locator): Promise<Box> => where.first().evaluate((el) => {
  const { left, top, right, bottom, width, height } = el.getBoundingClientRect();
  return { left, top, right, bottom, width, height };
});
const inside = (a: Box, b: Box) => a.left >= b.left - 0.5 && a.top >= b.top - 0.5 && a.right <= b.right + 0.5 && a.bottom <= b.bottom + 0.5;
const meet = (a: Box, b: Box) => a.left < b.right - 0.5 && b.left < a.right - 0.5 && a.top < b.bottom - 0.5 && b.top < a.bottom - 0.5;
const screenBox = (s: CallSession): Box => {
  const { width, height } = s.page.viewportSize()!;
  return { left: 0, top: 0, right: width, bottom: height, width, height };
};
/** What a press in the middle of it would reach is it, or something in it, and not something of the page above the widget. */
const inReach = (where: Locator) => where.first().evaluate((el) => {
  const b = el.getBoundingClientRect(), x = b.left + b.width / 2, y = b.top + b.height / 2;
  const root = el.getRootNode() as ShadowRoot, hit = root.elementFromPoint(x, y);
  return document.elementFromPoint(x, y) === root.host && !!hit && el.contains(hit);
});
/** The buttons of the call stay whole, in the screen and in reach, whatever else stands there. */
async function callInReach(s: CallSession): Promise<void> {
  const dock = s.w('.scr.on > :is(.dock, .vdock)');
  expect(inside(await boxOf(dock), screenBox(s)), 'the call\'s own buttons are in the screen').toBe(true);
  for (const b of await dock.locator('button:visible').all()) {
    expect(await inReach(b), `${await b.getAttribute('data-action')} is in reach`).toBe(true);
  }
}

/**
 * The picture as it is painted: the colour in each of its corners, from the top left (the harness's screens: red, green,
 * blue, yellow). Cut off, turned round or mirrored, it would be another colour, or none.
 */
async function corners(s: CallSession, video: string): Promise<string[]> {
  const png = (await s.page.screenshot()).toString('base64');
  return s.page.evaluate(async ({ data, sel }) => {
    const v = document.getElementById('call-center-widget-host')!.shadowRoot!.querySelector<HTMLVideoElement>(sel)!;
    const box = v.getBoundingClientRect(), scale = Math.min(box.width / v.videoWidth, box.height / v.videoHeight);
    const w = v.videoWidth * scale, h = v.videoHeight * scale, left = box.left + (box.width - w) / 2, top = box.top + (box.height - h) / 2;
    const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
    const cv = document.createElement('canvas'), cx = cv.getContext('2d')!;
    const bmp = await createImageBitmap(new Blob([bytes], { type: 'image/png' }));
    cv.width = bmp.width; cv.height = bmp.height;
    cx.drawImage(bmp, 0, 0);
    const known: Record<string, number[]> = { red: [255, 0, 0], green: [0, 192, 0], blue: [0, 0, 255], yellow: [255, 200, 0] };
    return [[0.05, 0.08], [0.95, 0.08], [0.05, 0.92], [0.95, 0.92]].map(([x, y]) => {
      const at = [...cx.getImageData(Math.round(left + w * x), Math.round(top + h * y), 1, 1).data].slice(0, 3);
      return Object.keys(known).find((k) => known[k].every((c, i) => Math.abs(c - at[i]) < 48)) ?? `rgb(${at.join()})`;
    });
  }, { data: png, sel: video });
}
/** Whole and the right way round, once the panel's own fade is over. */
const whole = (s: CallSession, video: string) => expect.poll(() => corners(s, video)).toEqual(['red', 'green', 'blue', 'yellow']);
const playing = (s: CallSession, video: string) => expect.poll(() => s.w(video).first().evaluate((el) => {
  const v = el as HTMLVideoElement;
  return !v.paused && v.readyState >= 2 && v.videoWidth === 1600;
})).toBe(true);

// ─── off ─────────────────────────────────────────────────────────────────
for (const brand of BRANDS) {
  test(`${brand}: a workspace that shares nothing: no file, no request, nothing of it in the call`, async ({ browser }) => {
    const s = await openCallSession(browser, inCall(brand, 'video'));
    try {
      await live(s, 'video');
      await s.page.clock.fastForward(35_000);
      expect(s.log.requests.filter((r) => /share/.test(r))).toEqual([]);
      expect(s.server.calls('POST', /\/join-token$/).map((c) => c.body)).toEqual([null]);
      await expect(s.w('.gs-share, .gs-share-bar')).toHaveCount(0);
      expect(s.log.errors).toEqual([]);
    } finally { await s.close(); }
  });
}

// ─── the visitor's own screen ────────────────────────────────────────────
for (const brand of BRANDS) {
  const W = wordsOf(brand);
  for (const type of ['voice', 'video'] as const) {
    test(`${brand}, ${type}: shown by the visitor's own click, said wherever they are, and stopped with one`, async ({ browser }) => {
      await withCall(browser, brand, type, { tall: true }, async (s) => {
        expect(s.server.calls('POST', /\/join-token$/)).toMatchObject([{ body: { screen_share: { view: true, start: true } } }]);
        const start = s.w(START);
        await expect(start).toHaveText(W.share);
        await expect(s.w('.gs-share [data-share-warn]')).toHaveText(W.warn);
        await expect(s.w(BAR)).toBeHidden();
        expect((await boxOf(start)).height).toBeGreaterThanOrEqual(44);
        expect(inside(await boxOf(s.w('.gs-share')), await boxOf(s.w('.ccw-panel')))).toBe(true);
        await callInReach(s);
        await shot(s, `${brand}-${type}-ready`);
        expect(await lk(s, 'asked'), 'nothing is captured before the click').toEqual([]);

        await show(s);
        expect(await lk(s, 'asked')).toEqual([{ click: true, options: {
          audio: false, video: true, contentHint: 'detail', selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'include',
        } }]);
        expect(claims(s)).toEqual(['claim']);
        expect(await lk(s, 'screens')).toEqual({ shown: 1, captured: 1 });

        // What is shown, small, as the others see it; the line that says so over everything, in the middle at the top.
        await playing(s, `${PREVIEW} video`);
        await whole(s, `${PREVIEW} video`);
        await expect(s.w(`${PREVIEW} figcaption`)).toHaveText(W.preview);
        const bar = s.w(BAR), stop = s.w(STOP);
        await expect(bar.locator('[data-share-line]')).toHaveText(W.live);
        const [line, view] = [await boxOf(bar), screenBox(s)];
        expect(inside(line, view)).toBe(true);
        expect(line.top).toBeLessThan(40);
        expect(Math.abs(line.left + line.right - view.width)).toBeLessThanOrEqual(2);
        expect((await boxOf(stop)).height).toBeGreaterThanOrEqual(44);
        expect(await inReach(stop)).toBe(true);
        await callInReach(s);
        await shot(s, `${brand}-${type}-live`);

        // The widget small, the page scrolled: the line and its Stop where they were.
        await minimise(s);
        await s.page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
        await s.frames();
        expect(await boxOf(bar)).toEqual(line);
        expect(await inReach(stop)).toBe(true);
        await shot(s, `${brand}-${type}-small`);
        await stop.click();
        expect(await lk(s, 'screens')).toEqual(NOTHING);
        await expect(bar).toBeHidden();
        await expect.poll(() => claims(s)).toEqual(['claim', 'stop: stopped']);

        // The call goes on, and shows how it ended; nothing starts again by itself.
        await s.open();
        await s.waitScreen(type);
        await expect(s.w(START)).toHaveText(W.share);
        await expect(s.w(SAY)).toHaveText(W.ended);
        await callInReach(s);
        await s.page.clock.fastForward(120_000);
        expect(await lk(s, 'asked')).toHaveLength(1);
        expect(claims(s)).toHaveLength(2);
      });
    });
  }

  test(`${brand}: the whole screen has no preview, which would show itself without end`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', { share: { picks: 'monitor' } }, async (s) => {
      await show(s);
      await expect(s.w(PREVIEW)).toBeHidden();
      await expect(s.w('.gs-share [data-share-stop]')).toHaveText(W.stop);
      await s.w('.gs-share [data-share-stop]').click();
      expect(await lk(s, 'screens')).toEqual(NOTHING);
    });
  });
}

// ─── the operator's screen ───────────────────────────────────────────────
for (const brand of BRANDS) {
  const W = wordsOf(brand);
  for (const type of ['voice', 'video'] as const) {
    for (const mobile of [false, true]) {
      const device = mobile ? 'phone' : 'desktop';
      test(`${brand}, ${type}, ${device}: the operator's screen, whole and the right way round, beside the camera`, async ({ browser }) => {
        // (No phone's browser can show a screen: getDisplayMedia is not there.)
        await withCall(browser, brand, type, { mobile, share: { picks: mobile ? 'none' : 'window' } }, async (s) => {
          if (mobile) {
            expect(s.server.calls('POST', /\/join-token$/)).toMatchObject([{ body: { screen_share: { view: true, start: false } } }]);
            await expect(s.w('.gs-share')).toBeHidden();
          }
          const dock = await boxOf(s.w('.scr.on > :is(.dock, .vdock)'));
          await lk(s, 'show', OPERATOR);
          await playing(s, THEIRS);
          expect(await s.w(THEIRS).evaluate((el) => { const c = getComputedStyle(el); return [c.objectFit, c.transform]; })).toEqual(['contain', 'none']);
          await whole(s, THEIRS);
          await expect(s.w('.gs-share [data-share-shown] figcaption')).toHaveText(W.viewing);
          // Nothing to start meanwhile, and nothing said about it.
          for (const it of [START, '.gs-share [data-share-warn]', '.gs-share [data-share-why]', BAR]) await expect(s.w(it)).toBeHidden();

          // As large as it can be here, in the panel, and the call's own buttons where they were.
          const [picture, panel] = [await boxOf(s.w(THEIRS)), await boxOf(s.w('.ccw-panel'))];
          expect(inside(picture, panel)).toBe(true);
          expect(picture.width).toBeGreaterThanOrEqual(panel.width - 48);
          expect(await boxOf(s.w('.scr.on > :is(.dock, .vdock)'))).toEqual(dock);
          await callInReach(s);
          if (type === 'video') {
            // The operator's camera and the visitor's own stay, off the picture.
            for (const cam of ['.scr.on .feed video', '.scr.on .pip video']) {
              expect(await s.w(cam).evaluate((el) => !(el as HTMLVideoElement).paused && (el as HTMLVideoElement).videoWidth), cam).toBe(320);
              const box = await boxOf(s.w(cam));
              expect(box.width > 40 && box.height > 40 && inside(box, panel), `${cam} is seen`).toBe(true);
              expect(meet(box, picture), `${cam} is not on the picture`).toBe(false);
            }
          } else {
            await expect(s.w('.scr.on .feed video')).toHaveCount(0);
          }
          await shot(s, `${brand}-${type}-${device}-theirs`);

          await lk(s, 'hide', OPERATOR);
          await expect(s.w('.gs-share [data-share-shown]')).toBeHidden();
          await expect(s.w('.scr.on.gs-shows')).toHaveCount(0);
          if (mobile) await expect(s.w('.gs-share')).toBeHidden(); else await expect(s.w(START)).toBeVisible();
          expect(await boxOf(s.w('.scr.on > :is(.dock, .vdock)'))).toEqual(dock);
          expect(await lk(s, 'asked')).toEqual([]);
        });
      });
    }
  }

  test(`${brand}: the operator's screen fills the visitor's when they ask for it, and gives it back at its end`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      await lk(s, 'show', OPERATOR);
      await playing(s, THEIRS);
      const full = s.w('.gs-share [data-share-full]');
      await expect(full).toHaveText(W.full);
      expect(await inReach(full)).toBe(true);
      await full.click();
      const filled = () => s.page.evaluate(() => document.getElementById('call-center-widget-host')!.shadowRoot!.fullscreenElement?.hasAttribute('data-share-video') ?? null);
      await expect.poll(filled).toBe(true);
      await s.page.waitForTimeout(300);
      await whole(s, THEIRS);
      await shot(s, `${brand}-full`);
      await lk(s, 'hide', OPERATOR);
      await expect.poll(filled).toBe(null);
      await callInReach(s);
    });
  });
}

// ─── the operator asks ───────────────────────────────────────────────────
for (const brand of BRANDS) {
  const W = wordsOf(brand);
  test(`${brand}: the operator asks: a line and two buttons, and no capture before the visitor's own click`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      const bar = s.w(BAR);
      // Said by someone else in the room, or something else: nothing.
      await lk(s, 'join', 'visitor-2');
      await lk(s, 'say', 'visitor-2', '{"v":1,"t":"ask"}');
      await lk(s, 'say', OPERATOR, '{"v":1,"t":"no"}');
      await expect(bar).toBeHidden();
      await lk(s, 'leave', 'visitor-2');

      // Asked while the widget is small: it is read all the same.
      await minimise(s);
      await lk(s, 'say', OPERATOR, '{"v":1,"t":"ask"}');
      await expect(s.w(ASKED)).toBeVisible();
      await expect(bar.locator('[data-share-line]')).toHaveText(W.asked);
      await expect(bar.locator('p').nth(1)).toHaveText(W.warn);
      const [accept, decline] = [bar.locator('[data-share-accept]'), bar.locator('[data-share-decline]')];
      await expect(accept).toHaveText(W.share);
      await expect(decline).toHaveText(W.decline);
      for (const b of [accept, decline]) {
        expect(await inReach(b)).toBe(true);
        expect((await boxOf(b)).height).toBeGreaterThanOrEqual(44);
      }
      await shot(s, `${brand}-asked`);
      await s.page.clock.fastForward(10_000);
      expect(await lk(s, 'asked'), 'a question starts nothing').toEqual([]);
      await decline.click();
      await expect(bar).toBeHidden();
      expect(await s.page.evaluate(() => ((window as unknown as { __lk: { room(): { said: string[] } } }).__lk.room().said))).toEqual(['{"v":1,"t":"no"}']);
      expect(claims(s)).toEqual([]);

      // Asked again, and left alone: gone by itself in a minute.
      await lk(s, 'say', OPERATOR, '{"v":1,"t":"ask"}');
      await expect(s.w(ASKED)).toBeVisible();
      await s.page.clock.fastForward(61_000);
      await expect(bar).toBeHidden();

      // And once more, answered with the keyboard, which stands at Stop then.
      await lk(s, 'say', OPERATOR, '{"v":1,"t":"ask"}');
      await expect(s.w(ASKED)).toBeVisible();
      await accept.focus();
      await s.page.keyboard.press('Enter');
      await s.w(LIVE).waitFor();
      expect(await lk(s, 'asked')).toMatchObject([{ click: true }]);
      await expect.poll(() => s.w(STOP).evaluate((el) => (el.getRootNode() as ShadowRoot).activeElement === el)).toBe(true);
      await s.page.keyboard.press('Enter');
      await expect(bar).toBeHidden();
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect.poll(() => claims(s)).toEqual(['claim', 'stop: stopped']);
    });
  });
}

test('where no screen can be shown, the operator\'s question has nothing to ask', async ({ browser }) => {
  await withCall(browser, 'respok', 'voice', { mobile: true, share: { picks: 'none' } }, async (s) => {
    await lk(s, 'say', OPERATOR, '{"v":1,"t":"ask"}');
    await s.frames(5);
    await expect(s.w(BAR)).toBeHidden();
    await expect(s.w('.gs-share')).toBeHidden();
  });
});

// ─── it ends ─────────────────────────────────────────────────────────────
for (const brand of BRANDS) {
  const W = wordsOf(brand);
  test(`${brand}: the browser's question closed: said, nothing asked of the server, and the next click asks again`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', { share: { picks: 'refused' } }, async (s) => {
      await s.w(START).click();
      await expect(s.w(SAY)).toHaveText(W.notStarted);
      await expect(s.w(BAR)).toBeHidden();
      await callInReach(s);
      await shot(s, `${brand}-refused`);
      expect(claims(s)).toEqual([]);
      await s.w(START).click();
      await expect.poll(async () => (await lk(s, 'asked')).length).toBe(2);
    });
  });

  test(`${brand}: the browser's own "stop", or the shown window closed: over everywhere at once`, async ({ browser }) => {
    await withCall(browser, brand, 'video', {}, async (s) => {
      await show(s);
      await lk(s, 'closeScreen');
      await expect(s.w(BAR)).toBeHidden();
      await expect(s.w(SAY)).toHaveText(W.ended);
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect.poll(() => claims(s)).toEqual(['claim', 'stop: source_ended']);
      // The camera has nothing to do with it.
      expect(await s.w('.scr.on .pip video').evaluate((el) => !(el as HTMLVideoElement).paused)).toBe(true);
    });
  });

  test(`${brand}: a lost line ends it, and its return starts nothing`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      await show(s);
      await lk(s, 'reconnecting');
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect(s.w(BAR)).toBeHidden();
      await s.waitScreen('reconnect');
      await expect(s.w(SAY)).toHaveText(W.interrupted);
      await expect(s.w(START)).toBeHidden();
      await callInReach(s);
      await shot(s, `${brand}-reconnect`);
      await lk(s, 'reconnected');
      await s.waitScreen('voice');
      await expect(s.w(START)).toBeVisible();
      await s.page.clock.fastForward(90_000);
      expect(await lk(s, 'asked'), 'only the visitor starts it again').toHaveLength(1);
      expect(claims(s)).toEqual(['claim', 'stop: interrupted']);
      await show(s);
      expect(await lk(s, 'asked')).toMatchObject([{ click: true }, { click: true }]);
    });
  });

  test(`${brand}: a transfer: what was shown to one operator is not shown to the next`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      await show(s);
      s.server.call!.agent = null;
      await s.page.clock.fastForward(5_000);
      await s.waitScreen('transfer');
      await expect(s.w(LIVE), 'the first one is still there, and sees it').toBeVisible();
      await callInReach(s);
      await lk(s, 'leave', OPERATOR);
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect(s.w(BAR)).toBeHidden();
      await lk(s, 'join', 'operator:ref-b');
      s.server.call!.agent = 'ref-b';
      await s.page.clock.fastForward(5_000);
      await s.waitScreen('voice');
      await s.page.clock.fastForward(60_000);
      expect(await lk(s, 'asked')).toHaveLength(1);
      expect(claims(s)).toEqual(['claim', 'stop: interrupted']);
      await expect(s.w(START)).toHaveText(W.share);
    });
  });

  test(`${brand}: the call goes on in another tab: here nothing is captured any more`, async ({ browser }) => {
    await withCall(browser, brand, 'video', {}, async (s) => {
      await show(s);
      await lk(s, 'elsewhere');
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect(s.w('.gs-share, .gs-share-bar')).toHaveCount(0);
      await expect.poll(() => claims(s)).toEqual(['claim', 'stop: interrupted']);
      expect(s.server.calls('POST', /\/cancel$/), 'the call itself goes on').toEqual([]);
    });
  });

  test(`${brand}: the server takes it back, or a recording starts: over, and why`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      await show(s);
      s.server.share = { holder: null, mine: false, blocked: 'call_recording' };
      await lk(s, 'right', false);
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect(s.w(BAR)).toBeHidden();
      await expect(s.w(SAY)).toHaveText(W.call_recording);
      await expect(s.w(START)).toHaveAttribute('aria-disabled', 'true');
      expect(claims(s), 'nothing of the visitor\'s to take back').toEqual(['claim']);
      await shot(s, `${brand}-recorded`);
      // A press says why, and asks no question of the browser's.
      await s.w(START).click({ force: true });
      await expect(s.w(SAY)).toHaveText(W.call_recording);
      expect(await lk(s, 'asked')).toHaveLength(1);
      s.server.share = { holder: null, mine: false, blocked: null };
      await lk(s, 'recording', false);
      await s.page.clock.fastForward(1_000);
      await expect(s.w(START)).not.toHaveAttribute('aria-disabled', 'true');
      await expect(s.w('.gs-share [data-share-warn]')).toHaveText(W.warn);
    });
  });

  test(`${brand}: the visitor hangs up: the screen goes with the call`, async ({ browser }) => {
    await withCall(browser, brand, 'voice', {}, async (s) => {
      await show(s);
      await s.w('.scr.on .dock [data-action=end]').click();
      expect(await lk(s, 'screens')).toEqual(NOTHING);
      await expect(s.w('.gs-share-bar')).toHaveCount(0);
      await s.waitScreen('rating');
      await expect(s.w('.gs-share')).toHaveCount(0);
      await expect.poll(() => claims(s)).toEqual(['claim', 'stop: interrupted']);
    });
  });
}

// ─── where it stands ─────────────────────────────────────────────────────
test.describe('short screens: the call\'s buttons whole and in reach with every part of a shown screen', () => {
  const sizes: Array<{ viewport: { width: number; height: number }; mobile: boolean }> = [
    { viewport: { width: 1280, height: 720 }, mobile: false },
    { viewport: { width: 1366, height: 650 }, mobile: false },
    { viewport: { width: 390, height: 600 }, mobile: true },
    { viewport: { width: 320, height: 568 }, mobile: true },
  ];
  for (const { viewport, mobile } of sizes) {
    for (const brand of BRANDS) {
      for (const type of ['voice', 'video'] as const) {
        test(`${brand}, ${type}, ${viewport.width}×${viewport.height}`, async ({ browser }) => {
          await withCall(browser, brand, type, { viewport, mobile }, async (s) => {
            const at = `${brand}-${type}-${viewport.width}x${viewport.height}`;
            const stands = async (look: string) => {
              await s.frames();
              await shot(s, `${at}-${look}`);
              await callInReach(s);
              const [node, dock] = [await boxOf(s.w('.gs-share')), await boxOf(s.w('.scr.on > :is(.dock, .vdock)'))];
              expect(inside(node, screenBox(s)), `${look}: in the screen`).toBe(true);
              expect(node.bottom, `${look}: above the call's buttons`).toBeLessThanOrEqual(dock.top + 0.5);
              // Nothing of it is cut off by its own box, or sticks out of it.
              expect(await s.w('.gs-share').evaluate((el) => {
                const b = el.getBoundingClientRect();
                return [...el.querySelectorAll<HTMLElement>('button, p, figure')].filter((x) => x.checkVisibility()).map((x) => ({ x, r: x.getBoundingClientRect() }))
                  .filter(({ r }) => r.left < b.left - 1 || r.right > b.right + 1 || r.top < b.top - 1 || r.bottom > b.bottom + 1).map(({ x }) => x.outerHTML.slice(0, 80));
              }), `${look}: nothing sticks out`).toEqual([]);
            };
            await stands('ready');
            await show(s);
            await stands('live');
            expect(inside(await boxOf(s.w(BAR)), screenBox(s))).toBe(true);
            await s.w('.gs-share [data-share-stop]').click();
            await expect(s.w(BAR)).toBeHidden();
            await lk(s, 'show', OPERATOR);
            await playing(s, THEIRS);
            await stands('theirs');
            await whole(s, THEIRS);
          });
        });
      }
    }
  }
});

test('another language, picked while a screen is shown: its words and its side change, the screen stays', async ({ browser }) => {
  await withCall(browser, 'webyar', 'voice', { boot: mergeJson(inCall('webyar', 'voice').boot as JsonObject, { i18n: { default_locale: 'fa', available_locales: ['fa', 'en'] } }) }, async (s) => {
    await show(s);
    await expect(s.w(BAR)).toHaveAttribute('dir', 'rtl');
    await s.page.evaluate(() => { (window as unknown as { CallCenterWidget: { setLocale(id: string): void } }).CallCenterWidget.setLocale('en'); });
    await expect(s.w(`${BAR} [data-share-line]`)).toHaveText(shareWordsOf('en').live);
    for (const it of [BAR, '.gs-share']) {
      await expect(s.w(it)).toHaveAttribute('dir', 'ltr');
      await expect(s.w(it)).toHaveAttribute('lang', 'en');
    }
    await expect(s.w('.scr.on > .gs-share [data-share-stop]')).toHaveText(shareWordsOf('en').stop);
    await playing(s, `${PREVIEW} video`);
    expect(await lk(s, 'screens')).toEqual({ shown: 1, captured: 1 });
    expect(claims(s)).toEqual(['claim']);
  });
});

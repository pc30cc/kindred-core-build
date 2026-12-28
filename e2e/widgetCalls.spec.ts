/**
 * Calls in the chat (docs/visitor-widget/P7.md §7.1 to §7.4), real Chromium,
 * the files a build ships, both widgets on one customer's page, in the chat's
 * six templates, on a desktop and a phone (harness/chatCall.ts):
 *
 *   · the call center's calls stand above the composer, whole and in reach,
 *     and take nothing of the thread from the visitor's sight; a press opens
 *     the call widget, which starts it, with the keyboard in it, and the chat
 *     leads back into a call that runs;
 *   · nobody there: it is said, and a callback is asked for in the call
 *     widget's own form; "book a time" without a page does the same;
 *   · a screen the operator shows in the chat's own call stands whole in it,
 *     as it is: never cut, turned or mirrored, on the small card too, with
 *     the clock and the end of the call in reach, and on a phone held
 *     sideways; a still one is left alone;
 *   · the visitor's own is shown after their click only, and said over the
 *     page for as long as it is, chat open or closed, with Stop beside it,
 *     and nothing of a chat that fills a narrow window under it.
 *
 * The calls' servers and the media are in memory: a real room is
 * e2e/callActionsFullStack.spec.ts's (LIVEKIT_REAL=1). SHOTS_DIR=<folder> keeps a picture of each.
 */
import { test, expect, type Browser, type Locator } from '@playwright/test';
import path from 'node:path';
import { ChatCallPage, type ChatCallOptions } from './harness/chatCall';
import { buildWidgets, cutWords, type LanguageBuild } from './harness/languageWidget';
import { CHAT_TEMPLATES as TEMPLATES } from './harness/layoutMatrix';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium(), args: ['--autoplay-policy=no-user-gesture-required'] } });

const builds = new Map<string, LanguageBuild>();
const intl = (template: string) => template.includes('intl');
/** The edition's own build, made once. */
function buildFor(template: string): LanguageBuild {
  const brand = intl(template) ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const DEVICES = [['desktop', false], ['phone', true]] as const;
type Options = Omit<ChatCallOptions, 'offered' | 'template'>;
/** A visitor's page, in the edition's own language; whatever it does, it breaks nothing and asks nobody else. */
async function visit(browser: Browser, template: string, options: Options, look: (s: ChatCallPage) => Promise<void>): Promise<void> {
  const s = await ChatCallPage.open(browser, buildFor(template), { ...options, template, offered: [intl(template) ? 'en' : 'fa'] });
  try {
    await look(s);
    expect(s.site.errors, 'nothing broke').toEqual([]);
    expect(s.site.foreign, 'nobody else was asked').toEqual([]);
  } finally {
    await s.close();
  }
}
async function shot(s: ChatCallPage, name: string): Promise<void> {
  if (process.env.SHOTS_DIR) await s.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}

type Box = NonNullable<Awaited<ReturnType<ChatCallPage['box']>>>;
const boxOf = async (s: ChatCallPage, where: Locator): Promise<Box> => (await s.box(where))!;
const inside = (inner: Box, outer: Box) => inner.left >= outer.left - 0.5 && inner.right <= outer.right + 0.5 && inner.top >= outer.top - 0.5 && inner.bottom <= outer.bottom + 0.5;
/** What a press in the middle of it would reach is it, or something in it. */
const inReach = (where: Locator) => where.first().evaluate((el) => {
  const b = el.getBoundingClientRect();
  const hit = (el.getRootNode() as ShadowRoot).elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
  return !!hit && el.contains(hit);
});
const names = (s: ChatCallPage) => s.row.locator('[data-calls-do]').evaluateAll((all) => all.map((b) => b.getAttribute('data-calls-do')));
const callPanel = (s: ChatCallPage) => s.call('.ccw-root.ccw-is-open .ccw-panel');
const screenOf = (s: ChatCallPage, name: string) => s.call(`.ccw-panel .scr.on[data-screen="${name}"]`);

for (const template of TEMPLATES) {
  for (const [device, phone] of DEVICES) {
    test(`${template}, ${device}: the call center's calls in the chat, and back into the one that runs`, async ({ browser }) => {
      await visit(browser, template, { phone, calls: { actions: true } }, async (s) => {
        await s.openChat();
        // The thread stands at its end; the call widget comes to the page after it.
        const last = s.chat('.msg-row').last();
        await expect.poll(() => inReach(last)).toBe(true);
        await s.addCallWidget();
        await s.row.waitFor();
        expect(await names(s)).toEqual(['voice', 'video', 'callback']);
        for (const kind of ['voice', 'video', 'callback']) await expect(s.row.locator(`[data-calls-do="${kind}"]`)).toHaveText(s.word(kind));
        await s.page.waitForTimeout(400);
        await shot(s, `${template}--${device}--row`);

        // Whole, in the panel, right above the composer, and the last message still in sight above it.
        const [row, zone, panel] = [await boxOf(s, s.row), await boxOf(s, s.chat('[data-composer-zone]')), await boxOf(s, s.chat('.panel'))];
        expect(inside(row, panel)).toBe(true);
        expect(Math.abs(row.bottom - zone.top)).toBeLessThanOrEqual(1);
        expect(inside(zone, panel), 'the composer keeps its place').toBe(true);
        expect((await boxOf(s, last)).bottom).toBeLessThanOrEqual(row.top + 1);
        for (const b of await s.row.locator('button').all()) {
          const box = await boxOf(s, b);
          expect(inside(box, row) && await inReach(b)).toBe(true);
          expect(box.height).toBeGreaterThanOrEqual(phone ? 44 : 38);
        }
        expect(await cutWords(s.page, 'row')).toEqual([]);

        // Voice: the call widget takes it from here, and the chat makes room.
        await s.row.locator('[data-calls-do="voice"]').click();
        await screenOf(s, 'queue').waitFor();
        await expect(s.chat('.panel.visible')).toHaveCount(0);
        expect(s.center.calls('POST', /\/calls\/request$/)).toMatchObject([{ body: { call_type: 'voice' } }]);
        await expect.poll(() => s.page.evaluate(() => {
          const host = document.getElementById('call-center-widget-host')!;
          return document.activeElement === host && !!host.shadowRoot!.activeElement?.closest('.ccw-panel');
        }), 'the keyboard is in it').toBe(true);
        await shot(s, `${template}--${device}--started`);

        // Small, and the chat again: one way back in, and no second call.
        await s.call('.scr.on [data-action=minimize]').first().click();
        await expect(callPanel(s)).toHaveCount(0);
        await s.openChat();
        await expect.poll(() => names(s)).toEqual(['resume']);
        await expect(s.row).toHaveText(s.word('resume'));
        await shot(s, `${template}--${device}--running`);
        await s.row.locator('[data-calls-do="resume"]').click();
        await screenOf(s, 'queue').waitFor();
        await expect(s.chat('.panel.visible')).toHaveCount(0);
        expect(s.center.calls('POST', /\/calls\/request$/)).toHaveLength(1);
      });
    });

    test(`${template}, ${device}: nobody to call right now: it is said, and a callback asked for`, async ({ browser }) => {
      await visit(browser, template, { phone, calls: { actions: true }, boot: { presence: { any_available: false } } }, async (s) => {
        await s.openChat();
        await s.addCallWidget();
        await s.row.waitFor();
        expect(await names(s)).toEqual(['callback']);
        await expect(s.row.locator('[data-calls-say]')).toHaveText(s.word('away'));
        await s.page.waitForTimeout(400);
        await shot(s, `${template}--${device}--away`);
        expect(await cutWords(s.page, 'away')).toEqual([]);
        expect(inside(await boxOf(s, s.row), await boxOf(s, s.chat('.panel')))).toBe(true);
        await s.row.locator('[data-calls-do="callback"]').click();
        await screenOf(s, 'callback').waitFor();
        await expect(s.chat('.panel.visible')).toHaveCount(0);
      });
    });

    for (const channel of ['video', 'audio'] as const) {
      test(`${template}, ${device}: the operator's screen in the chat's ${channel} call, whole, at both sizes`, async ({ browser }) => {
        await visit(browser, template, { phone, calls: { share: true }, invitation: channel }, async (s) => {
          await s.openChat();
          await s.join();
          const video = s.chat('[data-gs-share] [data-share-video]');
          await expect(s.chat('[data-gs-share]')).toHaveCount(1);
          await expect(video, 'nothing is shown yet').toBeHidden();
          const stage = channel === 'video' ? s.chat('[data-call-topbar], .gs-call-topbar') : s.chat('.gs-call-voice-stage');
          const alone = await boxOf(s, stage);
          await s.page.waitForTimeout(300);
          await shot(s, `${template}--${device}--${channel}--connected`);
          expect(await cutWords(s.page, 'connected', ['gs-widget', '[data-call-host]'])).toEqual([]);
          expect(alone.height).toBeGreaterThan(0);

          await s.room((room) => room.show());
          await expect(s.chat('[data-gs-share]')).toHaveAttribute('data-shown', 'theirs');
          await playing(video);
          await s.page.waitForTimeout(300);
          await shot(s, `${template}--${device}--${channel}--shown`);
          const surface = await boxOf(s, s.chat('[data-call-surface][data-phase]'));
          const picture = await whole(s, video);
          expect(picture.width / surface.width, 'the picture has the width of the call').toBeGreaterThan(0.85);
          await callInReach(s, picture, channel, surface);
          expect(await cutWords(s.page, 'shown', ['gs-widget', '[data-call-host]'])).toEqual([]);

          // The small card is the picture, with the clock and the end of the call on it; a press on it is the way back.
          await s.chat('[data-call-size]').click();
          await expect(s.chat('[data-call-host].is-mini')).toHaveCount(1);
          await s.page.waitForTimeout(400);
          await shot(s, `${template}--${device}--${channel}--small`);
          const card = await boxOf(s, s.chat('[data-call-host]'));
          const small = await whole(s, video);
          expect(inside(small, card)).toBe(true);
          expect(small.width / card.width, 'the card is the picture').toBeGreaterThan(0.95);
          expect(await inReach(s.chat('[data-call-action="hangup"]'))).toBe(true);
          expect(inside(await boxOf(s, s.chat('[data-call-action="hangup"]')), card)).toBe(true);
          await s.page.mouse.click(card.left + card.width / 2, card.top + card.height / 2 - 6);
          await expect(s.chat('[data-call-host].is-mini')).toHaveCount(0);

          // Over: the call's own screen as it was.
          await s.room((room) => room.hide());
          await expect(s.chat('[data-gs-share]')).toHaveAttribute('data-shown', '');
          await expect(video).toBeHidden();
          expect(await boxOf(s, stage)).toEqual(alone);
          await s.chat('[data-call-action="hangup"]').click();
          await expect(s.chat('[data-gs-share], [data-gs-share-bar]')).toHaveCount(0);
        });
      });
    }
  }

  test(`${template}: the visitor's own screen, after their click, said over the page until it stops`, async ({ browser }) => {
    await visit(browser, template, { calls: { share: true }, invitation: 'video' }, async (s) => {
      await s.openChat();
      await s.join();
      const bar = s.chat('[data-gs-share-bar]');
      const start = s.chat('[data-gs-share] [data-share-start]');
      await expect(start).toHaveText(s.word('share'));
      await expect(s.chat('[data-share-warn]')).toHaveText(s.word('warn'));
      expect(await inReach(start)).toBe(true);
      await expect(bar).toBeHidden();
      expect(await s.room((room) => room.asked)).toEqual([]);

      await start.click();
      await expect(bar).toBeVisible();
      await expect(bar.locator('[data-share-line]')).toHaveText(s.word('live'));
      expect(await s.room((room) => ({ asked: room.asked, ...room.screens() }))).toEqual({ asked: [{ click: true }], captured: 1, shown: 1 });
      expect(s.own.calls('POST', /^\/screen-share$/)).toMatchObject([{ body: { sid: 'PA_visitor' } }]);
      // A picture of what they show, for them alone, small: the call keeps its own screen.
      await expect(s.chat('[data-share-preview]')).toBeVisible();
      await playing(s.chat('[data-share-preview] video'));
      await expect(s.chat('[data-share-video]'), 'the operator shows none').toBeHidden();
      await s.page.waitForTimeout(300);
      await shot(s, `${template}--desktop--own`);
      expect(await cutWords(s.page, 'own', ['gs-widget', '[data-call-host]'])).toEqual([]);
      await callInReach(s, await boxOf(s, s.chat('[data-share-preview]')), 'video', await boxOf(s, s.chat('[data-call-surface][data-phase]')));

      // In a narrow window the chat fills the page, below the bar: the call's buttons, and the chat's own once the call is small.
      const desktop = s.page.viewportSize()!;
      await s.page.setViewportSize({ width: 360, height: 760 });
      await expect(s.chat('.shell.gs-mobile-open')).toHaveCount(1);
      await s.page.waitForTimeout(300);
      await shot(s, `${template}--narrow--own`);
      const surface = await boxOf(s, s.chat('[data-call-surface][data-phase]'));
      expect(surface.top).toBeGreaterThanOrEqual((await boxOf(s, bar)).bottom);
      await callInReach(s, await boxOf(s, s.chat('[data-share-preview]')), 'video', surface);
      await s.chat('[data-call-size]').click();
      await expect(s.chat('[data-call-host].is-mini')).toHaveCount(1);
      await s.page.waitForTimeout(300);
      await shot(s, `${template}--narrow--own-small`);
      await s.chat('.panel-close').click();
      await expect(s.chat('.panel.visible')).toHaveCount(0);
      await s.page.setViewportSize(desktop);

      // At the top of the page, over everything of it, also once the chat is closed.
      const at = await boxOf(s, bar);
      const { width } = s.page.viewportSize()!;
      expect(Math.abs((at.left + at.right) / 2 - width / 2)).toBeLessThanOrEqual(1);
      expect([at.top > 0 && at.top < 40, at.right - at.left < width]).toEqual([true, true]);
      await s.page.waitForTimeout(300);
      await shot(s, `${template}--desktop--own-closed`);
      expect(await cutWords(s.page, 'bar', ['gs-widget', '[data-gs-share-bar]'])).toEqual([]);
      const stop = bar.locator('[data-share-stop]');
      expect(await inReach(stop)).toBe(true);
      await stop.click();
      await expect(bar).toBeHidden();
      expect(await s.room((room) => room.screens())).toEqual({ captured: 0, shown: 0 });
      await expect.poll(() => s.own.calls('POST', /^\/screen-share\/stop$/).map((c) => (c.body as { reason: string }).reason)).toEqual(['stopped']);
    });
  });
}

/** Until the picture plays. */
async function playing(video: Locator): Promise<void> {
  await expect.poll(() => video.evaluate((v: HTMLVideoElement) => !v.paused && v.readyState >= 2 && v.videoWidth > 0)).toBe(true);
}

/**
 * The picture of the shown screen in `video`, as the visitor's own screen has
 * it: its four corners are where the operator's are, in their colours, so
 * nothing of it is cut off, turned or mirrored. Answers its box, without what
 * is beside it in the element.
 */
async function whole(s: ChatCallPage, video: Locator): Promise<Box> {
  const seen = await video.evaluate((v: HTMLVideoElement) => {
    const b = v.getBoundingClientRect(), scale = Math.min(b.width / v.videoWidth, b.height / v.videoHeight);
    const [w, h] = [v.videoWidth * scale, v.videoHeight * scale];
    return { size: [v.videoWidth, v.videoHeight], left: b.left + (b.width - w) / 2, top: b.top + (b.height - h) / 2, width: w, height: h };
  });
  expect(seen.size, 'the operator\'s own size').toEqual([1600, 900]);
  const png = (await s.page.screenshot()).toString('base64');
  const colours = await s.page.evaluate(async ({ png, at }) => {
    const image = new Image();
    image.src = `data:image/png;base64,${png}`;
    await image.decode();
    const to = Object.assign(document.createElement('canvas'), { width: image.width, height: image.height }).getContext('2d')!;
    to.drawImage(image, 0, 0);
    // Which of its four colours stands in each corner's square, also under the shade of a card's buttons (a round corner and a line over it are nearer the edge).
    const near = ([r, g, b]: number[]) => (r > 2 * g && r > 2 * b ? 'red' : g > 2 * r && g > 2 * b ? 'green' : b > 2 * r && b > 2 * g ? 'blue' : r > 2 * b && g > 2 * b ? 'yellow' : `${r},${g},${b}`);
    return [[0.05, 0.09], [0.95, 0.09], [0.05, 0.91], [0.95, 0.91]]
      .map(([x, y]) => near([...to.getImageData(Math.round(at.left + at.width * x), Math.round(at.top + at.height * y), 1, 1).data]));
  }, { png, at: seen });
  expect(colours).toEqual(['red', 'green', 'blue', 'yellow']);
  const { left, top, width, height } = seen;
  return { left, top, width, height, right: left + width, bottom: top + height };
}

/** The clock and every button of the call are on screen, in reach, and not under `picture`. */
async function callInReach(s: ChatCallPage, picture: Box, channel: 'audio' | 'video', surface: Box): Promise<void> {
  const clear = (b: Box) => b.right <= picture.left + 1 || b.left >= picture.right - 1 || b.bottom <= picture.top + 1 || b.top >= picture.bottom - 1;
  const parts: Array<[string, Locator]> = [
    ['clock', s.chat('[data-call-timer]')], ['mic', s.chat('[data-call-action="mic"]')], ['hangup', s.chat('[data-call-action="hangup"]')], ['size', s.chat('[data-call-size]')],
    ...(channel === 'video' ? [['cam', s.chat('[data-call-action="cam"]')], ['self', s.chat('[data-call-local-pip]')]] as Array<[string, Locator]> : []),
  ];
  for (const [name, where] of parts) {
    const b = await boxOf(s, where);
    expect({ name, on: inside(b, surface), clear: clear(b), reach: await inReach(where) }).toEqual({ name, on: true, clear: true, reach: true });
  }
}

test('a screen that does not change is left alone: the same picture, put there once, beside a camera that moves', async ({ browser }) => {
  await visit(browser, 'default', { calls: { share: true }, invitation: 'video' }, async (s) => {
    await s.openChat();
    await s.join();
    await s.room((room) => room.show(true));
    const video = s.chat('[data-gs-share] [data-share-video]');
    await expect.poll(() => video.evaluate((v: HTMLVideoElement) => v.videoWidth)).toBe(1600);
    await video.evaluate((v: HTMLVideoElement) => { Object.assign(window, { __was: [v, v.srcObject, (v.srcObject as MediaStream).getTracks()[0]] }); });
    const before = await s.room((room) => room.attached);
    await s.page.waitForTimeout(9_000);
    expect(await video.evaluate((v: HTMLVideoElement) => {
      const [el, stream, track] = (window as unknown as { __was: unknown[] }).__was;
      return [v === el, v.srcObject === stream, (v.srcObject as MediaStream).getTracks()[0] === track, v.paused];
    })).toEqual([true, true, true, false]);
    expect(before.screen_share).toBe(1);
    expect(await s.room((room) => room.attached)).toEqual(before);
    await whole(s, video);
  });
});

for (const template of TEMPLATES) {
  test(`${template}, a phone on its side: the operator's screen has the height the cameras had, and they stand beside it`, async ({ browser }) => {
    await visit(browser, template, { phone: true, viewport: { width: 844, height: 390 }, calls: { share: true }, invitation: 'video' }, async (s) => {
      await s.openChat();
      await s.join();
      await s.room((room) => room.show());
      const video = s.chat('[data-gs-share] [data-share-video]');
      await playing(video);
      await s.page.waitForTimeout(300);
      await shot(s, `${template}--side--shown`);
      const picture = await whole(s, video);
      expect(picture.height).toBeGreaterThan(170);
      const camera = await boxOf(s, s.chat('[data-call-remote-video]'));
      expect(camera.right <= picture.left || camera.left >= picture.right, 'the operator\'s camera beside it').toBe(true);
      await callInReach(s, picture, 'video', await boxOf(s, s.chat('[data-call-surface][data-phase]')));
      expect(await inReach(s.chat('[data-share-full]'))).toBe(true);
      // The small card is the picture there too, without them.
      await s.chat('[data-call-size]').click();
      await expect(s.chat('[data-call-host].is-mini')).toHaveCount(1);
      await s.page.waitForTimeout(400);
      await shot(s, `${template}--side--small`);
      expect((await whole(s, video)).width / (await boxOf(s, s.chat('[data-call-host]'))).width).toBeGreaterThan(0.95);
    });
  });
}

for (const template of ['t1', 't2-intl']) {
  test(`${template}: "book a time" without a page asks for a callback while one is to be had`, async ({ browser }) => {
    const topic = { label: 'Talk to sales', callback: 'Request a callback', departmentId: 'dep-tech' };
    // An hour of tomorrow, which the team can be called at.
    const at = new Date((Math.ceil(Date.now() / 3_600_000) + 24) * 3_600_000).toISOString();
    await visit(browser, template, {
      home: true, calls: { actions: true }, config: { templateOptions: { topics: [topic], homeTopics: true } }, boot: { callback_policy: { slots: [{ at, available: true }] } },
    }, async (s) => {
      await s.openChat();
      const chip = s.chat('.home-root [data-topic]');
      await expect(chip).toHaveText(topic.label);
      await s.addCallWidget();
      await expect(chip).toHaveText(topic.callback);
      await shot(s, `${template}--desktop--topic`);
      await chip.click();
      await screenOf(s, 'callback').waitFor();
      await expect(s.chat('.panel.visible')).toHaveCount(0);
      // The call widget's own form, to its end: a real request, for the hour the visitor picked and the topic's department.
      await s.call('.scr.on [data-field=callback_when][data-value=later]').click();
      await s.call('.scr.on [data-action=slot]').click();
      await s.call('.scr.on [data-action=continue]').click();
      await s.call('.scr.on input[type=tel]').fill('09121234567');
      await s.call('.scr.on input[type=tel]').press('Enter');
      await screenOf(s, 'scheduled').waitFor();
      expect(s.center.calls('POST', /\/callbacks\/request$/)).toMatchObject([{ body: { scheduled_for: at, department_id: topic.departmentId, phone: '09121234567' } }]);
    });
  });
}

test('the operator would like to see the visitor\'s screen: a question over the page, and nothing starts without their click', async ({ browser }) => {
  await visit(browser, 't2', { calls: { share: true }, invitation: 'audio' }, async (s) => {
    await s.openChat();
    await s.join();
    await s.room((room) => room.ask());
    const bar = s.chat('[data-gs-share-bar]');
    await expect(bar.locator('[data-share-line]')).toHaveText(s.word('asked'));
    await s.page.waitForTimeout(300);
    await shot(s, 't2--desktop--asked');
    expect(await cutWords(s.page, 'asked', ['gs-widget', '[data-gs-share-bar]'])).toEqual([]);
    expect(await s.room((room) => room.asked)).toEqual([]);
    await bar.locator('[data-share-accept]').click();
    await expect(bar).toHaveAttribute('data-mode', 'live');
    expect(await s.room((room) => room.asked)).toEqual([{ click: true }]);
    // The browser's own stop ends it as ours does.
    await s.room((room) => room.stopNatively());
    await expect(bar).toBeHidden();
    await expect.poll(() => s.own.calls('POST', /^\/screen-share\/stop$/).map((c) => (c.body as { reason: string }).reason)).toEqual(['source_ended']);
    // The right goes with that stop, a moment later: a share begun before it does would be taken back with it.
    await expect.poll(() => s.room((room) => room.mayShow())).toBe(false);
    // Answered with the keyboard, and stopped with it: the bar goes, and the keyboard stands at the call's own button to share.
    const start = s.chat('[data-gs-share] [data-share-start]');
    for (const answer of ['decline', 'accept', 'stop']) {
      if (answer !== 'stop') await s.room((room) => room.ask());
      await bar.locator(`[data-share-${answer}]`).focus();
      await s.page.keyboard.press('Enter');
      if (answer === 'accept') await expect(bar.locator('[data-share-stop]')).toBeFocused();
      else await expect(start).toBeFocused();
    }
  });
});

test('a phone has no button to show a screen, and sees one', async ({ browser }) => {
  await visit(browser, 't1', { phone: true, calls: { share: true }, invitation: 'video' }, async (s) => {
    await s.openChat();
    await s.join();
    expect(s.own.calls('POST', /^\/join$/)).toMatchObject([{ body: { screen_share: { view: true, start: false } } }]);
    await expect(s.chat('[data-share-start]')).toBeHidden();
    await s.room((room) => room.show());
    await playing(s.chat('[data-gs-share] [data-share-video]'));
    await expect(s.chat('[data-share-start]')).toBeHidden();
  });
});

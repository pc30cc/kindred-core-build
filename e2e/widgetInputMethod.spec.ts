/**
 * Writing through an input method (Japanese, Chinese, Korean), in every
 * template of the chat widget and in the call widget of both brands. The
 * composition is Chromium's own (CDP `Input.imeSetComposition`), and so are
 * its keys: a browser gives a key its input method takes the code 229, beside
 * its name. The Enter that ends a word sends no form, the Escape that gives it
 * up closes nothing; the same keys do what they say once the word stands. By
 * module, and Safari's way of marking the key:
 * src/test/widget/inputMethodKeys.test.ts.
 */
import { test, expect, type CDPSession, type Page } from '@playwright/test';
import { openCallSession } from './harness/callSession';
import { BRANDS } from './harness/callScreensFixture';
import { buildWidgets, LanguageSite, type LanguageBuild } from './harness/languageWidget';
import { CHAT_TEMPLATES } from './harness/layoutMatrix';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const builds = new Map<string, LanguageBuild>();
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

/** The keys as the page hears them, before the widget does: name, composing, code. */
const heard = (page: Page) => page.evaluate(() => (window as unknown as { __keys: unknown[] }).__keys.splice(0));
const listen = (page: Page) => page.evaluate(() => {
  const keys: unknown[] = [];
  Object.assign(window, { __keys: keys });
  window.addEventListener('keydown', (e) => keys.push([e.key, e.isComposing, e.keyCode]), true);
});

/** `text` being written in the field with the focus, and then `key`, which the input method takes. */
async function writeAnd(cdp: CDPSession, page: Page, text: string, key: 'Enter' | 'Escape'): Promise<void> {
  await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
  for (const type of ['rawKeyDown', 'keyUp'] as const) await cdp.send('Input.dispatchKeyEvent', { type, key, code: key, windowsVirtualKeyCode: 229, nativeVirtualKeyCode: 229 });
  expect(await heard(page)).toEqual([[key, true, 229]]);
  await page.waitForTimeout(600);
}

for (const template of CHAT_TEMPLATES) {
  test(`${template}: the keys that end or give up a word are not the widget's`, async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1200, height: 800 }, reducedMotion: 'reduce' });
    const s = new LanguageSite(await context.newPage(), buildFor(template), {
      template, offered: ['ja', 'en'],
      identity: { identity_state: 'anonymous', contact: null, prechat: { ask_name: true, require_name: true, ask_email: false, require_email: false, ask_phone: false, require_phone: false, timing: 'always' } },
    });
    const { page } = s;
    const sent: unknown[] = [];
    page.on('request', (r) => { if (r.method() === 'POST' && r.url().includes('/identity/prechat')) sent.push((r.postDataJSON() as { name: string }).name); });
    await s.route(context);
    await s.startAt(null);
    await s.visit();
    await listen(page);
    await s.open();
    await page.locator('gs-widget .home-root:not(.wy-skeleton)').waitFor();
    await s.inst('i.__test.startNew()');
    const cdp = await context.newCDPSession(page);

    const name = page.locator('gs-widget [data-prechat="name"]');
    await name.click();
    await heard(page);
    await writeAnd(cdp, page, 'やまだ', 'Enter');
    expect(sent).toEqual([]);
    await expect(name).toHaveValue('やまだ');
    await cdp.send('Input.insertText', { text: '山田' });
    await expect(name).toHaveValue('山田');
    await name.press('Enter');
    await expect.poll(() => sent).toEqual(['山田']);

    const box = page.locator('gs-widget [data-msg-input]:visible');
    const panel = page.locator('gs-widget .panel');
    await box.click();
    await heard(page);
    await writeAnd(cdp, page, 'へんぴん', 'Escape');
    await expect(panel).toHaveClass(/\bvisible\b/);
    await expect(box).toHaveValue('へんぴん');
    await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
    await box.press('Escape');
    await expect(panel).not.toHaveClass(/\bvisible\b/);
    expect([s.errors, s.foreign]).toEqual([[], []]);
    await context.unrouteAll({ behavior: 'ignoreErrors' });
    await context.close();
  });
}

for (const brand of BRANDS) {
  test(`the call widget of ${brand}: the Escape that gives up a word leaves it open`, async ({ browser }) => {
    const s = await openCallSession(browser, { brand });
    try {
      await s.open();
      await s.w('.scr.on [data-action=callback]').click();
      await s.waitScreen('callback');
      await s.w('.scr.on [data-action=continue]').click();
      await listen(s.page);
      const field = s.w('.scr.on input[type=text]:not([name=company_website]), .scr.on textarea').first();
      await field.click();
      const cdp = await s.page.context().newCDPSession(s.page);
      await writeAnd(cdp, s.page, 'やまだ', 'Escape');
      await expect(s.w('.ccw-root')).toHaveClass(/\bccw-is-open\b/);
      await expect(field).toHaveValue('やまだ');
      await cdp.send('Input.imeSetComposition', { text: '', selectionStart: 0, selectionEnd: 0 });
      await field.press('Escape');
      await expect(s.w('.ccw-root')).not.toHaveClass(/\bccw-is-open\b/);
      expect([s.log.errors, s.log.foreign]).toEqual([[], []]);
    } finally { await s.close(); }
  });
}

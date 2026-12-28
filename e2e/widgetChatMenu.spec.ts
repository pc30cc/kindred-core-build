/**
 * What a visitor can do with their chat (docs/visitor-widget/P6.md §6), real
 * Chromium, the files each brand's build ships, the API in memory
 * (harness/languageWidget.ts), all six templates:
 *
 *   · an item of another part of the widget runs inside the visitor's own
 *     press, by hand and by keyboard (a browser opens a window, or prints,
 *     only then);
 *   · a list longer than the panel stays inside it and shows the item the
 *     keyboard is on, on a screen of any size;
 *   · End chat asks over everything else in the chat, keeps the keyboard to
 *     its two answers and ends it with one request; its rating comes after;
 *   · the rating's looks stand in the card, by hand and by keyboard;
 *   · in each of the twenty languages none of their words is cut off on a
 *     320 px phone.
 *
 * SHOTS_DIR=<folder> keeps a picture of each.
 */
import { test, expect, type Browser, type Locator, type Page } from '@playwright/test';
import path from 'node:path';
import { VISITOR_LANGUAGE_IDS } from '../shared/visitorLanguages';
import { atOnce, buildWidgets, cutWords, LanguageSite, WS, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { CHAT_TEMPLATES as TEMPLATES, faultLine, type Fault } from './harness/layoutMatrix';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const builds = new Map<string, LanguageBuild>();
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const CID = '33333333-3333-4333-8333-333333333333';
const PAST = '44444444-4444-4444-8444-444444444444';
type Row = Record<string, unknown>;
const back = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const closed = (): Row => ({
  id: 'd9', role: 'system', sender_type: 'system', text: 'The conversation was closed', time: back(0),
  metadata: { kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', agent_name: null, status: 'closed' },
});
const thread = (over = false): Row[] => [
  { id: 'd1', role: 'visitor', sender_type: 'contact', text: 'Hello, where is my order?', time: back(26), seen_at: back(25) },
  { id: 'd2', role: 'agent', sender_type: 'agent', sender_name: 'Sara', text: 'It left this morning.', time: back(24) },
  ...(over ? [closed()] : []),
];
const row = (id: string, over = false, unread = 0): Row => ({
  id, status: over ? 'closed' : 'open', preview: 'It left this morning.', unreadCount: unread, unreadReplies: unread, updatedAt: back(24), lastMessageAt: back(24), operatorName: 'Sara', hasVisitorMessage: true, endedAt: over ? back(24) : null,
});
const CSAT = { closed_id: 'd9', rateable: true, rating: null, operator: { name: 'Sara', avatar: null }, subject: 'operator', transcript: { available: true, to: 'n•••@example.com', confirm: 'k1' } };

/** What Core lent runtime-menu.js, caught on its way, and what the parts' items said when they ran. */
interface Caught {
  __lent: { ctx: { menuItems: Array<() => unknown>; menuChanged: (() => void) | null }; calls: () => boolean; print: () => void };
  __ran: Array<{ id: string; own: boolean; from: boolean }>;
}

interface Visit { language?: string; offered?: string[]; controls?: Row; width?: number; height?: number; past?: number; rows?: Row[] }
/** The visitor's conversation open, the parts of `controls` in. */
async function site(browser: Browser, template: string, { language, offered, controls = {}, width = 1280, height = 900, past, rows = thread() }: Visit = {}): Promise<LanguageSite> {
  const spoken = language ?? (template.includes('intl') ? 'en' : 'fa');
  const context = await browser.newContext({ viewport: { width, height }, timezoneId: 'Asia/Tehran', reducedMotion: 'reduce' });
  context.setDefaultTimeout(10_000);
  const page = await context.newPage();
  await page.addInitScript(() => {
    let kept: { create: (lent: unknown) => unknown } | undefined;
    Object.defineProperty(window, '__gs_mod_menu', {
      configurable: true,
      get: () => kept,
      set: (mod: { create: (lent: unknown) => unknown }) => { kept = { ...mod, create: (lent) => { (window as unknown as { __lent: unknown }).__lent = lent; return mod.create(lent); } }; },
    });
  });
  const s = new LanguageSite(page, buildFor(template), {
    template, offered: offered ?? [spoken], spoken, csat: CSAT,
    conversations: [row(CID, rows.length > 2, rows.length > 2 ? 1 : 0), ...(past === undefined ? [] : [row(PAST, true, past)])],
    threads: { [CID]: rows, [PAST]: thread(true) },
  });
  s.options.config = {
    modules: { ...(s.config().modules as Row), menu: s.url('runtime-menu.js'), 'part-controls': s.url('runtime-part-controls.js') },
    controls: { menu: true, window: false, end: true, export: true, words: wordsOf(spoken, 'controls'), styleUrl: s.url('runtime-menu.css'), ...controls },
  };
  await s.route(context);
  await s.startAt(CID);
  await s.visit();
  await s.open();
  // The module is in, and so is who draws the menu (in t1 and t2 the late pack).
  await page.waitForFunction(() => !!(window as unknown as Partial<Caught>).__lent?.ctx.menuChanged);
  await page.locator('gs-widget [data-chat-messages] .msg-row').first().waitFor();
  return s;
}
const close = async (s: LanguageSite) => { await s.page.context().unrouteAll({ behavior: 'ignoreErrors' }); await s.page.context().close(); };
const at = (page: Page, selector: string) => page.locator(`gs-widget ${selector}`);
const toggle = (page: Page) => at(page, '[data-chat-menu-toggle]');
const item = (page: Page, id: string) => at(page, `[data-chat-menu-action="${id}"]`);
async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}
/** What has the focus in the widget: its hook and that hook's value. */
const focused = (page: Page) => page.evaluate(() => {
  const el = document.querySelector('gs-widget')!.shadowRoot!.activeElement;
  const hook = el && [...el.attributes].find((a) => a.name.startsWith('data-chat-menu') || a.name.startsWith('data-sheet') || a.name.startsWith('data-csat'));
  return hook ? `${hook.name}${hook.value && `=${hook.value}`}` : el ? el.tagName : null;
});
/** Whether a press on the middle of `el` reaches it: it is on screen, and nothing lies over it. */
const reachable = (el: Locator) => el.evaluate((node) => {
  const box = node.getBoundingClientRect();
  const hit = (node.getRootNode() as ShadowRoot).elementFromPoint(box.left + box.width / 2, box.top + box.height / 2);
  return node.contains(hit);
});
/** On a phone the panel is the screen. */
async function resize(page: Page, width: number, height: number) {
  await page.setViewportSize({ width, height });
  await expect.poll(() => at(page, '.shell.gs-mobile-open').count()).toBe(width <= 640 ? 1 : 0);
}

for (const template of TEMPLATES) {
  test(`${template}: another part's item runs inside the visitor's own press; a long list stays in the panel`, async ({ browser }) => {
    const s = await site(browser, template, { offered: template.includes('intl') ? ['en', 'de'] : ['fa', 'en'], past: 2 });
    const { page } = s;
    await page.evaluate(() => {
      const w = window as unknown as Caught;
      w.__ran = [];
      // Until the press is over: what runs in a later task is not the visitor's own any more.
      let press: Event | null = null;
      window.addEventListener('click', (e) => { press = e; setTimeout(() => { press = null; }); }, true);
      const { ctx } = w.__lent;
      ctx.menuItems.push(() => [50, 55, 60, 61, 62, 65].map((order) => ({
        id: `part${order}`, order, disabled: order === 60, label: order === 61 ? 'A longer label of another part of the widget that runs over two lines' : `Another part, ${order}`,
        hint: order % 2 ? 'A line under it, which says a little more' : '',
        run: (from: Element) => { w.__ran.push({ id: `part${order}`, own: !!press?.isTrusted, from: from.matches('[data-chat-menu-toggle][aria-expanded="false"]') }); },
      })));
      ctx.menuChanged!();
    });
    const ids = ['history', 'sound', 'language', 'part50', 'part55', 'part60', 'part61', 'part62', 'part65', 'pdf', 'end'];
    for (const [width, height] of [[1280, 900], [1280, 520], [390, 720], [320, 568]]) {
      await resize(page, width, height);
      await toggle(page).click();
      await expect(at(page, '[data-chat-menu]')).toBeVisible();
      expect(await at(page, '[data-chat-menu-action]').evaluateAll((all) => all.map((el) => el.getAttribute('data-chat-menu-action')))).toEqual(ids);
      await shot(page, `menu-${template}-${width}x${height}`);
      for (const id of ids) {
        expect(await focused(page), `${width}x${height}`).toBe(`data-chat-menu-action=${id}`);
        expect(await reachable(item(page, id)), `${id} at ${width}x${height}`).toBe(true);
        await page.keyboard.press('ArrowDown');
      }
      const over = await page.evaluate(() => {
        const root = document.querySelector('gs-widget')!.shadowRoot!;
        const [panel, menu] = ['.panel', '[data-chat-menu]'].map((one) => root.querySelector(one)!.getBoundingClientRect());
        return [panel.left - menu.left, menu.right - panel.right, menu.bottom - panel.bottom].map((n) => Math.max(0, Math.round(n)));
      });
      expect(over, `${width}x${height}`).toEqual([0, 0, 0]);
      await page.keyboard.press('Escape');
      await expect(at(page, '[data-chat-menu]')).toBeHidden();
      expect(await focused(page)).toBe('data-chat-menu-toggle');
    }

    // By hand; one that is off does nothing, and says why.
    await toggle(page).click();
    await item(page, 'part60').click({ force: true });
    await item(page, 'part61').click();
    await expect(at(page, '[data-chat-menu]')).toBeHidden();
    // By keyboard, from the ⋯.
    expect(await focused(page)).toBe('data-chat-menu-toggle');
    await page.keyboard.press('Enter');
    for (let n = ids.indexOf('part65'); n; n--) await page.keyboard.press('ArrowDown');
    await page.keyboard.press('Enter');
    expect(await page.evaluate(() => (window as unknown as Caught).__ran)).toEqual([{ id: 'part61', own: true, from: true }, { id: 'part65', own: true, from: true }]);
    // Tab stops at the ⋯ and nowhere else in it (a list that scrolls is no stop); leaving it closes it, and the widget stays.
    await page.keyboard.press('Enter');
    await expect(at(page, '[data-chat-menu]')).toBeVisible();
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toBe('data-chat-menu-toggle');
    await page.keyboard.press('Tab');
    await expect(at(page, '[data-chat-menu]')).toBeHidden();
    await expect(at(page, '.panel.visible')).toBeVisible();
    expect(s.errors).toEqual([]);
    expect(s.foreign).toEqual([]);
    await close(s);
  });

  test(`${template}: End chat asks over the chat, and ends it once; then its rating`, async ({ browser }) => {
    const rows = thread();
    const s = await site(browser, template, { width: 390, height: 720, rows, controls: { rating: 'faces' } });
    const { page } = s;
    const ends: Array<{ url: string; body: unknown }> = [];
    await page.context().route('**/close', async (r) => {
      ends.push({ url: r.request().url(), body: r.request().postDataJSON() });
      rows.push(closed());
      await r.fulfill({
        status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': 'https://site.test', 'access-control-allow-credentials': 'true' },
        body: JSON.stringify({ ok: true, status: 'closed', closed_id: 'd9', already: false }),
      });
    });
    const input = at(page, '[data-msg-input]');
    const [keep, go] = ['[data-sheet-keep]', '[data-sheet-go]'].map((one) => at(page, one));
    const question = at(page, '[data-chat-sheet="end"]');
    const ask = async () => { await toggle(page).click(); await item(page, 'end').click(); await expect(question).toBeVisible(); };

    await input.fill('One more question');
    await ask();
    await shot(page, `end-${template}`);
    await expect(at(page, '[data-sheet-unsent]')).toBeVisible();
    expect(await focused(page)).toBe('data-sheet-keep');
    // Its two answers and the panel's own close are what a press reaches; the chat under it is not.
    for (const [el, on] of [[keep, true], [go, true], [at(page, '.panel-close'), true], [toggle(page), false], [input, false]] as const) expect(await reachable(el)).toBe(on);
    for (const next of ['data-sheet-go', 'data-sheet-keep', 'data-sheet-go']) {
      await page.keyboard.press('Tab');
      expect(await focused(page)).toBe(next);
    }
    await page.keyboard.press('Shift+Tab');
    expect(await focused(page)).toBe('data-sheet-keep');

    // Staying: by Escape, by its button, by a press beside it.
    await page.keyboard.press('Escape');
    await expect(question).toHaveCount(0);
    expect(await focused(page)).toBe('data-chat-menu-toggle');
    await ask();
    await keep.click();
    await expect(question).toHaveCount(0);
    await ask();
    await at(page, '.gs-over').click({ position: { x: 60, y: 200 } });
    await expect(question).toHaveCount(0);
    await expect(at(page, '.panel.visible')).toBeVisible();
    await expect(input).toHaveValue('One more question');
    expect(ends).toEqual([]);

    await ask();
    await go.dblclick();
    await expect(question).toHaveCount(0);
    await expect(at(page, '[data-csat] .gs-rate[data-rate-style="faces"]')).toBeVisible();
    await expect(input).toHaveValue('');
    expect(ends).toEqual([{ url: `https://api.widget.test/api/widget/conversations/${CID}/close`, body: { workspace_id: WS } }]);
    await toggle(page).click();
    await expect(item(page, 'end')).toHaveCount(0);
    expect(s.errors).toEqual([]);
    await close(s);
  });

  test(`${template}: the rating's looks stand in its card, by hand and by keyboard`, async ({ browser }) => {
    await atOnce(['stars', 'faces', 'numbers'], async (look) => {
      const s = await site(browser, template, { width: 320, height: 640, rows: thread(true), controls: { rating: look } });
      const { page } = s;
      const rated: unknown[] = [];
      await page.context().route('**/csat', async (r) => {
        if (r.request().method() !== 'POST') return r.fallback();
        rated.push((r.request().postDataJSON() as Row).rating);
        return r.fulfill({
          status: 200, contentType: 'application/json', headers: { 'access-control-allow-origin': 'https://site.test', 'access-control-allow-credentials': 'true' },
          body: JSON.stringify({ ok: true, rating: { score: 5, comment: null, rated_at: back(0) } }),
        });
      });
      const steps = at(page, '[data-csat] .gs-rate [data-csat-rate]');
      await expect(steps).toHaveCount(5);
      await steps.first().scrollIntoViewIfNeeded();
      const { card, all, lines } = await at(page, '[data-csat]').evaluate((el) => {
        const box = (node: Element) => { const b = node.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, width: b.width, height: b.height }; };
        const buttons = [...el.querySelectorAll('[data-csat-rate]')].map(box);
        return { card: box(el), all: buttons.sort((a, b) => a.left - b.left), lines: new Set(buttons.map((b) => Math.round(b.top))).size };
      });
      expect(lines, look).toBe(1);
      expect(all[0].left, look).toBeGreaterThanOrEqual(card.left);
      expect(all[4].right, look).toBeLessThanOrEqual(card.right);
      for (const [n, one] of all.entries()) {
        expect(Math.min(one.width, one.height), look).toBeGreaterThanOrEqual(36);
        if (n) expect(one.left, look).toBeGreaterThanOrEqual(all[n - 1].right);
      }
      await steps.nth(3).click();
      await expect(steps.nth(3)).toHaveAttribute('aria-pressed', 'true');
      expect(await focused(page)).toBe('data-csat-rate=4');
      await page.keyboard.press('Tab');
      await page.keyboard.press('Space');
      await expect(steps.nth(4)).toHaveAttribute('aria-pressed', 'true');
      await expect(steps.nth(3)).toHaveAttribute('aria-pressed', 'false');
      await shot(page, `rating-${template}-${look}`);
      await at(page, '[data-csat-submit]').click();
      await expect(at(page, '[data-csat] .gs-rate[aria-hidden="true"] .on')).toHaveCount(look === 'stars' ? 5 : 1);
      await expect(steps).toHaveCount(0);
      expect(rated).toEqual([5]);
      expect(s.errors).toEqual([]);
      await close(s);
    }, 3);
  });

  test(`${template}: none of their words is cut off in twenty languages, on a 320 px phone`, async ({ browser }) => {
    test.setTimeout(240_000);
    const cut: Fault[] = [];
    await atOnce(VISITOR_LANGUAGE_IDS, async (language) => {
      const s = await site(browser, template, {
        language, offered: [language, ...VISITOR_LANGUAGE_IDS.filter((x) => x !== language)], width: 320, height: 640, past: 2, controls: { transcript: true, rating: 'numbers' },
      });
      const { page } = s;
      const look = async (view: string) => {
        await shot(page, `words-${template}-${language}-${view}`);
        // (Names and the thread's own text may be shortened by the design; they are nobody's words here.)
        cut.push(...(await cutWords(page, view)).filter((c) => !/^(Nilufar|Sara|It left this morning\.|Hello, where is my order\?)$/.test(c.text)).map(({ text, over, what }) => ({ lang: language, where: view, text, over, what })));
      };
      // As long as they get: a call going on, and a printout on its way.
      await page.evaluate(() => { const { __lent: lent } = window as unknown as Caught; lent.calls = () => true; lent.print = () => {}; lent.ctx.menuChanged!(); });
      await toggle(page).click();
      await expect(item(page, 'transcript')).toBeVisible();
      await item(page, 'pdf').click();
      await expect(at(page, '[data-chat-note]')).toBeVisible();
      await toggle(page).click();
      await expect(item(page, 'pdf').locator('small')).toBeVisible();
      await expect(item(page, 'end').locator('small')).toHaveCount(1);
      await look('menu');
      await item(page, 'transcript').click();
      await expect(at(page, '[data-chat-sheet="transcript"]')).toBeVisible();
      await look('transcript');
      await page.keyboard.press('Escape');
      await page.evaluate(() => { const { __lent: lent } = window as unknown as Caught; lent.calls = () => false; lent.ctx.menuChanged!(); });
      await at(page, '[data-msg-input]').fill('One more question');
      await toggle(page).click();
      await item(page, 'end').click();
      await expect(at(page, '[data-sheet-unsent]')).toBeVisible();
      await look('end');
      await page.keyboard.press('Escape');
      await s.inst(`i.__test.openConversation('${PAST}')`);
      await expect(at(page, '[data-csat] .gs-rate[data-rate-style="numbers"]')).toBeVisible();
      await look('rating');
      expect(s.errors, language).toEqual([]);
      expect(s.foreign, language).toEqual([]);
      await close(s);
    });
    expect(cut.map(faultLine)).toEqual([]);
  });
}

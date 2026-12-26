/**
 * What the chat widget may say and offer (docs/visitor-widget/P2C.md §1, the
 * owner's decisions 1, 3 and 4), in a real browser with the files each brand's
 * build ships, in all six templates; the API is answered in memory:
 *
 *   · a reply time only when it was measured or the workspace wrote it; else
 *     whether the team is there, when it is back, or neutral words while
 *     nothing is known, and never an "online" dot beside those;
 *   · an open widget learns within a minute that the team left;
 *   · "book a time" opens the page that was given, and without one starts one
 *     conversation, with the department the topic names;
 *   · Template 1's saved topics come to its home only when it was asked for.
 *
 * SHOTS_DIR=<folder> keeps a picture of each state at 320, 390 and 1440 px.
 */
import { test, expect, type Browser, type Page } from '@playwright/test';
import path from 'node:path';
import { visitorTopics, type ChatTemplateTopic } from '../shared/chatTemplateCatalog';
import { buildWidgets, cutWords, LanguageSite, SITE, wordsOf, type LanguageBuild } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

type Say = Record<'online' | 'neutral' | 'measured' | 'own' | 'promise' | 'back', string | RegExp>;
const BRANDS = [
  {
    build: 'iran', locale: 'fa', templates: ['default', 't1', 't2'], book: 'رزرو زمان', ask: 'گفتگو با فروش',
    say: { online: /آنلاین/, neutral: 'پیام خود را بفرستید', measured: 'معمولاً در حدود ۵ دقیقه پاسخ می‌دهیم', own: 'شنبه تا چهارشنبه پاسخ می‌دهیم', promise: /دقیقه|به‌زودی|سریع|فوری/, back: /۹:۱۵/ } as Say,
  },
  {
    build: 'respok', locale: 'en', templates: ['intl', 't1-intl', 't2-intl'], book: 'Book a demo', ask: 'Talk to sales',
    say: { online: /online/i, neutral: 'Send us a message', measured: 'Usually replies in about 5 minutes', own: 'We answer Monday to Friday', promise: /minute|shortly|soon|quick|fast/i, back: /9:15/ } as Say,
  },
] as const;
type Brand = (typeof BRANDS)[number];
const SALES = '5f1c1a52-7d58-4c0e-9a35-0d5b1a6b2c10';
const SUPPORT = '5f1c1a52-7d58-4c0e-9a35-0d5b1a6b2c11';
const CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true' };
const BOOKING = 'https://booking.test/sales';

const builds = new Map<string, LanguageBuild>();
test.beforeAll(() => { for (const { build } of BRANDS) builds.set(build, buildWidgets(build)); });
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

const PHONE = { width: 390, height: 720 };
/** Tomorrow at 09:15 in Tehran (05:45 UTC), the zone of both the visitor and the workspace here. */
function tomorrow(): string {
  const at = new Date(Date.now() + 864e5);
  at.setUTCHours(5, 45, 0, 0);
  return at.toISOString();
}

interface Visit { availability?: Record<string, unknown>; topics?: ChatTemplateTopic[]; booking?: string | null; options?: Record<string, unknown>; config?: Record<string, unknown>; clock?: boolean; departments?: boolean }
/** Somebody who was never there opens the widget. */
async function visit(browser: Browser, brand: Brand, template: string, v: Visit = {}): Promise<LanguageSite> {
  const context = await browser.newContext({ viewport: PHONE, timezoneId: 'Asia/Tehran', reducedMotion: 'reduce' });
  const page = await context.newPage();
  if (v.clock) await page.clock.install();
  const server = wordsOf(brand.locale, 'server');
  const topics = v.topics ? visitorTopics(v.topics, { aiAnswers: false, locale: brand.locale, booking: v.booking }) : undefined;
  const s = new LanguageSite(page, builds.get(brand.build)!, {
    template, offered: [], spoken: brand.locale,
    config: {
      ...v.config,
      templateOptions: { ...(topics ? { topics } : {}), ...v.options },
      availability: { state: 'online', offline_mode: 'capture_message', liveChatEnabled: true, next_open_at: null, labels: { online: server.availOnline, offline: server.availOffline }, ...v.availability },
    },
  });
  await s.route(context);
  await context.route('https://booking.test/**', (r) => r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Booking</title>' }));
  if (v.departments) await context.route('**/api/widget/departments/visible**', (r) => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ mode: 'multi', visible_departments: [{ id: SALES, name: 'Sales' }, { id: SUPPORT, name: 'Support' }], default_department_id: null }) }));
  await s.startAt(null);
  await s.visit();
  await s.open();
  await s.page.locator('gs-widget .home-root').waitFor();
  return s;
}
async function leave(s: LanguageSite): Promise<void> {
  expect(s.errors).toEqual([]);
  await s.page.context().unrouteAll({ behavior: 'ignoreErrors' });
  await s.page.context().close();
}
const home = (page: Page) => page.locator('gs-widget .home-root');
const chip = (page: Page, label: string) => page.locator(`gs-widget [data-topic="${label}"]`);
const DOTS = 'gs-widget :is(.wy-online-dot, .live, .ondot, .pr, .pres .dot, .welc p i)';

/** The state at a small phone, a phone and a desktop: nothing cut, and a picture when asked for. */
async function look(s: LanguageSite, name: string): Promise<void> {
  for (const width of [320, 1440, 390]) {
    await s.page.setViewportSize({ width, height: width > 640 ? 900 : PHONE.height });
    await expect.poll(() => s.page.locator('gs-widget .shell.gs-mobile-open').count()).toBe(width > 640 ? 0 : 1);
    await s.page.waitForTimeout(200);
    expect((await cutWords(s.page, `${name} at ${width} px`)).filter((c) => c.what !== 'input.kb-search placeholder')).toEqual([]);
    if (process.env.SHOTS_DIR) await s.page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}-${width}.png`) });
  }
}

for (const brand of BRANDS) {
  for (const template of brand.templates) {
    test(`${template}: a reply time only when there is one, else whether the team is there`, async ({ browser }) => {
      test.setTimeout(90_000);
      const { say } = brand;
      const online = await visit(browser, brand, template);
      await expect(home(online.page)).toContainText(say.online);
      await expect(home(online.page)).not.toContainText(say.promise);
      await look(online, `${template}-online`);
      await online.inst("i.setTab('chat')");
      await expect(online.page.locator('gs-widget [data-msg-input]')).toBeVisible();
      expect(await online.page.locator('gs-widget .panel').innerText()).not.toMatch(say.promise);
      await leave(online);

      const measured = await visit(browser, brand, template, { config: { replyEstimate: { minutes: 5 } } });
      await expect(home(measured.page)).toContainText(say.measured);
      await leave(measured);

      const own = await visit(browser, brand, template, { config: { replyTimeText: say.own, replyEstimate: { minutes: 5 } } });
      await expect(home(own.page)).toContainText(say.own);
      await expect(home(own.page)).not.toContainText(say.promise);
      await leave(own);

      const away = await visit(browser, brand, template, { availability: { state: 'offline', next_open_at: tomorrow() } });
      await expect(home(away.page)).toContainText(say.back);
      await look(away, `${template}-away`);
      await leave(away);

      const nobodyKnows = await visit(browser, brand, template, { availability: { unknown: true } });
      await expect(home(nobodyKnows.page)).toContainText(say.neutral);
      await expect(home(nobodyKnows.page)).not.toContainText(say.online);
      await expect(home(nobodyKnows.page)).not.toContainText(say.promise);
      await expect(nobodyKnows.page.locator(DOTS).filter({ visible: true })).toHaveCount(0);
      await look(nobodyKnows, `${template}-unknown`);
      await leave(nobodyKnows);
    });

    test(`${template}: "book a time" opens its page, or asks the department it names, once`, async ({ browser }) => {
      const topics: ChatTemplateTopic[] = [{ label: brand.book, icon: 'chat', kind: 'link', booking: true, departmentId: SALES, fallback: brand.ask }];
      const options = template.startsWith('t1') ? { homeTopics: true } : {};
      const given = await visit(browser, brand, template, { topics, booking: BOOKING, options, departments: true });
      const [opened] = await Promise.all([given.page.context().waitForEvent('page'), chip(given.page, brand.book).click()]);
      await opened.waitForLoadState();
      expect(opened.url()).toBe(BOOKING);
      expect(await opened.evaluate(() => window.opener)).toBeNull();
      expect(given.messages).toEqual([]);
      await look(given, `${template}-booking`);
      await leave(given);

      const missing = await visit(browser, brand, template, { topics, booking: null, options, departments: true });
      await expect(chip(missing.page, brand.book)).toHaveCount(0);
      await chip(missing.page, brand.ask).click();
      await expect.poll(() => missing.messages.length).toBe(1);
      expect(missing.messages[0]).toMatchObject({ message: brand.ask, department_id: SALES });
      await expect(missing.page.locator('gs-widget [data-body]')).toContainText(brand.ask);
      await missing.page.waitForTimeout(400);
      expect(missing.messages).toHaveLength(1);
      await leave(missing);
    });

    if (template.startsWith('t1')) {
      test(`${template}: topics saved for a new conversation stay off the home until the workspace asks for them there`, async ({ browser }) => {
        const topics: ChatTemplateTopic[] = [{ label: brand.ask, icon: 'chat' }];
        const saved = await visit(browser, brand, template, { topics });
        await saved.page.waitForTimeout(700);
        await expect(chip(saved.page, brand.ask)).toHaveCount(0);
        await leave(saved);
        const asked = await visit(browser, brand, template, { topics, options: { homeTopics: true } });
        await expect(chip(asked.page, brand.ask)).toBeVisible();
        expect(asked.messages).toEqual([]);
        await leave(asked);
      });
    }

    test(`${template}: the team leaves while the widget is open: said within a minute`, async ({ browser }) => {
      const s = await visit(browser, brand, template, { clock: true });
      let asked = 0;
      await s.page.context().route('**/api/widget/availability**', (r) => {
        asked += 1;
        return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify({ availability: { state: 'offline', offline_mode: 'capture_message', live_chat_enabled: true, next_open_at: tomorrow(), labels: {} } }) });
      });
      await expect(home(s.page)).toContainText(brand.say.online);
      await s.page.clock.fastForward(60_000);
      await expect.poll(() => asked).toBeGreaterThan(0);
      await expect(home(s.page)).toContainText(brand.say.back);
      await leave(s);
    });
  }
}

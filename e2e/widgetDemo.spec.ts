/**
 * The two demo widgets a visitor meets for the first time (docs/visitor-widget/
 * demo/): a plain public page with the snippet the panel's Install tab gives
 * (both of its forms), an empty browser, the recommended configuration and the
 * draft articles of each brand, filled from the invented plans. The widget's
 * files are the ones that brand's build ships; the API is answered in memory
 * from the shared rules the server uses. Nothing leaves the machine.
 *
 * What must hold: nothing is sent before the visitor acts; a topic whose AI
 * does not answer, or whose page is not given, leads to the team in words that
 * say so; an unpublished article, an empty help center, a team that is away
 * and a plan without any of it leave no dead end.
 *
 * SHOTS_DIR=<folder> also writes a picture of each case there.
 */
import { test, expect, type Page, type Request, type Route } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { transformWidgetAsset } from '../scripts/build/widgetBrand.mjs';
import { DEMO_DIR, fillDemos, parseArticle, plansOf } from '../scripts/widget-demo-content.mjs';
import { visitorTopics, type ChatTemplateTopic } from '../shared/chatTemplateCatalog';
import { publicHomeCards, readHomeCards } from '../shared/widgetHomeCards';
import { widgetStarterPreset } from '../shared/widgetStarterPresets';
import { chatWidgetTemplate, resolveChatWidgetTemplate } from '../shared/widgetTemplates';
import { buildWidgetEmbedSnippet, resolveWidgetUrls } from '../src/lib/widgetEmbed';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() }, viewport: { width: 420, height: 800 } });

const ROOT = process.cwd();
const FILES = 'https://app.widget.test';
const API = 'https://api.widget.test';
const SITE = 'https://demo-site.test';
const BOOKING = 'https://booking.test/demo';
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true', 'access-control-allow-headers': 'authorization, content-type, x-widget-token', 'access-control-allow-methods': 'GET, POST, PATCH, DELETE' };
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const configs = JSON.parse(readFileSync(path.join(DEMO_DIR, 'config.json'), 'utf8'));
const filled = fillDemos(plansOf(JSON.parse(readFileSync(path.join(ROOT, 'src/test/widget/fixtures/demoPlans.json'), 'utf8'))));

interface Brand { demo: string; build: 'iran' | 'respok'; name: string; variant: 'window' | 'script' }
const BRANDS: Brand[] = [
  { demo: 'webyar-fa', build: 'iran', name: 'فروشگاه نمونه', variant: 'window' },
  { demo: 'respok-en', build: 'respok', name: 'Sample store', variant: 'script' },
];

interface Visit {
  /** Slugs a visitor may read (default: all four). */
  published?: string[];
  aiAnswers?: boolean;
  booking?: boolean;
  away?: boolean;
  /** A plan without the Appearance editor: the edition's default template, nothing of the workspace's. */
  downgraded?: boolean;
  /** Put over what /config says. */
  config?: Record<string, unknown>;
}

/** The page of a site with the snippet, opened by someone who was never there. */
async function visit(page: Page, brand: Brand, v: Visit = {}) {
  const { edition, locale, settings } = configs[brand.demo];
  const t = (v.downgraded ? chatWidgetTemplate(resolveChatWidgetTemplate(edition)) : chatWidgetTemplate(settings.widget_template_id))!;
  const preset = widgetStarterPreset(edition, locale);
  const topics: ChatTemplateTopic[] = preset.topics.map((topic) => (topic.kind === 'link' && v.booking ? { ...topic, url: BOOKING } : topic));
  const homeCards = v.downgraded ? [] : publicHomeCards({ cards: readHomeCards(settings.home_cards, WS), locales: [locale], imageUrl: () => null, chatEnabled: true, kbEnabled: true });
  const w = (f: string | null | undefined) => (f ? `${FILES}/widget/${f}` : null);
  const articles = filled.filter(([name]) => name.startsWith(`${brand.demo}/`)).map(([name, text]) => {
    const { meta, body } = parseArticle(text, name);
    return { slug: path.basename(name, '.md'), title: meta.title, excerpt: '', category: meta.category, body };
  }).filter((a) => !v.published || v.published.includes(a.slug));
  const availability = v.away
    ? { state: 'offline', offline_mode: settings.offline_mode, liveChatEnabled: true, next_open_at: null }
    : { state: 'online', liveChatEnabled: true, next_open_at: null };
  const config = {
    enabled: true, workspaceId: WS, edition, templateId: t.id, locale,
    templateOptions: v.downgraded ? {} : { topics: visitorTopics(topics, { aiAnswers: v.aiAnswers === true, locale }), askExamples: preset.askExamples },
    primaryColor: '#3B82F6', workspaceName: brand.name, brandName: brand.name, welcomeMessage: locale === 'fa' ? 'سلام! چطور کمکتان کنیم؟' : 'Hi! How can we help?',
    teamMembers: [], availability, features: { chat: true, knowledgeBase: true }, attachments: { enabled: false }, composer: { emojiEnabled: false },
    aiAgent: { visitorFacing: v.aiAnswers === true, providerReady: v.aiAnswers === true, introCapable: false }, prechatEnabled: false, position: 'bottom-right',
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w(t.script), presentationStyleUrl: w(t.style),
    presentationSkinUrl: w(t.skin), presentationFontsUrl: w(t.fonts),
    ...(homeCards.length ? { homeCards, homeStyleUrl: w('runtime-home.css') } : {}),
    modules: {
      chat: w('runtime-chat.js'), kb: w('runtime-kb.js'), late: w('runtime-late.js'), extras: w(t.extras),
      ...(t.coreFeatures ? { ext: w('runtime-ext.js') } : {}), ...(homeCards.length ? { home: w('runtime-home.js') } : {}),
    },
    ...v.config,
  };
  const urls = resolveWidgetUrls({ widget_loader_base_url: FILES, widget_asset_base_url: FILES, widget_public_base_url: FILES, widget_api_base_url: API });
  const snippet = buildWidgetEmbedSnippet(urls, { variant: brand.variant, workspaceId: WS });

  const requests: Request[] = [];
  page.on('request', (r) => { if (r.url().startsWith(API)) requests.push(r); });
  await page.context().route('**/*', (r: Route) => {
    const url = new URL(r.request().url());
    const p = url.pathname;
    const json = (body: unknown, status = 200) => r.fulfill({ status, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
    if (url.origin === FILES) {
      const file = path.join(ROOT, 'public', p);
      if (!p.startsWith('/widget/') || !existsSync(file)) return r.fulfill({ status: 404, body: '' });
      const ext = path.extname(p);
      const bytes = readFileSync(file);
      // The bytes this brand's build ships.
      const body = (ext === '.js' || ext === '.css') && !p.includes('/vendor/') ? transformWidgetAsset(path.basename(p), bytes, brand.build) : bytes;
      return r.fulfill({ status: 200, contentType: TYPES[ext] || 'application/octet-stream', headers: CORS, body });
    }
    if (url.origin === API) {
      if (r.request().method() === 'OPTIONS') return r.fulfill({ status: 204, headers: CORS });
      if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') return json({ session_token: 't', workspace_id: WS, protocol: 3, availability, config });
      if (p === '/api/widget/kb/categories') {
        const brief = ({ slug, title, excerpt }: (typeof articles)[number]) => ({ slug, title, excerpt });
        const wanted = url.searchParams.get('featured');
        return json({
          locale, categories: [], articles: articles.map(brief), article_total: articles.length,
          ...(wanted === null ? {} : { featured: wanted.split(',').flatMap((slug) => articles.filter((a) => a.slug === slug).map(brief)) }),
        });
      }
      if (p === '/api/widget/kb/article') {
        const a = articles.find((x) => x.slug === url.searchParams.get('slug'));
        return a ? json({ article: { slug: a.slug, title: a.title, excerpt: '', content: a.body.split(/\n\n+/).map((x) => `<p>${x}</p>`).join('') } }) : json({ error: 'not_found' }, 404);
      }
      if (p.includes('/api/widget/conversations')) return json({ conversations: [] });
      if (p.includes('/api/widget/history')) return json({ messages: [] });
      if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
      return json({});
    }
    if (url.origin === new URL(BOOKING).origin) return r.fulfill({ status: 200, contentType: 'text/html', body: '<title>Booking</title>' });
    if (url.origin !== SITE) return r.fulfill({ status: 404, body: '' });
    return r.fulfill({
      status: 200, contentType: 'text/html',
      body: `<!doctype html><html lang="${locale}" dir="${locale === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Demo</title>
${snippet}
</head><body><main><h1>Demo</h1></main></body></html>`,
    });
  });
  await page.goto(`${SITE}/`);
  await page.locator('gs-widget .launcher').click();
  await page.locator('gs-widget .home-root').waitFor();
  return { preset, articles, requests, homeCards };
}

const card = (page: Page) => page.locator('gs-widget [data-home-cards] .wy-hc');
const topic = (page: Page, label: string) => page.locator(`gs-widget [data-topic="${label}"]`);
/** What starts or adds to a conversation. */
const sent = (requests: Request[]) => requests.filter((r) => r.method() === 'POST' && /\/api\/widget\/(message|offline-messages|conversations|identity|ai-agent)\b/.test(new URL(r.url()).pathname)).map((r) => r.url());

async function shot(page: Page, name: string) {
  if (!process.env.SHOTS_DIR) return;
  await page.waitForTimeout(600);
  await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `demo-${name}.png`) });
}

for (const brand of BRANDS) {
  test.describe(brand.demo, () => {
    test('a first visit: topics that lead somewhere, the cards last, an article to read, and nothing sent for looking', async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      const v = await visit(page, brand);
      await expect(card(page)).toHaveCount(3);
      const [plans, ai, guide, demo] = v.preset.topics;
      for (const label of [plans.label, ai.fallback!, guide.label, demo.fallback!]) await expect(topic(page, label)).toHaveCount(1);
      for (const label of [ai.label, demo.label]) await expect(topic(page, label)).toHaveCount(0);
      // Every card comes into view: nobody wrote anything, so nothing is sent.
      await card(page).last().scrollIntoViewIfNeeded();
      await shot(page, `${brand.demo}-home`);
      await page.waitForTimeout(800);
      expect(sent(v.requests)).toEqual([]);

      await card(page).first().click();
      const setup = v.articles.find((a) => a.slug === 'setup')!;
      await expect(page.locator('gs-widget [data-body]')).toContainText(setup.title);
      await expect(page.locator('gs-widget [data-body]')).toContainText(brand.demo === 'webyar-fa' ? 'رایگان' : 'unlimited');
      await shot(page, `${brand.demo}-article`);
      expect(sent(v.requests)).toEqual([]);
      expect(errors).toEqual([]);
    });

    test('the demo topic without a booking page starts a conversation with the team', async ({ page }) => {
      const v = await visit(page, brand);
      await topic(page, v.preset.topics[3].fallback!).click();
      await expect(page.locator('gs-widget [data-msg-input]')).toBeVisible();
      await expect(page.locator('gs-widget [data-body]')).toContainText(v.preset.topics[3].fallback!);
      // The topic is their first message, once.
      await expect.poll(() => sent(v.requests).filter((u) => u.includes('/api/widget/message')).length).toBe(1);
    });

    test('with the AI answering and a booking page: their own labels, and the page opens in a new tab', async ({ page }) => {
      const v = await visit(page, brand, { aiAnswers: true, booking: true });
      await expect(topic(page, v.preset.topics[1].label)).toHaveCount(1);
      const chip = topic(page, v.preset.topics[3].label);
      await expect(chip).toHaveCount(1);
      const [popup] = await Promise.all([page.context().waitForEvent('page'), chip.click()]);
      expect(popup.url()).toBe(BOOKING);
      expect(sent(v.requests)).toEqual([]);
      await expect(page.locator('gs-widget .home-root')).toBeVisible();
    });

    test('an article taken back leaves the home screen; the others stay', async ({ page }) => {
      const v = await visit(page, brand, { published: ['ai-usage', 'support'] });
      await expect(card(page)).toHaveCount(2);
      await expect(card(page).first()).toContainText(v.articles.find((a) => a.slug === 'ai-usage')!.title);
    });

    test('an empty help center is not offered, and the contact card is still there', async ({ page }) => {
      await visit(page, brand, { published: [] });
      await expect(card(page)).toHaveCount(1);
      await expect(page.locator('gs-widget [data-home-action="help"]')).toHaveCount(0);
      await card(page).click();
      await expect(page.locator('gs-widget [data-msg-input]')).toBeVisible();
    });

    test('while the team is away the contact card takes a message', async ({ page }) => {
      await visit(page, brand, { away: true });
      await card(page).last().click();
      await expect(page.locator('gs-widget [data-msg-input], gs-widget [data-fb-submit]').first()).toBeVisible();
      await shot(page, `${brand.demo}-away`);
    });

    test('a plan that lost it all: the default template, no cards, no topics, a conversation as ever', async ({ page }) => {
      const v = await visit(page, brand, { downgraded: true });
      await expect(page.locator('gs-widget [data-home-cards], gs-widget [data-topic]')).toHaveCount(0);
      expect(v.homeCards).toEqual([]);
      await page.locator('gs-widget [data-home-action="chat"]').first().click();
      await expect(page.locator('gs-widget [data-msg-input]')).toBeVisible();
    });
  });
}

test('a video\'s cover from another site is asked for only near the screen, and never with the page\'s address; the video only once pressed', async ({ page }) => {
  const THIRD = 'https://third.test';
  const asked: { url: string; referer: string | undefined }[] = [];
  page.on('request', (r) => { if (r.url().startsWith(THIRD)) asked.push({ url: r.url(), referer: r.headers().referer }); });
  // (The video's own answer never comes: only its being asked for matters.)
  await page.route(`${THIRD}/*.mp4`, () => {});
  const above = Array.from({ length: 150 }, (_, i) => ({ id: `c${i}`, type: 'contact', title: `Ask ${i}` }));
  await visit(page, BRANDS[1], { config: {
    homeCards: [...above, { id: 'v', type: 'video', kind: 'file', src: `${THIRD}/tour.mp4`, title: 'Tour', poster: `${THIRD}/cover.jpg` }],
    homeStyleUrl: `${FILES}/widget/runtime-home.css`,
  } });
  await expect(card(page)).toHaveCount(151);
  await page.waitForTimeout(800);
  expect(asked).toEqual([]);
  await card(page).last().scrollIntoViewIfNeeded();
  await expect.poll(() => asked.map((a) => a.url)).toEqual([`${THIRD}/cover.jpg`]);
  expect(asked[0].referer).toBeUndefined();
  const cover = page.locator('gs-widget [data-home-play]');
  await expect(page.locator('gs-widget [data-home-cards] video')).toBeHidden();
  await cover.click();
  await expect(cover).toHaveCount(0);
  await expect(page.locator('gs-widget [data-home-cards] video')).toBeVisible();
  await expect.poll(() => asked.some((a) => a.url === `${THIRD}/tour.mp4`)).toBe(true);
});

test('home\'s header in the default template: as it always was, and with a measured reply time two lines at most, clear of the close button', async ({ page }) => {
  const LONG = 'Our support team answers from Saturday to Wednesday, between nine in the morning and five in the afternoon, and by e-mail at any other time.';
  const box = () => page.locator('gs-widget .wy-head-home').evaluate((head) => {
    const sub = head.querySelector<HTMLElement>('.wy-head-sub')!;
    return {
      end: getComputedStyle(head).paddingInlineEnd,
      lines: Math.round(sub.getBoundingClientRect().height / parseFloat(getComputedStyle(sub).lineHeight)),
      wrap: getComputedStyle(sub).whiteSpace,
    };
  });
  await visit(page, BRANDS[1], { downgraded: true, config: { replyTimeText: LONG } });
  await expect.poll(box).toEqual({ end: '20px', lines: 1, wrap: 'nowrap' });
  await page.context().unrouteAll();
  await visit(page, BRANDS[1], { downgraded: true, config: { replyEstimate: { minutes: 30 } } });
  await expect(page.locator('gs-widget .wy-head-home')).toContainText('Usually replies in about 30 minutes');
  await expect.poll(async () => (await box()).end).toBe('60px');
  await page.waitForTimeout(800);
  await page.locator('gs-widget .wy-head-home .wy-head-sub').evaluate((el, text) => { el.textContent = text; }, LONG);
  expect((await box()).lines).toBe(2);
});

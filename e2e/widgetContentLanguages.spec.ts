/**
 * The workspace's own texts in the visitor's language (docs/visitor-widget/
 * P2D.md), in a real browser with the files each brand's build ships, in all
 * six templates. The server's own functions lay the published translations over
 * the originals (server/services/widget/contentTexts.ts); the rest of the API
 * is answered in memory. The way there, from the panel to PostgreSQL, is
 * contentTranslationFullStack.spec.ts.
 *
 *   · a German visitor reads the German of every text that has one, the
 *     original of one that has none, and never a mix within one text;
 *   · a topic pressed in German is sent in German;
 *   · a switch in the page takes all of it along, the article that was left
 *     open and the smart message too, and back;
 *   · nothing of the widget's own is cut off by it at 320, 390 and 1440 px.
 *
 * SHOTS_DIR=<folder> keeps the pictures.
 */
import { test, expect, type Browser } from '@playwright/test';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { labelItemId, sourceHash } from '../server/services/contentTranslation/hash';
import { contentTextsOf, NO_CONTENT_TEXTS } from '../server/services/contentTranslation/resolve';
import { contentCardWords, contentSmartRules, contentTemplateOptions } from '../server/services/widget/contentTexts';
import type { PublicSmartRule } from '../server/services/widget/smartEngagement';
import { publicHomeCards, type HomeCard } from '../shared/widgetHomeCards';
import { API, buildWidgets, cutWords, LanguageSite, SITE, type LanguageBuild } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const TEXTS = ['welcome', 'reply', 'write', 'launcher', 'order', 'returns', 'question', 'card', 'line', 'smart', 'sales', 'support', 'title', 'summary', 'body', 'category'] as const;
type Text = (typeof TEXTS)[number];
type Words = Record<Text, string>;

const BRANDS = [
  {
    build: 'iran', main: 'fa', templates: ['default', 't1', 't2'], offered: ['fa', 'en', 'de'],
    own: {
      welcome: 'به فروشگاه نیلوفر خوش آمدید', reply: 'شنبه تا چهارشنبه جواب می‌دهیم', write: 'پرسشتان را بنویسید', launcher: 'از نیلوفر بپرسید',
      order: 'سفارشم کجاست', returns: 'پس فرستادن کالا', question: 'ارسال چقدر طول می‌کشد؟', card: 'با تیم ما حرف بزنید', line: 'دربارهٔ اندازه و رنگ کمک می‌کنیم',
      smart: 'برای انتخاب کمک می‌خواهید؟', sales: 'فروش', support: 'پشتیبانی', title: 'روش ارسال ما', summary: 'هزینه و زمان ارسال', body: 'ارسال دو روز طول می‌کشد.', category: 'سفارش و ارسال',
    } as Words,
  },
  {
    build: 'respok', main: 'en', templates: ['intl', 't1-intl', 't2-intl'], offered: ['en', 'tr', 'de'],
    own: {
      welcome: 'Welcome to the Nilufar store', reply: 'We answer Monday to Friday', write: 'Write your question', launcher: 'Ask Nilufar',
      order: 'Where is my order', returns: 'Send an item back', question: 'How long is delivery?', card: 'Talk to our team', line: 'We help with sizes and colours',
      smart: 'Need help choosing?', sales: 'Sales', support: 'Support', title: 'How we ship', summary: 'Costs and times', body: 'Delivery takes two days.', category: 'Orders and delivery',
    } as Words,
  },
] as const;
type Brand = (typeof BRANDS)[number];

/** What the workspace published in German: everything but the topic `returns`, which reads as the original. */
const GERMAN: Omit<Words, 'returns'> = {
  welcome: 'Willkommen im Nilufar-Geschäft', reply: 'Wir antworten Montag bis Freitag', write: 'Schreiben Sie Ihre Frage', launcher: 'Fragen Sie uns',
  order: 'Wo ist meine Sendung', question: 'Wie lange dauert die Lieferung?', card: 'Sprechen Sie mit unserem Team', line: 'Wir helfen bei Größen und Farben',
  smart: 'Brauchen Sie Hilfe bei der Auswahl?', sales: 'Verkauf', support: 'Kundendienst', title: 'So versenden wir', summary: 'Kosten und Zeiten', body: 'Die Lieferung dauert zwei Tage.', category: 'Bestellung und Lieferung',
};
const CORS = { 'access-control-allow-origin': SITE, 'access-control-allow-credentials': 'true' };
const RULE = '5f1c1a52-7d58-4c0e-9a35-0d5b1a6b2c20';

/** A site of the brand's workspace; its answers are in the language asked for, as far as one was published. */
class WorkspaceSite extends LanguageSite {
  constructor(page: ConstructorParameters<typeof LanguageSite>[0], build: LanguageBuild, readonly brand: Brand, template: string, spoken: string) {
    super(page, build, { template, offered: [...brand.offered], spoken });
  }

  textsIn(language: string) {
    const { own } = this.brand;
    if (language !== 'de') return NO_CONTENT_TEXTS;
    const row = (kind: string, item_id: string, field: string, text: Exclude<Text, 'returns'>) =>
      ({ kind, item_id, field, published_text: GERMAN[text], published_source_hash: sourceHash(own[text]) });
    return contentTextsOf('de', [
      row('widget_text', '', 'welcome', 'welcome'), row('widget_text', '', 'reply_time', 'reply'), row('widget_text', '', 'placeholder', 'write'), row('widget_text', '', 'launcher_label', 'launcher'),
      row('topic', labelItemId(own.order), 'label', 'order'), row('ask_example', labelItemId(own.question), 'text', 'question'),
      row('home_card', 'team', 'title', 'card'), row('home_card', 'team', 'text', 'line'), row('smart_rule', RULE, 'body', 'smart'),
      row('department', 'd1', 'name', 'sales'), row('department', 'd2', 'name', 'support'),
      row('kb_article', 'a1', 'title', 'title'), row('kb_article', 'a1', 'excerpt', 'summary'), row('kb_article', 'a1', 'content', 'body'), row('kb_category', 'k1', 'name', 'category'),
    ]);
  }

  override config(pick?: unknown): Record<string, unknown> {
    const { main, own } = this.brand;
    const body = super.config(pick);
    const language = String(body.locale);
    const texts = this.textsIn(language);
    const said = (field: string, text: string) => texts.text('widget_text', '', field, text);
    const cards = [{ id: 'team', type: 'contact', title: { [main]: own.card }, text: { [main]: own.line } }, { id: 'ship', type: 'article', slug: 'ship' }] as HomeCard[];
    const rule = {
      id: RULE, name: 'Help', status: 'active', priority: 100, schema_version: 1, version: 1,
      trigger_config: { type: 'page_load' }, audience_config: { match: 'all', conditions: [], groups: [] },
      content_config: { default_locale: main, locales: { [main]: { title: '', body: own.smart, cta_label: '' } } },
      presentation_config: { mode: 'launcher_nudge', action: 'open_chat', dismissible: true }, schedule_config: { weekdays: [] },
      frequency_config: { mode: 'always' }, behavior_config: { offline_mode: 'show', mobile_enabled: true },
    } as unknown as PublicSmartRule;
    return {
      ...body,
      welcomeMessage: said('welcome', own.welcome), replyTimeText: said('reply_time', own.reply), placeholderText: said('placeholder', own.write),
      fab: { icon: 'chat', label: said('launcher_label', own.launcher) },
      templateOptions: contentTemplateOptions(texts, {
        topics: [{ label: own.order, icon: 'truck' }, { label: own.returns, icon: 'box' }], askExamples: [own.question], homeTopics: true,
      }),
      homeCards: publicHomeCards({ cards, locales: [language, main], imageUrl: () => null, chatEnabled: true, kbEnabled: true, words: contentCardWords(texts, language) }),
      smart: { enabled: true, engineUrl: this.url('smart-engine.js'), rules: contentSmartRules(texts, [rule], language) },
      modules: { ...(body.modules as object), home: this.url('runtime-home.js'), 'part-home': this.url('runtime-part-home.js') }, homeStyleUrl: this.url('runtime-home.css'),
    };
  }

  /** The departments and the help center, by the request's own `locale`. */
  async answer(): Promise<void> {
    const { own } = this.brand;
    await this.page.context().route(new RegExp(`^${API}/api/widget/(departments/visible|kb/)`), (r) => {
      const url = new URL(r.request().url());
      this.requests.push(url.href);
      const texts = this.textsIn(url.searchParams.get('locale') ?? '');
      const capabilities = { chat: true, audio: false, video: false };
      const article = { id: 'a1', slug: 'ship', category_id: 'k1', title: texts.text('kb_article', 'a1', 'title', own.title), excerpt: texts.text('kb_article', 'a1', 'excerpt', own.summary) };
      const body = url.pathname.endsWith('/visible') ? {
        mode: 'multi', default_department_id: null,
        visible_departments: [{ id: 'd1', name: own.sales }, { id: 'd2', name: own.support }].map((d) => ({ ...d, name: texts.text('department', d.id, 'name', d.name), capabilities, online: true })),
      } : url.pathname.endsWith('/article') ? { article: { ...article, content: `<p>${texts.text('kb_article', 'a1', 'content', own.body)}</p>` } }
        : { categories: [{ id: 'k1', name: texts.text('kb_category', 'k1', 'name', own.category), slug: 'orders', icon: 'box', sort_order: 1, article_count: 1 }], articles: [article], article_total: 1, featured: [article] };
      return r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
    });
  }
}

const builds = new Map<string, LanguageBuild>();
test.beforeAll(() => { for (const { build } of BRANDS) builds.set(build, buildWidgets(build)); });
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

async function visit(browser: Browser, brand: Brand, template: string, spoken: string): Promise<WorkspaceSite> {
  const context = await browser.newContext({ viewport: { width: 390, height: 720 }, reducedMotion: 'reduce' });
  const s = new WorkspaceSite(await context.newPage(), builds.get(brand.build)!, brand, template, spoken);
  await s.route(context);
  await s.answer();
  await s.startAt(null);
  await s.visit();
  return s;
}

for (const brand of BRANDS) {
  for (const template of brand.templates) {
    test(`${template}: the workspace's texts in the visitor's language, there and back`, async ({ browser }) => {
      test.setTimeout(90_000);
      const { own, main } = brand;
      const s = await visit(browser, brand, template, 'de');
      const { page } = s;
      const panel = page.locator('gs-widget .panel');
      const home = page.locator('gs-widget .home-root:not(.wy-skeleton)');
      const field = page.locator('gs-widget [data-msg-input]');
      const chip = (label: string) => page.locator(`gs-widget [data-topic="${label}"]`);
      /** The panel, whole: what is said, and what a screen reader or a field says. */
      const all = () => panel.evaluate((el) => el.outerHTML);
      const others = async (language: 'de' | 'main') => {
        const html = await all();
        return TEXTS.filter((t): t is Exclude<Text, 'returns'> => t !== 'returns').map((t) => (language === 'de' ? own[t] : GERMAN[t])).filter((text) => html.includes(`>${text}`) || html.includes(`"${text}`));
      };
      const look = async (name: string) => {
        for (const width of [320, 1440, 390]) {
          await page.setViewportSize({ width, height: width > 640 ? 900 : 720 });
          await expect.poll(() => page.locator('gs-widget .shell.gs-mobile-open').count()).toBe(width > 640 ? 0 : 1);
          await page.waitForTimeout(250);
          expect(await cutWords(page, `${name} at ${width} px`)).toEqual([]);
          if (process.env.SHOTS_DIR) {
            mkdirSync(process.env.SHOTS_DIR, { recursive: true });
            await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `widget-${template}-${name}-${width}.png`) });
          }
        }
      };

      // Before the widget is opened: the smart message and the launcher's label.
      await expect(page.locator('gs-widget .smart-nudge')).toContainText(GERMAN.smart);
      await expect(page.locator('gs-widget .smart-nudge')).not.toContainText(own.smart);
      expect(await page.evaluate(() => document.querySelector('gs-widget')!.shadowRoot!.innerHTML)).toContain(GERMAN.launcher);

      await s.open();
      await expect(home).toContainText(GERMAN.card);
      await expect(home).toContainText(GERMAN.line);
      await expect(home).toContainText(GERMAN.title);
      await expect(home).toContainText(GERMAN.reply);
      // (The original where nothing is published, beside the German.)
      if (template.startsWith('t')) {
        await expect(chip(GERMAN.order)).toBeVisible();
        await expect(chip(own.returns)).toBeVisible();
      }
      expect(await others('de')).toEqual([]);
      await look('home-de');

      // The article, left open.
      await home.locator('[data-home-article="ship"]').last().click();
      await expect(panel).toContainText(GERMAN.body);
      await expect(panel).toContainText(GERMAN.title);
      expect(await others('de')).toEqual([]);
      await s.inst("i.setTab('home')");

      // The workspace's own language: every text as it was written.
      await page.locator('gs-widget .gs-lang-btn').click();
      await page.locator(`gs-widget .gs-lang-list [data-lang="${main}"]`).click();
      await expect(panel).toHaveAttribute('lang', main);
      await expect(home).toContainText(own.card);
      await expect(home).toContainText(own.title);
      await expect(home).toContainText(own.reply);
      expect(await others('main')).toEqual([]);
      await look(`home-${main}`);
      await s.inst("i.setTab('help')");
      await expect(panel).toContainText(own.body);
      await expect(panel).not.toContainText(GERMAN.body);
      await s.inst("i.setTab('home')");

      // And German again; then one press of a topic, in German.
      await page.locator('gs-widget .gs-lang-btn').click();
      await page.locator('gs-widget .gs-lang-list [data-lang="de"]').click();
      await expect(home).toContainText(GERMAN.card);
      await s.inst("i.setTab('chat')");
      await expect(panel).toContainText(GERMAN.sales);
      await expect(panel).toContainText(GERMAN.support);
      expect(await others('de')).toEqual([]);
      await panel.locator('.dept-option').filter({ hasText: GERMAN.sales }).click();
      await expect(field).toBeVisible();
      await expect(field).toHaveAttribute('placeholder', new RegExp(GERMAN.write));
      await look('chat-de');
      if (await chip(GERMAN.order).count()) await chip(GERMAN.order).first().click();
      else { await field.fill(GERMAN.order); await field.press('Enter'); }
      await expect.poll(() => s.messages.length).toBe(1);
      expect(s.messages[0]).toMatchObject({ message: GERMAN.order, department_id: 'd1' });
      expect(await others('de')).toEqual([]);

      expect(s.errors).toEqual([]);
      expect(s.foreign).toEqual([]);
      await page.context().unrouteAll({ behavior: 'ignoreErrors' });
      await page.context().close();
    });
  }
}

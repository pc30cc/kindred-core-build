// @vitest-environment node
/**
 * The draft help articles of the new widget features (docs/visitor-widget/
 * help/): one per plan switch in each brand's language, drafts only, and every
 * name in bold is what the panel calls it in that language, so an article does
 * not send anybody to a button that is no longer there.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { capabilityGroupLabel, capabilityLabel } from '@/lib/capability-i18n';
import { parseArticle } from '../../../scripts/widget-demo-content.mjs';
import { CAPABILITY_REGISTRY } from '../../../server/services/billing/capabilityRegistry';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';
import { AI_NAMES } from './demoShops';

const ROOT = resolve(__dirname, '../../..');
const HELP = join(ROOT, 'docs/visitor-widget/help');
const read = (path: string) => readFileSync(join(ROOT, path), 'utf8');

/** The table of the README: file, slug, and the plan switch the article is about. */
const TABLE = [...readFileSync(join(HELP, 'README.md'), 'utf8').matchAll(/^\| `([\w-]+\.md)` \| `([\w-]+)` \| (?:`(\w+)`)?/gm)]
  .slice(0, VISITOR_WIDGET_PLAN_KEYS.length + 2)
  .map(([, file, slug, key]) => ({ file, slug, key }));

const BRANDS = [
  {
    brand: 'webyar', other: /respok/i, locale: 'fa', messages: fa, quoted: /مقاله «([^»]+)»/g,
    sections: ['کجاست', 'مرحله به مرحله', 'بازدیدکننده چه می‌بیند', 'محدودیت‌ها', 'پرسش‌های رایج'],
  },
  {
    brand: 'respok', other: /webyar|وب‌یار/i, locale: 'en', messages: en, quoted: /See “([^”]+)”/g,
    sections: ['Where it is', 'Step by step', 'What visitors see', 'Limits', 'Common questions'],
  },
] as const;

/** The screens the articles are about, by the names of their texts: a name found anywhere else would prove nothing. */
const SCREENS = [
  'nav', 'billing', 'widgetPage', 'widgetCatalog', 'homeCards', 'replyEstimate', 'widgetForms', 'widgetFlows', 'widgetShop',
  'widgetTickets', 'chatControls', 'widgetCalls',
  'visitorLanguages', 'contentTranslation', 'messageTranslation', 'aiAgent', 'plugins',
] as const;

/** A text of the screen without its figures ("Plans ({{count}})") and with plain apostrophes. */
const plain = (text: string) => text.replace(/[’‘]/g, "'").replace(/\s*\(?\{\{\w+\}\}\)?/g, '').trim();

function leaves(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(plain(value));
  else if (value && typeof value === 'object') for (const inner of Object.values(value)) leaves(inner, out);
  return out;
}

describe.each(BRANDS)('the help articles of $brand', ({ brand, other, locale, messages, quoted, sections }) => {
  const articles = readdirSync(join(HELP, brand)).sort().map((file) => ({ file, ...parseArticle(readFileSync(join(HELP, brand, file), 'utf8'), file) }));
  const of = (file: string) => articles.find((a) => a.file === file)!;
  const topics = TABLE.filter((row) => row.key);
  const features = messages.billing.plans.feat as Record<string, string>;

  it('are the README\'s: one per plan switch, an index, and one for the Super Admin', () => {
    expect(topics.map((row) => row.key).sort()).toEqual([...VISITOR_WIDGET_PLAN_KEYS].sort());
    expect(articles.map((a) => a.file)).toEqual(TABLE.map((row) => row.file).sort());
    for (const { file, slug } of TABLE) expect(of(file).meta.slug, file).toBe(slug);
    for (const { file, key } of topics) expect(of(file).body, `${file} names the plan's feature`).toContain(`**${features[key]}**`);
    const admin = of('super-admin-plan-switches.md').body;
    for (const key of VISITOR_WIDGET_PLAN_KEYS) expect(admin, key).toContain(`- **${capabilityLabel(key, locale)}**`);
  });

  it('are drafts the Knowledge Base takes as they are, all of one shape', () => {
    for (const { file, meta, body } of articles) {
      expect(meta.locale, file).toBe(locale);
      expect(meta.title.length, `${file}: title`).toBeGreaterThanOrEqual(25);
      expect(meta.title.length, `${file}: title`).toBeLessThanOrEqual(60);
      expect(meta.excerpt.length, `${file}: excerpt`).toBeGreaterThanOrEqual(80);
      expect(meta.excerpt.length, `${file}: excerpt`).toBeLessThanOrEqual(160);
      expect(meta.slug).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      // The editor has no tables, pictures or raw HTML.
      expect(body, file).not.toMatch(/^\||!\[|<\w/m);
    }
    for (const { file } of topics) {
      const headings = [...of(file).body.matchAll(/^## (.+)$/gm)].map((m) => m[1]);
      expect(headings.filter((h) => (sections as readonly string[]).includes(h)), file).toEqual(sections);
    }
  });

  it('call everything on the screen by its name there', () => {
    const texts = (screens: ReadonlyArray<keyof typeof messages>) => screens.flatMap((screen) => leaves(messages[screen]));
    // Outside the panel: a setting both store plugins call the same (WooCommerce's English is its msgid).
    const woocommerce = read('plugins/webyar-woocommerce/languages/webyar-woocommerce-fa_IR.po');
    const opencart = Object.values(JSON.parse(read(`plugins/webyar-opencart/i18n/${locale}.json`)) as Record<string, string>);
    const common = [...texts(SCREENS), ...opencart.filter((text) => woocommerce.includes(`"${text}"`)).map(plain)];
    const more: Record<string, string[]> = {
      'visitor-languages.md': texts(['callCenter']),
      'calls-from-chat.md': texts(['callCenter']),
      'screen-sharing.md': texts(['callCenter', 'callShare']),
      // What the team does with it, in the Inbox.
      'tickets.md': texts(['inbox']),
      'end-chat.md': texts(['inbox']),
      'super-admin-plan-switches.md': [
        ...texts(['admin', 'callCenter']),
        ...CAPABILITY_REGISTRY.flatMap((c) => [capabilityLabel(c.key, locale, c.label), capabilityGroupLabel(c.group, locale)]).map(plain),
      ],
    };
    const unknown = articles.flatMap(({ file, body }) => {
      const names = new Set([...common, ...(more[file] ?? [])]);
      // A line that begins with a question in bold is one of the common questions.
      const text = body.replace(/^\*\*[^*]+[?؟]\*\* /gm, '');
      return [...text.matchAll(/\*\*([^*]+)\*\*/g)].flatMap((m) => m[1].split(/ [→←] /)).filter((name) => !names.has(plain(name))).map((name) => `${file}: ${name}`);
    });
    expect(unknown).toEqual([]);
  });

  it('send readers to articles that are there, by their titles', () => {
    const titles = new Map(articles.map((a) => [a.meta.title, a.file]));
    expect(titles.size).toBe(articles.length);
    const missing = articles.flatMap(({ file, body }) => [...body.matchAll(quoted)].map((m) => m[1]).filter((title) => !titles.has(title)).map((title) => `${file}: ${title}`));
    expect(missing).toEqual([]);
    const listed = [...of('index.md').body.matchAll(/^- \[(.+)\]\((.+)\)$/gm)].map(([, title, file]) => [title, file]);
    expect(listed.map(([, file]) => file).sort()).toEqual(topics.map((row) => row.file).sort());
    for (const [title, file] of listed) expect(titles.get(title), title).toBe(file);
  });

  it('name no price, model, address, number or person\'s brand but their own', () => {
    for (const { file, meta, body } of articles) {
      const text = `${meta.title}\n${meta.excerpt}\n${body}`;
      expect(text, file).not.toMatch(/[$€£₺]\s*\d|[\d۰-۹]\s*(?:هزار\s*)?(?:تومان|ریال|دلار)/u);
      expect(text, file).not.toMatch(AI_NAMES);
      expect(text, file).not.toMatch(/\S@\S+\.\w|[+\d۰-۹][\d۰-۹ -]{7,}[\d۰-۹]/u);
      expect(text, file).not.toMatch(other);
    }
  });
});

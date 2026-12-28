// @vitest-environment jsdom
/**
 * THE SET-UP GUIDES (src/features/plugins/guides): ten plugins in three
 * languages, written by hand and read word by word by someone who is stuck.
 *
 * What a reader cannot be asked to find is checked here: a list left empty, a
 * step without its form, a mark or a token that shows up raw, our name typed
 * where the edition fills it in, and a button quoted by a name it does not
 * carry on the screen, ours or the shop's.
 */
import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { GuideText } from '@/features/plugins/GuideText';
import { GUIDE_LOADERS } from '@/features/plugins/guides';
import { guideParamsOf } from '@/features/plugins/guides/params';
import { GUIDE_PLUGIN_IDS, type GuidePluginId, type GuideSlot, type PluginGuide } from '@/features/plugins/guides/types';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { CART_SINCE, hasCards, PRICE_SINCE } from '@/features/widgetShop/cartStores';
import { IRAN_BRAND_PATTERNS } from '../../../scripts/build/brandAudit.mjs';

const PANEL = { en, fa, tr } as const;
type Lang = keyof typeof PANEL;
const LANGS = Object.keys(PANEL) as Lang[];
const STORES = ['woocommerce', 'whmcs', 'opencart'] as const;

/** The live pieces each plugin's panel hands to its steps. */
const SLOTS: Record<GuidePluginId, GuideSlot[]> = {
  telegram: ['connect'],
  bale: ['connect'],
  whatsapp: ['connect', 'webhook'],
  instagram: ['connect', 'webhook'],
  x: ['address', 'connect'],
  gmail: ['connect'],
  yahoomail: ['connect'],
  woocommerce: ['download', 'address'],
  whmcs: ['download'],
  opencart: ['download'],
};

const guides = {} as Record<GuidePluginId, Record<Lang, PluginGuide>>;
for (const id of GUIDE_PLUGIN_IDS) {
  const [inEn, inFa, inTr] = await Promise.all(LANGS.map(async (lang) => (await GUIDE_LOADERS[lang][id]()).default));
  guides[id] = { en: inEn, fa: inFa, tr: inTr };
}

const EVERY = GUIDE_PLUGIN_IDS.flatMap((id) => LANGS.map((lang) => [id, lang] as const));

function texts(value: unknown, path = ''): Array<[string, string]> {
  if (typeof value === 'string') return [[path, value]];
  if (!value || typeof value !== 'object') return [];
  return Object.entries(value).flatMap(([key, item]) => (key === 'slot' ? [] : texts(item, path ? `${path}.${key}` : key)));
}
const wrong = (guide: PluginGuide, isWrong: (text: string) => boolean) =>
  texts(guide).filter(([, text]) => isWrong(text)).map(([path, text]) => `${path}: ${text}`);

const allText = (guide: PluginGuide) => texts(guide).map(([, text]) => text).join('\n');
const twice = (items: readonly string[]) => items.filter((item, index) => items.indexOf(item) !== index);

describe.each(EVERY)('%s in %s', (id, lang) => {
  const guide = guides[id][lang];

  it('fills every list', () => {
    const atLeast: Array<[keyof PluginGuide, number]> = [
      ['benefits', 3], ['requirements', 2], ['steps', 3], ['check', 2], ['limits', 3], ['privacy', 3], ['problems', 5], ['faq', 4],
    ];
    expect(atLeast.filter(([key, count]) => (guide[key]?.length ?? 0) < count)).toEqual([]);
    expect(guide.benefits.length).toBeLessThanOrEqual(4);
    // Also shown in the dialogs that ask before it happens.
    for (const points of [guide.turnOff, guide.remove]) {
      expect(points.length).toBeGreaterThanOrEqual(2);
      expect(points.length).toBeLessThanOrEqual(4);
    }
    const isStore = (STORES as readonly string[]).includes(id);
    for (const points of [guide.update, guide.hideChat]) expect(points?.length ?? 0)[isStore ? 'toBeGreaterThanOrEqual' : 'toBe'](isStore ? 2 : 0);
    // WHMCS sells services: no card, no cart.
    expect(guide.shopInChat?.length ?? 0).toBe(hasCards(id) ? 6 : 0);
    expect(guide.steps.filter((step) => !step.body?.length && !step.variants?.length)).toEqual([]);
    expect(wrong(guide, (text) => !text.trim() || text !== text.trim())).toEqual([]);
  });

  it('has each live piece in one step', () => {
    expect(guide.steps.flatMap((step) => step.slot ?? [])).toEqual(SLOTS[id]);
  });

  it('says nothing twice in one list (its items are React keys)', () => {
    const lists = [
      guide.requirements, guide.check, guide.turnOff, guide.remove, guide.update ?? [], guide.hideChat ?? [], guide.shopInChat ?? [], guide.limits, guide.privacy,
      ...[guide.benefits, guide.steps, guide.problems, guide.faq].map((notes) => notes.map((note) => note.title)),
      ...guide.steps.map((step) => step.body ?? []),
      ...guide.steps.map((step) => (step.variants ?? []).map((variant) => variant.label)),
      ...guide.steps.flatMap((step) => step.variants ?? []).map((variant) => variant.body),
    ];
    expect(lists.flatMap(twice)).toEqual([]);
  });

  it('shows no mark, token or tag as it is typed', () => {
    const tokens = new Set(['brand', 'brandLatin', 'brandPlugin', 'supportEmail', 'siteUrl', ...Object.keys(guideParamsOf(id, lang))]);
    const filled = (text: string) => text.replace(/\{\{(\w+)\}\}/g, (whole, name: string) => (tokens.has(name) ? 'Name' : whole));
    const seen = (text: string) =>
      renderToStaticMarkup(createElement(GuideText, { children: filled(text) })).replace(/<[^>]*>/g, '');
    expect(wrong(guide, (text) => /[*`{}[\]]|&lt;|&gt;|https?:\/\/\S*\)/.test(seen(text)))).toEqual([]);
  });

  it('leaves our name and addresses to the edition', () => {
    const ours = [...IRAN_BRAND_PATTERNS, /respok/i];
    expect(wrong(guide, (text) => ours.some((pattern: RegExp) => pattern.test(text)))).toEqual([]);
  });

  it('is in its own language', () => {
    if (lang === 'fa') {
      expect(wrong(guide, (text) => !/[\u0600-\u06ff]/.test(text) && !/^OpenCart [\d.]+$/.test(text))).toEqual([]);
    } else {
      // Bale's own buttons are Persian, and quoted as they are.
      expect(wrong(guide, (text) => /[\u0600-\u06ff]/.test(text.replace(/\*\*[^*]+\*\*|«[^»]+»/g, '')))).toEqual([]);
    }
  });
});

it.each(GUIDE_PLUGIN_IDS)('%s: the three languages say the same things', (id) => {
  const shape = (guide: PluginGuide) => ({
    ...Object.fromEntries(Object.entries(guide).map(([key, items]) => [key, (items as readonly unknown[]).length])),
    steps: guide.steps.map((step) => [step.slot, step.variants?.length ?? 0]),
    // What is typed, copied or opened is the same whatever the language.
    codes: [...new Set(allText(guide).match(/`[^`]+`|https:\/\/[^\s)`]+/g))].sort(),
  });
  expect(shape(guides[id].fa)).toEqual(shape(guides[id].en));
  expect(shape(guides[id].tr)).toEqual(shape(guides[id].en));
});

it.each(GUIDE_PLUGIN_IDS)('%s: Persian in our own words', (id) => {
  // A name on somebody's screen (in ** **) is quoted as it is written there.
  const prose = (text: string) => text.replace(/\*\*[^*]+\*\*/g, '');
  const unwanted = /ورک‌?\s?اسپیس|پلاگین|آپدیت|پیست|سوالات|هوش مصنوعی|ه‌ی(?![\u0600-\u06ff])|[يك]|(?<![\u0600-\u06ff\u200c])ن?می (?=[\u0600-\u06ff])/;
  expect(wrong(guides[id].fa, (text) => unwanted.test(prose(text)))).toEqual([]);
});

/** What a guide quotes from a screen, by its name there today. */
function quotes(id: GuidePluginId, lang: Lang, names: readonly string[]) {
  const text = allText(guides[id][lang]);
  expect(names.filter((name) => !text.includes(`**${name}**`))).toEqual([]);
}

describe.each(LANGS)('names on the screen, in %s', (lang) => {
  const { nav, plugins, commerceAuthorize } = PANEL[lang];
  /** A version as a text in this language writes it. */
  const written = (version: string) => (lang === 'fa' ? version.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]).replace(/\./g, '٫') : version);

  it.each(['gmail', 'yahoomail'] as const)('%s quotes the panel', (id) => {
    quotes(id, lang, [plugins.state.active, plugins.mailbox.reconnect, nav.emailInbox]);
    if (id === 'gmail') quotes(id, lang, [plugins.gmail.connect]);
    else quotes(id, lang, [plugins.state.attention]);
  });

  it.each(STORES)('%s quotes the panel', (id) => {
    quotes(id, lang, [plugins.stores.health.connected, plugins.state.locked, commerceAuthorize.approve]);
    if (id === 'woocommerce') quotes(id, lang, [plugins.stores.actions.sync]);
    else quotes(id, lang, [plugins.stores.actions.check]);
    if (id === 'whmcs') quotes(id, lang, [plugins.whmcs.permissions.catalog]);
    expect(allText(guides[id][lang]).toLocaleLowerCase(lang)).toContain(plugins.stores.health.offline.toLocaleLowerCase(lang));
    if (id === 'woocommerce') expect(allText(guides[id][lang])).toContain(plugins.stores.health.plugin_inactive);
  });

  it.each(['woocommerce', 'opencart'] as const)('%s leads to Widget → Shopping, and names the version that has the cart', (id) => {
    const says = guides[id][lang].shopInChat!.join('\n');
    expect(says).toContain(`**${nav.widget} ${lang === 'fa' ? '←' : '→'} ${PANEL[lang].widgetPage.tabs.shop}**`);
    expect(says).toContain(`**${plugins.stores.actions.check}**`);
    expect(says).toContain(written(CART_SINCE[id]));
  });

  it('woocommerce says which version of the plugin gives its cards a price; opencart’s have one with every version', () => {
    expect(guides.woocommerce[lang].shopInChat![0]).toContain(written(PRICE_SINCE));
    expect(guides.opencart[lang].shopInChat![0]).not.toMatch(/[\d۰-۹]/);
  });

  it('woocommerce quotes our WordPress plugin', () => {
    // It speaks Persian or English; its catalogue has each English text with the Persian one.
    const catalogue = readFileSync('plugins/webyar-woocommerce/languages/webyar-woocommerce-fa_IR.po', 'utf8');
    const said = (text: string) => {
      const translated = catalogue.split(`msgid "${text}"\nmsgstr "`)[1]?.split('"\n')[0];
      expect(translated, text).toBeTruthy();
      return (lang === 'fa' ? translated! : text).replace(/WebYar|وب‌یار/, '{{label}}');
    };
    quotes('woocommerce', lang, [
      'WebYar URL', 'Advanced settings', 'Connect to WebYar', 'Store connected', 'Show the chat widget in the store', 'Save', 'Disconnect',
      'Let visitors add products to their cart from the chat',
    ].map(said));
  });

  it('whmcs quotes our addon', () => {
    // Its page is Persian or English.
    const source = readFileSync(`plugins/webyar-whmcs/modules/addons/webyar/lang/${lang === 'fa' ? 'farsi' : 'english'}.php`, 'utf8');
    quotes('whmcs', lang, ['connect', 'status_connected', 'check_connection', 'disconnect', 'auto_widget', 'save', 'auto_update', 'update_status', 'revoke_grants'].map((key) => {
      const text = source.split(`$_ADDONLANG['${key}'] = '`)[1]?.split("';")[0];
      expect(text, key).toBeTruthy();
      return text!.replace(/Web Yar/, '{{addon}}').replace(/وب‌یار/, '{{label}}');
    }));
  });

  it('opencart quotes our module', () => {
    const module = JSON.parse(readFileSync(`plugins/webyar-opencart/i18n/${lang}.json`, 'utf8')) as Record<string, string>;
    quotes('opencart', lang, [
      'button_connect', 'button_back_to_module', 'label_widget', 'entry_auto_update', 'button_check_update', 'entry_status', 'button_reconnect', 'button_save', 'entry_cart',
    ].map((key) => module[key].replace('{brand}', '{{label}}').replace("'", '’')));
  });
});

it('loads a guide only with its plugin’s page', () => {
  const source = readFileSync('src/features/plugins/guides/index.ts', 'utf8');
  expect(source).not.toMatch(/^import .*'\.\/(en|fa|tr)\//m);
  for (const [id, lang] of EVERY) expect(source).toContain(`${id}: () => import('./${lang}/${id}')`);
});

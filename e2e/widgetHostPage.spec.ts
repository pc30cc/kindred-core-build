/**
 * The chat widget on a customer's own page, in a real browser with the REAL
 * loader.js, every request answered in memory. What the page and the widget
 * must not do to each other, and what a visitor can reach:
 *
 *   - the page's text keeps the site's own font when the chat opens, also
 *     when the site calls it IRANSans (the widget's faces are declared in
 *     the page's <head>, under names of the widget's own);
 *   - the page's <html> font size (62.5% in many themes) changes nothing in
 *     the panel;
 *   - a code block and a table wider than the panel can be scrolled to their
 *     end in a help article, in every template;
 *   - a step of a numbered list stacks its paragraphs and its own list, and
 *     a list goes on from the number the article gives it;
 *   - an e-mail or phone field lines up with the rest of its form, in either
 *     direction;
 *   - a browser that does not know `dvh` keeps the whole panel on a short
 *     window;
 *   - a pill launcher with the agent's face keeps its text while the team is
 *     away;
 *   - on a light brand colour, a Smart Engagement button reads, beside the
 *     launcher before the panel's files are there, and in the panel.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { CHAT_WIDGET_TEMPLATES, chatWidgetTemplate } from '../shared/widgetTemplates';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() }, contextOptions: { reducedMotion: 'reduce' } });

const root = process.cwd();
const ORIGIN = 'https://widget.test';
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const NOW = new Date().toISOString();

interface Site {
  template: string;
  locale?: string;
  accent?: string;
  /** The site's own CSS and content. */
  css?: string;
  body?: string;
  config?: Record<string, unknown>;
  article?: string;
  messages?: Array<Record<string, unknown>>;
  /** The form before a chat, as the server decides it. */
  prechat?: Record<string, unknown>;
  /** The widget's stylesheets as another browser reads them. */
  sheet?: (css: string) => string;
}

function config(o: Site) {
  const t = chatWidgetTemplate(o.template)! as unknown as Record<string, string | null | boolean>;
  const w = (f: unknown) => (f ? `${ORIGIN}/widget/${String(f)}` : null);
  const intl = o.template === 'intl' || o.template.endsWith('-intl');
  return {
    enabled: true, workspaceId: WS, edition: intl ? 'international' : 'iran', templateId: o.template, templateOptions: {},
    locale: o.locale || 'en', primaryColor: o.accent || '#8B5CF6', workspaceName: 'Test store', brandName: 'Test store', welcomeMessage: 'Hi!',
    teamMembers: [{ name: 'Sara', avatar: null, online: true }], availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    features: { chat: true, knowledgeBase: true }, attachments: { enabled: false }, composer: { emojiEnabled: true },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false }, prechatEnabled: false, position: 'bottom-right',
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w(t.script), presentationStyleUrl: w(t.style),
    presentationSkinUrl: w(t.skin), presentationFontsUrl: w(t.fonts),
    modules: {
      chat: w('runtime-chat.js'), kb: w('runtime-kb.js'),
      ...(t.coreFeatures ? { ext: w('runtime-ext.js'), emoji: w('runtime-emoji.js') } : {}),
      ...(t.coreFeatures && t.extras ? { late: w('runtime-late.js'), extras: w(t.extras) } : {}),
    },
    ...(o.config || {}),
  };
}

async function visit(page: Page, o: Site) {
  const article = { id: 'a1', slug: 'setup', title: 'Set it up', excerpt: 'x', category_id: 'c1', sort_order: 0, locale: o.locale || 'en' };
  const conversations = o.messages ? [{ id: 'c1', status: 'open', preview: 'ok', unreadCount: 0, updatedAt: NOW, lastMessageAt: NOW }] : [];
  const host = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>${o.css || ''}</style></head>`
    + `<body>${o.body ?? '<main style="height:1600px">Shop</main>'}`
    + `<script>window.__gs_id=${JSON.stringify(WS)};window.__gs_api_base=location.origin;window.__GS_WIDGET_TEST_HOOKS__=true;</script>`
    + '<script src="/widget/loader.js"></script></body></html>';
  await page.route('**/*', async (r: Route) => {
    const p = new URL(r.request().url()).pathname;
    const json = (body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p.startsWith('/widget/') || p.startsWith('/brand/')) {
      const file = path.join(root, 'public', p);
      if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
      const body = o.sheet && p.endsWith('.css') ? o.sheet(readFileSync(file, 'utf8')) : readFileSync(file);
      return r.fulfill({ status: 200, contentType: TYPES[path.extname(p)] || 'application/octet-stream', body });
    }
    if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
      return json({ session_token: 't', workspace_id: WS, protocol: 3, availability: { state: 'online' }, config: config(o) });
    }
    if (p.includes('/kb/categories')) {
      return json({ locale: o.locale || 'en', categories: [{ id: 'c1', name: 'Start', slug: 'start', description: '', icon: 'box', sort_order: 1 }], articles: [article] });
    }
    if (p.includes('/kb/article')) return json({ article: { ...article, content: o.article || '<p>x</p>', updated_at: NOW } });
    if (p.endsWith('/api/widget/conversations')) return json({ conversations });
    if (p.includes('/api/widget/history')) return json({ messages: o.messages || [], assigned_operator: null });
    if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
    if (p.includes('/identity/me')) return json({ identity_state: 'anonymous', contact: null, ...(o.prechat ? { prechat: o.prechat } : {}) });
    if (p.includes('/api/')) return json({});
    return r.fulfill({ status: 200, contentType: 'text/html', body: host });
  });
  await page.goto(`${ORIGIN}/host`);
  await page.locator('gs-widget .launcher.revealed').waitFor({ state: 'attached' });
}

async function openPanel(page: Page) {
  await page.evaluate(() => (window as unknown as { __gs: { push: (c: unknown[]) => void } }).__gs.push(['open']));
  await page.locator('gs-widget .panel.visible .wy-view:not(.wy-skeleton)').first().waitFor();
}
const inWidget = (page: Page, sel: string) => page.locator(`gs-widget ${sel}`).first();
async function openArticle(page: Page, part: string) {
  await openPanel(page);
  const link = inWidget(page, '[data-kb-slug="setup"]');
  if (!(await link.isVisible().catch(() => false))) {
    await inWidget(page, '[data-view="help"], [data-home-action="help"], [data-home-action="kb"]').click();
    await page.waitForTimeout(600);
    if (!(await link.isVisible().catch(() => false))) await inWidget(page, '[data-kb-action="category"], [data-kb-category]').click();
  }
  await link.click();
  await inWidget(page, `.kb-article-body ${part}`).waitFor();
}

test.describe('the page keeps its own font', () => {
  // A stand-in with other glyph widths for the site's own IRANSans file.
  const css = "@font-face{font-family:IRANSans;font-weight:400;src:url(/widget/fonts/figtree-latin.woff2) format('woff2')}"
    + '#price{font:400 40px IRANSans,monospace;display:inline-block}';
  for (const [template, locale] of [['default', 'fa'], ['t1', 'fa'], ['t2-intl', 'en']] as const) {
    test(`${template} / ${locale}`, async ({ page }) => {
      await visit(page, { template, locale, css, body: '<p id="price">0123456789 Price 48,213</p>' });
      const width = () => page.evaluate(() => document.fonts.ready.then(() => document.getElementById('price')!.getBoundingClientRect().width));
      const before = await width();
      await openPanel(page);
      await page.waitForTimeout(600);
      const families = await page.evaluate(() => [...document.fonts].map((f) => f.family.replace(/["']/g, '')));
      expect(families.filter((f) => f === 'IRANSans')).toHaveLength(1); // the site's
      expect(families).toContain('IRANSansWY');
      expect(await width()).toBeCloseTo(before, 1);
    });
  }
});

test.describe('the page\'s <html> font size changes nothing in the panel', () => {
  const messages = [
    { id: 'm1', role: 'visitor', sender_type: 'contact', text: 'Hi', time: NOW, seen_at: NOW },
    { id: 'm2', role: 'agent', sender_name: 'Sara', text: 'Hello', time: NOW },
  ];
  const sizes = async (page: Page, css: string) => {
    await visit(page, { template: 'default', css, messages });
    await openPanel(page);
    // An open conversation may be the first view; from the home it is one press away.
    const chat = inWidget(page, '.msg.operator');
    await inWidget(page, '.msg.operator, [data-home-action="chat"], [data-view="chat"]').waitFor();
    if (!(await chat.isVisible())) await inWidget(page, '[data-home-action="chat"], [data-view="chat"]').click();
    await chat.waitFor();
    await inWidget(page, '[data-emoji-toggle], [data-emoji-btn], .emoji-btn').click();
    await inWidget(page, '.emoji-picker button').waitFor();
    return page.evaluate(() => {
      const shadow = document.querySelector('gs-widget')!.shadowRoot!;
      const box = (sel: string) => { const b = (shadow.querySelector(sel) as HTMLElement).getBoundingClientRect(); return [Math.round(b.width), Math.round(b.height)]; };
      const bubble = getComputedStyle(shadow.querySelector('.msg.operator')!);
      return { avatar: box('.wy-avatar'), emoji: box('.emoji-picker button'), picker: box('.emoji-picker'), bubble: [bubble.paddingLeft, bubble.borderTopLeftRadius] };
    });
  };
  test('default: avatars, bubbles and the emoji grid at 62.5% as at 100%', async ({ page, context }) => {
    test.setTimeout(120_000);
    const plain = await sizes(page, '');
    expect(plain.emoji).toEqual([26, 26]);
    expect(await sizes(await context.newPage(), 'html{font-size:62.5%}')).toEqual(plain);
  });
});

test.describe('a help article wider than the panel', () => {
  const article = '<p>Run this:</p>'
    + '<pre><code>curl -X POST https://api.example.com/v1/orders/48213/tracking -H "Authorization: Bearer YOUR_TOKEN" -d \'{"carrier":"post"}\'</code></pre>'
    + '<table><tbody><tr>' + ['Country', 'Standard', 'Express', 'Free-from', 'Customs', 'Insurance', 'Returns'].map((h) => `<td>${h.toUpperCase()}-NUMBER</td>`).join('') + '</tr></tbody></table>';
  for (const { id } of Object.values(CHAT_WIDGET_TEMPLATES)) {
    test(`${id}: the end of a code line and of a table row can be scrolled to`, async ({ page }) => {
      await visit(page, { template: id, article });
      await openArticle(page, 'pre');
      const ends = await page.evaluate(() => {
        const shadow = document.querySelector('gs-widget')!.shadowRoot!;
        const panel = shadow.querySelector('.panel')!.getBoundingClientRect();
        return ['pre', 'table'].map((tag) => {
          const box = shadow.querySelector(`.kb-article-body ${tag}`) as HTMLElement;
          const inside = box.getBoundingClientRect();
          const last = document.createRange();
          last.selectNodeContents(tag === 'pre' ? box.querySelector('code')! : box.querySelector('td:last-child')!);
          const start = document.createRange();
          start.selectNodeContents(tag === 'pre' ? box.querySelector('code')! : box.querySelector('td')!);
          const startsInside = start.getBoundingClientRect().left >= panel.left;
          box.scrollLeft = 10_000;
          return {
            tag, startsInside, boxInPanel: inside.left >= panel.left && inside.right <= panel.right + 0.5,
            endInPanel: last.getBoundingClientRect().right <= panel.right + 0.5,
          };
        });
      });
      for (const e of ends) expect(e, e.tag).toEqual({ tag: e.tag, startsInside: true, boxInPanel: true, endInPanel: true });
    });
  }
});

test.describe('a numbered list in a help article', () => {
  const article = '<ol><li><p>Open the settings.</p><ul><li>On a phone, in the menu.</li></ul></li><li><p>Choose Shipping.</p><p>It is the second tab.</p></li></ol>'
    + '<pre><code>npm run setup</code></pre>'
    + '<ol start="3"><li><p>Save it.</p><ol><li>Press Save.</li></ol></li><li><p>Reload the page.</p></li></ol>';
  for (const { id } of Object.values(CHAT_WIDGET_TEMPLATES)) {
    test(`${id}: a step stacks what it holds; the second list goes on from 3`, async ({ page }) => {
      await visit(page, { template: id, article });
      await openArticle(page, 'pre');
      const seen = await page.evaluate(() => {
        const body = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.kb-article-body')!;
        const stacked = [...body.querySelectorAll('li')].filter((li) => li.children.length > 1).map((li) => {
          const [first, second] = [...li.children].map((el) => el.getBoundingClientRect());
          return second.top >= first.bottom && Math.abs(second.left - first.left) < 1;
        });
        const lists = [...body.querySelectorAll('ol')];
        return { stacked, starts: lists.map((ol) => ol.start), counters: lists.map((ol) => getComputedStyle(ol).counterReset.replace(/^\w+ /, '')) };
      });
      expect(seen.stacked).toEqual([true, true, true]);
      expect(seen.starts).toEqual([1, 3, 1]);
      // t1 and t2 draw the numbers themselves: the one before the list's first.
      if (!['default', 'intl'].includes(id)) expect(seen.counters).toEqual(['0', '2', '0']);
    });
  }
});

test.describe('the e-mail and phone fields of a form', () => {
  for (const [template, locale, side] of [['default', 'en', 'left'], ['intl', 'tr', 'left'], ['default', 'fa', 'right']] as const) {
    test(`${template} / ${locale}: on the ${side}, as the name`, async ({ page }) => {
      await visit(page, {
        template, locale,
        config: { prechatEnabled: true },
        prechat: { ask_name: true, require_name: true, ask_email: true, require_email: true, ask_phone: true, require_phone: true, timing: 'always' },
      });
      await openPanel(page);
      const field = inWidget(page, '#prechat-email');
      await inWidget(page, '#prechat-email, [data-home-action="chat"], [data-view="chat"]').waitFor();
      if (!(await field.isVisible())) await inWidget(page, '[data-home-action="chat"], [data-view="chat"]').click();
      await field.waitFor();
      const sides = await page.evaluate(() => [...document.querySelector('gs-widget')!.shadowRoot!.querySelectorAll('input.prechat-input')].map((el) => {
        const { textAlign, direction } = getComputedStyle(el);
        return textAlign === 'start' ? (direction === 'rtl' ? 'right' : 'left') : textAlign;
      }));
      expect(sides).toEqual([side, side, side]);
    });
  }
});

test.describe('a browser without dvh, on a short window', () => {
  test.use({ viewport: { width: 1366, height: 650 } });
  // Such a browser drops every declaration it cannot read.
  const sheet = (css: string) => css.replace(/[\w-]+\s*:[^;{}]*\ddvh[^;{}]*;/g, '');
  for (const template of ['default', 't1', 't2']) {
    test(`${template}: the panel's header and close button stay on screen`, async ({ page }) => {
      await visit(page, { template, sheet });
      await openPanel(page);
      const tops = await page.evaluate(() => ['.panel', '[data-panel-close]'].map((sel) => document.querySelector('gs-widget')!.shadowRoot!.querySelector(sel)!.getBoundingClientRect().top));
      for (const top of tops) expect(top).toBeGreaterThanOrEqual(0);
    });
  }
});

test.describe('a pill launcher with the agent\'s face', () => {
  test('as wide, with its text, while the team is away', async ({ page, context }) => {
    const pill = async (p: Page, state: string) => {
      await visit(p, { template: 'default', config: {
        fabStyleUrl: `${ORIGIN}/widget/runtime-fab.css`, fab: { icon: 'avatar', shape: 'pill', label: 'Questions? Ask us', size: 56 },
        availability: { state, liveChatEnabled: true, offlineMode: 'capture_message', next_open_at: null },
      } });
      await p.locator('gs-widget .launcher.fx-pill:visible').waitFor();
      return p.evaluate(() => {
        const el = document.querySelector('gs-widget')!.shadowRoot!.querySelector('.launcher') as HTMLElement;
        const text = getComputedStyle(el, '::after');
        return { off: el.classList.contains('fx-off'), shown: text.display !== 'none' && text.content, width: Math.round(el.getBoundingClientRect().width) };
      });
    };
    const online = await pill(page, 'online');
    expect(online).toMatchObject({ off: false, shown: '"Questions? Ask us"' });
    expect(await pill(await context.newPage(), 'offline')).toEqual({ ...online, off: true });
  });
});

test.describe('a Smart Engagement button on a light brand colour', () => {
  const smart = (mode: string) => ({
    enabled: true, engineUrl: `${ORIGIN}/widget/smart-engine.js`,
    rules: [{
      id: '0c6b1c2e-1d2a-4e3b-9c4d-5e6f7a8b9c0d', name: 'Sizes', status: 'active', priority: 100, schema_version: 1, version: 1,
      trigger_config: { type: 'page_load' }, audience_config: { match: 'all', conditions: [], groups: [] },
      content_config: { default_locale: 'en', locales: { en: { title: '', body: 'Need a hand with sizes?', cta_label: 'Chat with us' } } },
      presentation_config: { mode, action: 'open_chat', dismissible: true }, schedule_config: { weekdays: [] },
      frequency_config: { mode: 'always' }, behavior_config: { offline_mode: 'show', mobile_enabled: true },
    }],
  });
  const ink = (page: Page, sel: string) => page.evaluate((s) => {
    const cs = getComputedStyle(document.querySelector('gs-widget')!.shadowRoot!.querySelector(s)!);
    return [cs.backgroundColor, cs.color];
  }, sel);
  for (const template of ['default', 'intl']) {
    test(`${template}: dark ink, beside the launcher and in the panel`, async ({ page }) => {
      await visit(page, { template, accent: '#F5C518', config: { smart: smart('home_card') } });
      await inWidget(page, '.smart-nudge [data-smart-cta]').waitFor();
      expect(await ink(page, '.smart-nudge [data-smart-cta]')).toEqual(['rgb(245, 197, 24)', 'rgb(28, 32, 36)']);
      await openPanel(page);
      await inWidget(page, '.panel [data-smart-cta]').waitFor();
      expect(await ink(page, '.panel [data-smart-cta]')).toEqual(['rgb(245, 197, 24)', 'rgb(28, 32, 36)']);
    });
  }
});

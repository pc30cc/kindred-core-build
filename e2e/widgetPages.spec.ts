/**
 * Small pages of the chat widget in a real browser, with the REAL loader.js,
 * runtime.js, renderers and stylesheets, every other request answered in
 * memory: the department page (the shop's name, a way back, its list inside
 * the panel), the home and the chat while the team only shows its offline
 * message (the message, no button), a site with a Content-Security-Policy, and
 * a system line of two lines (its icon keeps its size). The three templates,
 * right to left and left to right, 390 px.
 *
 * SHOTS_DIR=<folder> also writes a picture of each case there.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chatWidgetTemplate } from '../shared/widgetTemplates';
import { resolveWidgetUrls, widgetCspLines } from '../src/lib/widgetEmbed';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() }, viewport: { width: 390, height: 780 } });

const root = process.cwd();
const ORIGIN = 'https://app.widget.test';
const API = 'https://api.widget.test';
const CORS = { 'access-control-allow-origin': 'https://shop.test', 'access-control-allow-credentials': 'true', 'access-control-allow-headers': '*, authorization, content-type, x-widget-token' };
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
type Locale = 'fa' | 'en';
const WORDS = {
  fa: { shop: 'فروشگاه نمونه', off: 'امروز تعطیل هستیم. شنبه از ساعت ۹ در خدمت شما هستیم.', depts: ['فروش', 'پشتیبانی'] },
  en: { shop: 'Test store', off: 'We are closed today. See you on Saturday from 9 AM.', depts: ['Sales', 'Support'] },
};

async function open(page: Page, template: string, locale: Locale, extra: { availability?: object; departments?: boolean; messages?: object[]; csp?: string }) {
  const t = chatWidgetTemplate(template)!;
  const w = (f: string | null) => (f ? `${ORIGIN}/widget/${f}` : null);
  const config = {
    enabled: true, workspaceId: WS, edition: 'iran', templateId: t.id, templateOptions: {}, locale,
    primaryColor: '#3B82F6', workspaceName: WORDS[locale].shop, brandName: WORDS[locale].shop, welcomeMessage: 'Hi!',
    teamMembers: [], availability: extra.availability ?? { state: 'online', liveChatEnabled: true, next_open_at: null },
    features: { chat: true, knowledgeBase: false }, attachments: { enabled: false }, composer: { emojiEnabled: false },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false }, prechatEnabled: false, position: 'bottom-right',
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w(t.script), presentationStyleUrl: w(t.style),
    presentationSkinUrl: w(t.skin), presentationFontsUrl: w(t.fonts),
    modules: { chat: w('runtime-chat.js'), kb: w('runtime-kb.js'), ext: w('runtime-ext.js'), late: w('runtime-late.js'), extras: w(t.extras) },
  };
  const at = new Date().toISOString();
  await page.route('**/*', (r: Route) => {
    const p = new URL(r.request().url()).pathname;
    const json = (body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', headers: CORS, body: JSON.stringify(body) });
    if (p.startsWith('/widget/')) {
      const file = path.join(root, 'public', p);
      if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: TYPES[path.extname(p)] || 'application/octet-stream', headers: CORS, body: readFileSync(file) });
    }
    if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
      return json({ session_token: 't', workspace_id: WS, protocol: 3, availability: config.availability, config });
    }
    if (p.includes('/api/widget/departments/visible') && extra.departments) {
      return json({
        mode: 'multi',
        visible_departments: WORDS[locale].depts.map((name, i) => ({ id: `d${i}`, name, online: i === 0, capabilities: { chat: true } })),
      });
    }
    if (p.includes('/api/widget/conversations')) {
      return json({ conversations: extra.messages ? [{ id: 'c1', status: 'open', preview: 'x', unreadCount: 0, updatedAt: at, lastMessageAt: at }] : [] });
    }
    if (p.includes('/api/widget/history')) return json({ conversation_id: 'c1', messages: extra.messages || [] });
    if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
    if (p.includes('/api/')) return json({});
    // A site of its own with a policy: the script tag of the install page.
    if (extra.csp) {
      return r.fulfill({
        status: 200, contentType: 'text/html', headers: { 'content-security-policy': extra.csp },
        body: `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body><main>Shop</main>
<script src="${ORIGIN}/widget/loader.js" data-workspace-id="${WS}" data-api-base="${API}" data-asset-base="${ORIGIN}" async></script></body></html>`,
      });
    }
    return r.fulfill({
      status: 200, contentType: 'text/html',
      body: `<!doctype html><html lang="${locale}" dir="${locale === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body><main>Shop</main>
<script>window.__gs_id=${JSON.stringify(WS)};window.__gs_api_base=location.origin;window.__GS_WIDGET_TEST_HOOKS__=true;</script>
<script src="/widget/loader.js"></script></body></html>`,
    });
  });
  await page.goto(extra.csp ? 'https://shop.test/' : `${ORIGIN}/host`);
  await page.locator('gs-widget .launcher').click();
}

async function shot(page: Page, name: string) {
  await page.waitForTimeout(500);
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}
const inside = async (page: Page, sel: string) => {
  const b = (await page.locator(`gs-widget ${sel}`).first().boundingBox())!;
  expect(b.x).toBeGreaterThanOrEqual(0);
  expect(b.x + b.width).toBeLessThanOrEqual(390);
  return b;
};

for (const template of ['default', 't1', 't2']) {
  for (const locale of ['fa', 'en'] as const) {
    test(`${template}, ${locale}: the department page has the shop's name, a way back and its list`, async ({ page }) => {
      await open(page, template, locale, { departments: true });
      await page.locator('gs-widget [data-home-action="chat"]').click();
      await page.locator('gs-widget .dept-option').first().waitFor();
      await shot(page, `dept-${template}-${locale}`);
      await expect(page.locator('gs-widget .wy-view-page .wy-head')).toContainText(WORDS[locale].shop);
      const head = await inside(page, '.wy-view-page .wy-head');
      const pick = await inside(page, '.dept-picker');
      expect(pick.y).toBeGreaterThanOrEqual(head.y + head.height - 1);
      await page.locator('gs-widget [data-view-back="home"]').click();
      await expect(page.locator('gs-widget .home-root')).toBeVisible();
    });

    test(`${template}, ${locale}: "show only the offline message": the message, no button`, async ({ page }) => {
      await open(page, template, locale, {
        availability: { state: 'offline', offline_mode: 'show_offline_message', offline_message: WORDS[locale].off, liveChatEnabled: true, next_open_at: null },
      });
      await expect(page.locator('gs-widget .home-root')).toContainText(WORDS[locale].off);
      await shot(page, `off-${template}-${locale}`);
      await expect(page.locator('gs-widget [data-home-action="chat"], gs-widget [data-home-ask]')).toHaveCount(0);
    });
  }
}

test('a site with a Content-Security-Policy of the install page\'s lines alone: the widget whole, nothing refused', async ({ page }) => {
  const refused: string[] = [];
  page.on('console', (m) => { if (/Content Security Policy/i.test(m.text())) refused.push(m.text()); });
  const urls = resolveWidgetUrls({ widget_loader_base_url: ORIGIN, widget_asset_base_url: ORIGIN, widget_public_base_url: ORIGIN, widget_api_base_url: API });
  await open(page, 'default', 'fa', { csp: `default-src 'none'; ${widgetCspLines(urls).replace(/\n/g, ' ')}`, messages: [{ id: 'm1', role: 'visitor', sender_type: 'contact', text: 'سلام', time: new Date().toISOString(), conversation_id: 'c1' }] });
  await expect(page.locator('gs-widget [data-msg-input]')).toBeVisible();
  await shot(page, 'csp');
  expect(await page.locator('gs-widget [data-msg-input]').evaluate((el) => [...document.fonts].some((f) => f.status === 'loaded') && !!el)).toBe(true);
  expect(refused).toEqual([]);
});

test('default: the icon of a system line that wraps keeps its size', async ({ page }) => {
  const at = new Date().toISOString();
  await open(page, 'default', 'fa', {
    messages: [
      { id: 'm1', role: 'visitor', sender_type: 'contact', text: 'سلام', time: at, conversation_id: 'c1' },
      { id: 'm2', role: 'system', sender_type: 'system', text: '', time: at, conversation_id: 'c1', metadata: { event: 'routing_no_agent_available', kind: 'routing_no_agent_available' } },
    ],
  });
  const icon = page.locator('gs-widget .msg-system-pill svg').first();
  await icon.waitFor();
  await shot(page, 'pill-default');
  const b = (await icon.boundingBox())!;
  const want = Number(await icon.getAttribute('width'));
  expect(b.width).toBeCloseTo(want, 0);
});

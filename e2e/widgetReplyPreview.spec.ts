/**
 * The preview of a reply beside the closed launcher, in a real browser with
 * the REAL loader.js, runtime.js and stylesheets, every other request
 * answered in memory. In every template it is a card on the launcher's side:
 * above the launcher (never on it, on its badge or on an open nudge), inside
 * the screen on a phone, at most two lines of the message, its words on
 * white. A call invitation says that it is a call. A press opens the chat.
 *
 * SHOTS_DIR=<folder> also writes a picture of each case there.
 */
import { test, expect, type Page, type Route } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chatWidgetTemplate } from '../shared/widgetTemplates';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const root = process.cwd();
const ORIGIN = 'https://widget.test';
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };
const LONG = {
  fa: 'سلام، این یک پاسخ نسبتاً بلند از پشتیبانی است که باید پیش‌نمایش آن کنار دکمه خوانده شود، حتی وقتی از دو خط بیشتر باشد.',
  en: 'Hello, this is a rather long answer from the team, and its preview must read well beside the button even when it needs more than two lines.',
};

interface Case { template: string; locale: 'fa' | 'en'; position?: string; edition?: string; nudge?: boolean; row?: Record<string, unknown>; primaryColor?: string }

function config(c: Case) {
  const t = chatWidgetTemplate(c.template)!;
  const w = (f: string | null) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true, workspaceId: WS, edition: c.edition ?? 'iran', templateId: t.id, templateOptions: {}, locale: c.locale,
    primaryColor: c.primaryColor ?? '#F5C518', workspaceName: 'Test store', brandName: 'Test store', welcomeMessage: 'Hi!',
    teamMembers: [], availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    features: { chat: true, knowledgeBase: false }, attachments: { enabled: false }, composer: { emojiEnabled: false },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false },
    prechatEnabled: false, position: c.position ?? 'bottom-right',
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w(t.script), presentationStyleUrl: w(t.style),
    presentationSkinUrl: w(t.skin), presentationFontsUrl: w(t.fonts),
    modules: { chat: w('runtime-chat.js'), kb: w('runtime-kb.js'), ext: w('runtime-ext.js'), late: w('runtime-late.js'), extras: w(t.extras) },
    ...(c.nudge ? {
      smart: {
        enabled: true, engineUrl: w('smart-engine.js'),
        rules: [{
          id: '0c6b1c2e-1d2a-4e3b-9c4d-5e6f7a8b9c0d', name: 'n', status: 'active', priority: 100, schema_version: 1, version: 1,
          trigger_config: { type: 'page_load' }, audience_config: { match: 'all', conditions: [], groups: [] },
          content_config: { default_locale: c.locale, locales: { [c.locale]: { title: '', body: 'Need a hand with sizes?', cta_label: 'Chat with us' } } },
          presentation_config: { mode: 'launcher_nudge', action: 'open_chat', dismissible: true }, schedule_config: { weekdays: [] },
          frequency_config: { mode: 'always' }, behavior_config: { offline_mode: 'show', mobile_enabled: true },
        }],
      },
    } : {}),
  };
}

async function start(page: Page, c: Case) {
  let holdList: Promise<unknown> = Promise.resolve();
  const at = new Date().toISOString();
  const thread = { id: 'c1', status: 'open', preview: LONG[c.locale], unreadCount: 1, operatorName: c.locale === 'fa' ? 'سارا' : 'Sara', updatedAt: at, lastMessageAt: at, ...c.row };
  await page.route('**/*', async (r: Route) => {
    const url = new URL(r.request().url());
    const p = url.pathname;
    const json = (body: unknown) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
    if (p.startsWith('/widget/')) {
      const file = path.join(root, 'public', p);
      if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: TYPES[path.extname(p)] || 'application/octet-stream', body: readFileSync(file) });
    }
    if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
      return json({ session_token: 't', workspace_id: WS, protocol: 3, availability: { state: 'online' }, config: config(c) });
    }
    if (p.includes('/api/widget/conversations')) { await holdList; return json({ conversations: [thread] }); }
    if (p.includes('/api/widget/history')) return json({ conversation_id: 'c1', messages: [] });
    if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
    if (p.includes('/api/widget/identity/me')) return json({ identified: false, visitor: null });
    if (p.includes('/api/')) return json({});
    return r.fulfill({
      status: 200, contentType: 'text/html',
      body: `<!doctype html><html lang="${c.locale}" dir="${c.locale === 'fa' ? 'rtl' : 'ltr'}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head><body style="background:#e8eaf0"><main style="height:1600px">Shop</main>
<script>document.cookie='gs_active=1; path=/';window.__gs_id=${JSON.stringify(WS)};window.__gs_api_base=location.origin;window.__GS_WIDGET_TEST_HOOKS__=true;</script>
<script src="/widget/loader.js"></script></body></html>`,
    });
  });
  // With a nudge: the reply comes while the nudge is up.
  if (c.nudge) holdList = page.waitForFunction(() => document.querySelector('gs-widget')?.shadowRoot?.querySelector('.smart-nudge:not(.entering)')).catch(() => {});
  await page.goto(`${ORIGIN}/host`);
  await page.locator('gs-widget .gs-toast.visible').waitFor({ timeout: 20_000 });
  await page.waitForTimeout(350);
}

const measure = (page: Page) => page.evaluate(() => {
  const s = document.querySelector('gs-widget')!.shadowRoot!;
  const box = (sel: string) => { const e = s.querySelector(sel); if (!e) return null; const b = e.getBoundingClientRect(); return { left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height }; };
  const body = s.querySelector('.gs-toast-body') as HTMLElement;
  const cs = getComputedStyle(s.querySelector('.gs-toast')!);
  return {
    toast: box('.gs-toast')!, launcher: box('.launcher')!, badge: box('.launcher .badge'), nudge: box('.smart-nudge'),
    lines: Math.round(body.getBoundingClientRect().height / parseFloat(getComputedStyle(body).lineHeight)),
    text: body.textContent!, title: s.querySelector('.gs-toast-title')!.textContent, bg: cs.backgroundColor, dir: cs.direction, opacity: cs.opacity,
    screen: document.documentElement.clientWidth,
  };
});

async function shot(page: Page, name: string) {
  if (process.env.SHOTS_DIR) await page.screenshot({ path: path.join(process.env.SHOTS_DIR, `${name}.png`) });
}

test.describe('the reply preview beside the closed launcher', () => {
  for (const [template, edition] of [['default', 'iran'], ['t1', 'iran'], ['t2', 'iran'], ['intl', 'international'], ['t1-intl', 'international'], ['t2-intl', 'international']]) {
    for (const [locale, width, position] of [['fa', 1000, 'bottom-right'], ['en', 390, 'bottom-left']] as const) {
      test(`${template}, ${locale}, ${width} px, ${position}`, async ({ page }) => {
        await page.setViewportSize({ width, height: 700 });
        await start(page, { template, edition, locale, position });
        const m = await measure(page);
        await shot(page, `${template}-${locale}-${width}`);
        expect(m).toMatchObject({ bg: 'rgb(255, 255, 255)', opacity: '1', lines: 2, dir: locale === 'fa' ? 'rtl' : 'ltr', title: locale === 'fa' ? 'سارا' : 'Sara' });
        expect(m.toast.width).toBeGreaterThan(200);
        expect(m.toast.left).toBeGreaterThanOrEqual(0);
        expect(m.toast.right).toBeLessThanOrEqual(m.screen);
        expect(m.toast.bottom).toBeLessThan((m.badge ?? m.launcher).top);
        // The launcher's own corner (24 px, 12 px on a phone).
        expect(position === 'bottom-left' ? m.toast.left : m.screen - m.toast.right).toBeCloseTo(width > 640 ? 24 : 12, 0);
        await page.locator('gs-widget .gs-toast').click();
        await page.locator('gs-widget .panel.visible').waitFor();
        await expect(page.locator('gs-widget .gs-toast')).toBeHidden();
      });
    }
  }

  for (const template of ['default', 't1', 't2']) {
    test(`${template}: above an open nudge, never on it`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 700 });
      await start(page, { template, locale: 'en', nudge: true });
      const m = await measure(page);
      await shot(page, `${template}-nudge`);
      expect(m.nudge).not.toBeNull();
      expect(m.toast.bottom).toBeLessThan(m.nudge!.top);
    });
  }

  for (const [locale, words] of [['fa', 'سارا شما را به تماس صوتی دعوت کرد'], ['en', 'Sara invited you to a voice call']] as const) {
    test(`a call invitation says that it is a call (${locale})`, async ({ page }) => {
      await page.setViewportSize({ width: 390, height: 700 });
      const operator = locale === 'fa' ? 'سارا' : 'Sara';
      await start(page, { template: 'default', locale, row: { preview: 'Call invitation', systemKind: 'call_invitation', systemMeta: { kind: 'call_invitation', channel: 'audio', operator_name: operator, status: 'pending' } } });
      await shot(page, `call-${locale}`);
      expect((await measure(page)).text).toBe(words);
    });
  }
});

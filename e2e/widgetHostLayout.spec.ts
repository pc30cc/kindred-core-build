/**
 * The chat widget on the layouts a customer's page may give its <body>, in a
 * real browser, with the REAL loader.js.
 *
 * The loader appends <gs-widget> to the body, so a body that is a flex or a
 * grid container (a sticky footer, `min-h-screen flex flex-col`, the starter
 * page of several frameworks) makes it one of its items. The launcher and the
 * panel belong to the screen all the same: the host element has no box of its
 * own, so nothing between them and the viewport can hold them, and it adds no
 * item (and no gap) to the page's own layout.
 *
 *   - the launcher sits in the screen's corner, on a page longer than the
 *     screen too, and stays there while the page scrolls;
 *   - the panel opens inside the screen (on a phone it is the screen).
 */
import { test, expect, type Browser, type Page, type Route } from '@playwright/test';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { chatWidgetTemplate } from '../shared/widgetTemplates';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium() } });

const root = process.cwd();
const ORIGIN = 'https://widget.test';
const WS = '7b0e9d8c-1f2a-4b3c-9d4e-5f6a7b8c9d0e';
const TYPES: Record<string, string> = { '.js': 'application/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.svg': 'image/svg+xml' };

const BODIES = {
  block: 'margin:0',
  'flex column': 'margin:0;display:flex;flex-direction:column;min-height:100vh;gap:40px',
  'flex centred': 'margin:0;display:flex;place-items:center;min-width:320px;min-height:100vh',
  grid: 'margin:0;display:grid;gap:40px',
} as const;

function config() {
  const t = chatWidgetTemplate('default')!;
  const w = (f: string | null) => (f ? `${ORIGIN}/widget/${f}` : null);
  return {
    enabled: true, workspaceId: WS, edition: 'iran', templateId: 'default', templateOptions: {}, locale: 'fa',
    primaryColor: '#8B5CF6', workspaceName: 'Test store', brandName: 'Test store', welcomeMessage: 'سلام!',
    teamMembers: [], availability: { state: 'online', liveChatEnabled: true, next_open_at: null },
    features: { chat: true, knowledgeBase: false }, attachments: { enabled: false }, composer: { emojiEnabled: false },
    aiAgent: { visitorFacing: false, providerReady: false, introCapable: false }, prechatEnabled: false, position: 'bottom-right',
    runtimeUrl: w('runtime.js'), styleUrl: w('runtime.css'), callRuntimeUrl: w('runtime-call.js'),
    presentationRegistryUrl: w('presentation-registry.js'), presentationUrl: w(t.script), presentationStyleUrl: w(t.style),
    presentationSkinUrl: w(t.skin), presentationFontsUrl: w(t.fonts), modules: { chat: w('runtime-chat.js'), kb: w('runtime-kb.js') },
  };
}

const host = (body: string) => `<!doctype html><html><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="${body}"><main style="height:2600px;width:300px;background:#dde">Shop</main>
<script>window.__gs_id=${JSON.stringify(WS)};window.__gs_api_base=location.origin;</script>
<script src="/widget/loader.js"></script></body></html>`;

async function start(browser: Browser, body: string, phone: boolean): Promise<Page> {
  const context = await browser.newContext({
    viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 860 },
    isMobile: phone, hasTouch: phone, reducedMotion: 'reduce',
  });
  const page = await context.newPage();
  await page.route('**/*', async (r: Route) => {
    const p = new URL(r.request().url()).pathname;
    const json = (payload: unknown) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
    if (p.startsWith('/widget/') || p.startsWith('/brand/')) {
      const file = path.join(root, 'public', p);
      if (!existsSync(file)) return r.fulfill({ status: 404, body: '' });
      return r.fulfill({ status: 200, contentType: TYPES[path.extname(p)] || 'application/octet-stream', body: readFileSync(file) });
    }
    if (p === '/api/widget/boot' || p === '/api/widget/bootstrap') {
      return json({ session_token: 't', workspace_id: WS, protocol: 3, availability: { state: 'online' }, config: config() });
    }
    if (p.includes('/api/widget/conversations')) return json({ conversations: [] });
    if (p.includes('/api/realtime/connect')) return json({ vendor: 'polling_builtin' });
    if (p.includes('/api/widget/identity/me')) return json({ identified: false, visitor: null });
    if (p.includes('/api/')) return json({});
    return r.fulfill({ status: 200, contentType: 'text/html', body: host(body) });
  });
  await page.goto(`${ORIGIN}/host`);
  await page.locator('gs-widget .launcher.revealed').waitFor({ state: 'attached' });
  await page.waitForTimeout(400);
  return page;
}

/** An element of the widget, in screen coordinates. */
const box = (page: Page, selector: string) => page.evaluate((s) => {
  const r = document.querySelector('gs-widget')!.shadowRoot!.querySelector(s)!.getBoundingClientRect();
  return { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom) };
}, selector);

const pageHeight = (page: Page) => page.evaluate(() => document.documentElement.scrollHeight);

for (const [name, body] of Object.entries(BODIES)) {
  test(`body: ${name} — the launcher keeps the screen's corner and the panel opens on screen`, async ({ browser }) => {
    const page = await start(browser, body, false);
    const corner = { right: 1280 - 24, bottom: 860 - 24 };
    expect(await box(page, '.launcher')).toMatchObject(corner);
    // No item of the page's: its height is the content's alone.
    expect(await pageHeight(page)).toBe(2600);
    await page.evaluate(() => window.scrollTo(0, 500));
    await page.waitForTimeout(100);
    expect(await box(page, '.launcher')).toMatchObject(corner);

    await page.evaluate(() => (window as unknown as { __gs: { push: (c: unknown[]) => void } }).__gs.push(['open']));
    await page.locator('gs-widget .panel.visible').waitFor();
    await page.waitForTimeout(900);
    const panel = await box(page, '.panel');
    expect(panel.top).toBeGreaterThanOrEqual(0);
    expect(panel.bottom).toBeLessThanOrEqual(860);
    expect(panel.left).toBeGreaterThanOrEqual(0);
    expect(panel.right).toBe(corner.right);
    await page.context().close();
  });

  test(`body: ${name}, a phone — the open panel is the screen`, async ({ browser }) => {
    const page = await start(browser, body, true);
    expect(await box(page, '.launcher')).toMatchObject({ right: 390 - 12, bottom: 844 - 12 });
    await page.evaluate(() => (window as unknown as { __gs: { push: (c: unknown[]) => void } }).__gs.push(['open']));
    await page.locator('gs-widget .panel.visible').waitFor();
    await page.waitForTimeout(900);
    expect(await box(page, '.panel')).toEqual({ left: 0, top: 0, right: 390, bottom: 844 });
    await page.context().close();
  });
}

import type { Locator, Page, Request } from '@playwright/test';

type Loader = 'tidio_script_missing' | 'tidio_script_failed' | 'tidio_not_ready';
// Keep a state code only. Neither project identifiers nor request bodies are logged.
const boot = new WeakMap<Page, Loader>();
const requests = new WeakMap<Page, WeakSet<Request>>();

export function watchTidioLoader(page: Page) {
  if (requests.has(page)) return;
  requests.set(page, new WeakSet());
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) {
      boot.delete(page);
      requests.set(page, new WeakSet());
      return;
    }
    if (request.resourceType() !== 'script' || request.frame() !== page.mainFrame()) return;
    const u = new URL(request.url());
    const previous = request.redirectedFrom();
    if (u.origin !== 'https://code.tidio.co' ||
        (!/^\/[a-z0-9_-]+\.js$/i.test(u.pathname) && !(previous && requests.get(page)?.has(previous)))) return;
    requests.set(page, new WeakSet([request]));
    boot.set(page, 'tidio_not_ready');
  });
  page.on('response', response => {
    if (!requests.get(page)?.has(response.request())) return;
    const code = response.status();
    if (code === 404 || code === 410) boot.set(page, 'tidio_script_missing');
    else if (code >= 400) boot.set(page, 'tidio_script_failed');
  });
  page.on('requestfailed', request => {
    // Chromium may emit ERR_ABORTED after a 404. Keep the specific HTTP result.
    if (requests.get(page)?.has(request) && boot.get(page) !== 'tidio_script_missing') {
      boot.set(page, 'tidio_script_failed');
    }
  });
}

/** Only for errors after the readiness deadline. A loader is never a chat panel. */
export async function tidioLoadIssue(page: Page): Promise<Loader | undefined> {
  const trace = await page.evaluate(() => {
    const doc = (globalThis as unknown as {document:{querySelector(selector:string):unknown}}).document;
    if ('tidioChatApi' in globalThis || doc.querySelector('#tidio-chat-code,#tidio-chat,#tidio-chat-iframe')) return 'sdk';
    return doc.querySelector('script[src^="https://code.tidio.co/"],script[src^="//code.tidio.co/"]') ? 'script' : null;
  });
  return boot.get(page) ?? (trace ? 'tidio_not_ready' : undefined);
}

// v4 puts its UI in an open shadow tree. Require the direct Tidio host and
// the visible widget, never a similarly named area in the site's light DOM.
export async function tidioPanels(page: Page): Promise<Locator[]> {
  const roots: Locator[] = [];
  for (const root of await page.locator('#tidio-chat #tidio-chat-root[role="region"]').all()) {
    if (await root.evaluate(el => {
      const tree = el.getRootNode() as unknown as {host?:{id:string;shadowRoot:unknown;closest(q:string):unknown}};
      return tree.host?.id === 'tidio-chat' &&
        tree.host.shadowRoot === tree && !tree.host.closest('[hidden],[inert],[aria-hidden="true"]') &&
        !el.closest('[hidden],[inert],[aria-hidden="true"]');
    }) && await root.locator('button:visible,textarea:visible,input:visible,[role="textbox"]:visible').count()) roots.push(root);
  }
  return roots;
}

export async function checkTidioPanel(root: Locator) {
  if (await root.locator(':is([data-testid*="captcha" i],[class*="captcha" i],iframe[title*="captcha" i]):visible').count()) {
    throw new Error('verification_required');
  }
  if (await root.locator(':is([class*="pre-chat" i],[data-testid*="prechat" i],[data-testid*="survey" i],' +
      '[data-testid*="consent" i],[role="radiogroup"],[role="combobox"],[role="switch"],[role="dialog"]):visible').count()) {
    throw new Error('manual_action_required');
  }
}

/** Only the native Chat tab next to Home, or the dedicated flyout opener.
 * Never click a welcome reply, bot option, submit button, link or site CTA. */
export async function tidioNavigation(root: Locator) {
  if (await root.locator('form:visible,textarea:visible,[role="textbox"]:visible,[contenteditable="true"]:visible').count()) return;
  const fly = root.locator('button#new-message-button-fly[data-testid="flyNewMessageButton"][type="button"]:visible');
  const home = root.locator('[data-testid="home"]:visible');
  const tab = home.getByRole('button', {name: /^(?:chat|sohbet|گفتگو|گفت‌وگو)$/iu});
  const candidates = [];
  if (await fly.count() === 1) candidates.push(fly);
  if (await home.count() === 1 && await tab.count() === 1 && await tab.evaluate(node => {
    const siblings = node.parentElement?.children as unknown as ArrayLike<{matches(s:string):boolean;innerText:string}>;
    return Array.from(siblings ?? []).some(el => el.matches('button[type="button"]') &&
      /^(?:home|ana ?sayfa|خانه|inicio|accueil|startseite)$/iu.test(el.innerText.trim()));
  })) candidates.push(tab);
  if (candidates.length > 1 || await fly.count() > 1 || await tab.count() > 1) throw new Error('ambiguous_widget');
  const target = candidates[0];
  if (!target || !await target.isVisible() || !await target.isEnabled()) return;
  if (!await target.evaluate(node => node.matches('button[type="button"]') &&
      !node.closest('form,a,[form],[inert],[aria-hidden="true"],[aria-disabled="true"]'))) throw new Error('manual_action_required');
  return target;
}

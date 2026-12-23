import type { Page } from '@playwright/test';
import { assertBridgeTarget, isBridgeProviderSite } from '../../shared/widgetBridgeTargets.js';

/**
 * Iranian trust badges (Enamad, Samandehi) do not answer outside Iran: their
 * requests hang until they time out, which holds the page's load event for
 * about 30 s. Many sites start their chat widget on that event, so the badge
 * alone made such a widget look missing. A badge is only a picture; the
 * worker drops its requests and never touches the badge.
 */
const STALLING_BADGE_HOSTS = new Set(['trustseal.enamad.ir', 'logo.samandehi.ir', 'samandehi.ir']);
export function isStallingBadgeRequest(url: string): boolean {
  try { return STALLING_BADGE_HOSTS.has(new URL(url).hostname.toLowerCase()); } catch { return false; }
}

/**
 * The site's own pictures (owner, 2026-12-23): never downloaded, so they do not
 * share the line with the widget, nor hold the load event it starts on. What
 * the widget draws stays: anything inside a frame, and in the page itself
 * anything from a provider's domain.
 */
export function isSitePicture(inPage: boolean, url: string): boolean {
  return inPage && !isBridgeProviderSite(url);
}

/**
 * Block top-level redirects, never the provider's embedded widget/API/assets.
 * `sitePictures`: keep the site's own (a widget found by hand-written
 * selectors may be served, launcher picture included, from the site itself).
 */
export async function guardBridgePage(page: Page, { sitePictures = false } = {}): Promise<() => void> {
  let blocked = false;
  // Redirect hops may bypass route handlers; observe every navigation request.
  page.on('request', request => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame() && isBridgeProviderSite(request.url())) blocked = true;
  });
  page.on('framenavigated', frame => {
    if (frame === page.mainFrame() && isBridgeProviderSite(frame.url())) blocked = true;
  });
  await page.route('**/*', async route => {
    const request = route.request();
    if (request.isNavigationRequest() && request.frame() === page.mainFrame() && isBridgeProviderSite(request.url())) {
      blocked = true;
      await route.abort('blockedbyclient');
    } else if (!(request.isNavigationRequest() && request.frame() === page.mainFrame()) && isStallingBadgeRequest(request.url())) {
      await route.abort('blockedbyclient');
    } else if (!sitePictures && request.resourceType() === 'image' && isSitePicture(request.frame() === page.mainFrame(), request.url())) {
      await route.abort('blockedbyclient');
    } else await route.fallback();
  });
  return () => {
    if (blocked) throw new Error('provider_site_blocked');
    assertBridgeTarget(page.url());
  };
}

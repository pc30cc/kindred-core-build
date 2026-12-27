/**
 * PWA service worker registration (web only).
 *
 * The worker itself is generated at build time — see vite.config.ts's
 * `pwaBuild` plugin and scripts/pwa/service-worker-template.js. This module
 * only registers it. A deploy is silent (owner, 2026-12-27, both brands): no
 * "new version available" toast, and never a reload, which could drop an
 * operator's in-progress reply. Nothing needs either: a page that opens is
 * the new version already (navigations are network-first), and an open one
 * keeps its own build's files (WARM_CACHE; a file that is gone all the same:
 * src/lib/perf/chunkReload.ts).
 */
import { isNativePlatform } from '@/lib/native';

/**
 * Preview/dev/iframe contexts rebuild assets constantly, so a caching worker
 * there only serves files that are out of date. In those
 * contexts we actively unregister any worker instead of registering one.
 */
function isDisallowedContext(): boolean {
  if (!import.meta.env.PROD) return true;
  try { if (window.self !== window.top) return true; } catch { return true; }
  const h = window.location.hostname;
  if (h.startsWith('id-preview--') || h.startsWith('preview--')) return true;
  if (h === 'lovableproject.com' || h.endsWith('.lovableproject.com')) return true;
  if (h === 'lovableproject-dev.com' || h.endsWith('.lovableproject-dev.com')) return true;
  if (h === 'beta.lovable.dev' || h.endsWith('.beta.lovable.dev')) return true;
  if (h === 'localhost' || h === '127.0.0.1') return true;
  if (new URLSearchParams(window.location.search).has('sw') && new URLSearchParams(window.location.search).get('sw') === 'off') return true;
  return false;
}

async function unregisterAppWorkers(): Promise<void> {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(
      regs
        .filter((r) => {
          const url = r.active?.scriptURL || r.waiting?.scriptURL || r.installing?.scriptURL || '';
          return url.endsWith('/sw.js');
        })
        .map((r) => r.unregister()),
    );
  } catch { /* best effort */ }
}

export function registerServiceWorker(): void {
  if (typeof window === 'undefined') return;
  if (!('serviceWorker' in navigator)) return;
  // Never inside the native Capacitor shell: it loads the bundled dist/
  // directly (capacitor.config.ts webDir), not this page over the network —
  // a caching worker there would only risk fighting the native bundle.
  if (isNativePlatform()) return;
  if (isDisallowedContext()) { void unregisterAppWorkers(); return; }


  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').then((registration) => {
      // The worker of a newer deploy waits while pages of the old one are
      // open. This page has just opened with the new files, so the worker may
      // take over, unless another tab still needs the old ones (it looks).
      if (registration.active) registration.waiting?.postMessage('ACTIVATE_WHEN_ALONE');
    }).catch(() => {
      // Registration is a progressive enhancement — never block the app.
    });
  });
}

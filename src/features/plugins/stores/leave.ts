/**
 * The ways from the approve page back to the shop's own admin. Every address
 * is built from the callback the shop registered, which the server has checked
 * to be on the shop's own site.
 */
import type { StoreProvider } from './api';

/** Leaves the panel for the shop. */
export const leaveTo = (url: string): void => window.location.assign(url);

/**
 * The shop's page to go back to without an approval; null when there is none
 * to name. WordPress and WHMCS are sent to our plugin's own page. OpenCart's
 * admin has an address only the shop knows, so its callback is told why
 * nothing was approved: it says so there, with a button back to the module.
 */
export function backToShop(provider: StoreProvider, callback: string, state: string, reason: 'access_denied' | 'expired'): string | null {
  let url: URL;
  try {
    url = new URL(callback);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  if (provider === 'whmcs') {
    url.searchParams.delete('a');
    return url.toString();
  }
  if (provider === 'opencart') {
    url.searchParams.set('error', reason);
    url.searchParams.set('state', state);
    return url.toString();
  }
  const plugin = /^([a-z]+)_wc_pairing_callback$/.exec(url.searchParams.get('action') ?? '')?.[1];
  return new URL(plugin ? `admin.php?page=${plugin}-woocommerce` : './', url).toString();
}

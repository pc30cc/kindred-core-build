import { internationalProviderDomains } from './widgetBridge.js';

/** Server and worker always enforce the full list for both brands. */
export const bridgeProviderDomains = [...internationalProviderDomains, 'goftino.com', 'raychat.io', 'gapify.ai', 'mu.chat', 'webyar.ai'] as const;

export function isBridgeProviderSite(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.+$/, '');
    return bridgeProviderDomains.some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch { return false; }
}

export function assertBridgeTarget(value: string): void {
  if (isBridgeProviderSite(value)) throw new Error('provider_site_blocked');
}

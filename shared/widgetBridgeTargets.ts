/** Module-owned destination policy. Provider assets on customer sites remain allowed. */
export const bridgeProviderDomains = ['goftino.com', 'raychat.io', 'crisp.chat', 'gapify.ai', 'chatwoot.com', 'mu.chat', 'tawk.to', 'smartsupp.com', 'webyar.ai', 'respok.app',
  'livechat.com', 'livechatinc.com', 'text.com', 'tidio.com', 'tidio.co', 'jivochat.com', 'jivosite.com', 'jivo.ru', 'jivochat.de', 'jivochat.com.br', 'jivochat.es'] as const;

export function isBridgeProviderSite(value: string): boolean {
  try {
    const host = new URL(value).hostname.toLowerCase().replace(/\.+$/, '');
    return bridgeProviderDomains.some(domain => host === domain || host.endsWith(`.${domain}`));
  } catch { return false; }
}

export function assertBridgeTarget(value: string): void {
  if (isBridgeProviderSite(value)) throw new Error('provider_site_blocked');
}

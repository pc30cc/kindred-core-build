/**
 * Headless Chromium names itself "HeadlessChrome" in its user agent, and many
 * sites' firewalls answer that with a 403 or an empty page, so their chat
 * widget never loads (3dinga.com, 30rp.ir, 3dupstudio.net, 2026-12-18). The
 * worker names the Chrome it is, in the reduced form Chrome itself sends.
 */
export const bridgeUserAgent = (version: string, on: 'server' | 'mac' = 'server') =>
  `Mozilla/5.0 (${on === 'mac' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64'}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${version.split('.')[0] || '131'}.0.0.0 Safari/537.36`;

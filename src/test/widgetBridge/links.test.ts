import { describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { BRIDGE_LINK_TOKEN, bridgeLinkToken, isAutomatedLinkHit, openedLinkToken, trackBridgeLinks } from '../../../shared/widgetBridgeLinks';

const tokens = (...values: string[]) => { let i = 0; return () => values[i++]; };

describe('campaign link tracking', () => {
  it('makes 12-letter tokens, without the digits a Persian site would redraw', () => {
    for (let i = 0; i < 50; i++) expect(bridgeLinkToken(size => randomBytes(size))).toMatch(/^[A-Za-z]{12}$/);
    expect(bridgeLinkToken(size => new Uint8Array(size).fill(255).map((v, i) => i < 4 ? 255 : 1))).toBe('BBBBBBBBBBBB');
  });

  it('opens an older link whose digits a site showed in Persian or Arabic', () => {
    for (const shown of ['DsuohY۶s۳hDI', 'DsuohY٦s٣hDI', 'DsuohY6s3hDI']) {
      expect(openedLinkToken(shown)).toBe('DsuohY6s3hDI');
      expect(openedLinkToken(shown)).toMatch(BRIDGE_LINK_TOKEN);
    }
    expect(openedLinkToken('abc/۶')).not.toMatch(BRIDGE_LINK_TOKEN);
  });

  it('replaces each link with a tracked one and keeps trailing punctuation outside', () => {
    const out = trackBridgeLinks('سلام https://webyar.ai. ثبت‌نام: https://webyar.ai/signup?x=1، و دوباره https://webyar.ai', 'https://app.webyar.ai/', tokens('aaaaaaaaaaaa', 'bbbbbbbbbbbb'));
    expect(out.body).toBe('سلام https://app.webyar.ai/r/aaaaaaaaaaaa. ثبت‌نام: https://app.webyar.ai/r/bbbbbbbbbbbb، و دوباره https://app.webyar.ai/r/aaaaaaaaaaaa');
    expect(out.links).toEqual([{ token: 'aaaaaaaaaaaa', target: 'https://webyar.ai' }, { token: 'bbbbbbbbbbbb', target: 'https://webyar.ai/signup?x=1' }]);
  });

  it('leaves a message without links, or one that would grow too long, unchanged', () => {
    expect(trackBridgeLinks('no links here', 'https://app.webyar.ai', tokens('x'))).toEqual({ body: 'no links here', links: [] });
    const body = 'see https://a.co';
    expect(trackBridgeLinks(body, 'https://app.webyar.ai', tokens('aaaaaaaaaaaa'), 20)).toEqual({ body, links: [] });
  });

  it('does not wrap a link that is already tracked', () => {
    const body = 'https://app.webyar.ai/r/aaaaaaaaaaaa';
    expect(trackBridgeLinks(body, 'https://app.webyar.ai', tokens('bbbbbbbbbbbb')).links).toEqual([]);
  });

  it('keeps link previews and scripts apart from clicks', () => {
    const browser = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
    expect(isAutomatedLinkHit('GET', browser)).toBe(false);
    expect(isAutomatedLinkHit('HEAD', browser)).toBe(true);
    expect(isAutomatedLinkHit('GET', undefined)).toBe(true);
    expect(isAutomatedLinkHit('GET', 'TelegramBot (like TwitterBot)')).toBe(true);
    expect(isAutomatedLinkHit('GET', 'WhatsApp/2.23.20.0 A')).toBe(true);
    expect(isAutomatedLinkHit('GET', 'curl/8.5.0')).toBe(true);
  });
});

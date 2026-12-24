/** A domain as people read it (server/utils/shownHost.ts): Settings → Domains and the visitor's mail. */
import { describe, expect, it } from 'vitest';
import { shownHost } from '../../../server/utils/shownHost';

const ascii = (name: string) => new URL(`https://${name}`).hostname;

describe('shownHost', () => {
  it('writes a Persian domain in Persian letters', () => {
    expect(ascii('فروشگاه.ایران')).toMatch(/^xn--/);
    expect(shownHost(ascii('فروشگاه.ایران'))).toBe('فروشگاه.ایران');
    expect(shownHost(ascii('فروشگاه.com'))).toBe('فروشگاه.com');
  });
  it('leaves every other name as it is stored', () => {
    for (const host of ['shop.example', ascii('аpple.com'), ascii('bücher.example'), 'xn--.com', '']) expect(shownHost(host), host).toBe(host);
  });
});

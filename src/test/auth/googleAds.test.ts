/**
 * The signup measurement (src/lib/googleAds.ts): gtag.js runs a command only
 * when its dataLayer entry is an `arguments` object, as in Google's own
 * snippet; a plain array is something else to it and is passed over.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type AdsWindow = Window & { dataLayer?: ArrayLike<unknown>[]; gtag?: unknown };
const w = window as AdsWindow;
let cookie = '';

beforeEach(() => {
  vi.resetModules();
  delete w.dataLayer;
  delete w.gtag;
  cookie = '';
  vi.stubGlobal('location', new URL('https://app.webyar.ai/auth/signup'));
  vi.spyOn(document, 'cookie', 'get').mockImplementation(() => cookie);
  vi.spyOn(document, 'cookie', 'set').mockImplementation((v) => { cookie = v.split(';')[0]; });
  vi.spyOn(document.head, 'appendChild').mockImplementation((node) => node);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Google Ads commands', () => {
  it('every one of them, the signup conversion included, is queued as an arguments object', async () => {
    const { setAdsConsent, trackSuccessfulSignup } = await import('@/lib/googleAds');
    setAdsConsent('granted');
    expect(trackSuccessfulSignup('0123456789abcdef0123')).toBe(true);
    const queue = w.dataLayer ?? [];
    expect(queue.map((entry) => entry[0])).toEqual(expect.arrayContaining(['consent', 'js', 'set', 'config', 'event']));
    for (const entry of queue) expect(Object.prototype.toString.call(entry)).toBe('[object Arguments]');
    const conversion = Array.from(queue).find((entry) => entry[0] === 'event');
    expect(Array.from(conversion!)).toEqual(['event', 'conversion', expect.objectContaining({ transaction_id: '0123456789abcdef0123' })]);
  });
});

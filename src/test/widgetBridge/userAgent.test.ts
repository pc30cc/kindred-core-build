import { describe, expect, it } from 'vitest';
import { bridgeUserAgent } from '../../../worker/widget-bridge/userAgent';

describe('widget bridge user agent', () => {
  it('names the Chrome it is, never HeadlessChrome', () => {
    const ua = bridgeUserAgent('131.0.6778.33');
    expect(ua).toBe('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36');
    expect(ua).not.toMatch(/headless/i);
  });
});

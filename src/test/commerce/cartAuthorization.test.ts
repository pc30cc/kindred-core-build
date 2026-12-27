/**
 * The authorization of the store's cart (docs/visitor-widget/P4.md §5.2),
 * against the vector the two store plugins are tested with too: what the
 * server signs is what they accept.
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { cartAuthorizationFor, signCartAuthorization } from '../../../server/services/commerce/cartAuthorization.js';
import { SHOP_LIMITS, type CartAuthorizationPayload } from '../../../shared/widgetShop.js';

const vector = JSON.parse(readFileSync(resolve(process.cwd(), 'plugins/webyar-opencart/tests/fixtures/cart-authorization-vector.json'), 'utf8')) as {
  secret: string; prefix: string; clock_skew_seconds: number;
  valid: Array<{ name: string; payload: CartAuthorizationPayload; authorization: string }>;
  clock: Array<{ now: number; accepted: boolean }>;
  invalid: Array<{ name: string; authorization: string }>;
};
const payloadOf = (token: string) => JSON.parse(Buffer.from(token.split('.')[0], 'base64url').toString('utf8')) as CartAuthorizationPayload;
/** As a plugin checks one: two parts, the prefixed signature, then the clock. */
const accepts = (token: string, now?: number) => {
  const parts = token.split('.');
  if (parts.length !== 2 || createHmac('sha256', vector.secret).update(vector.prefix + parts[0]).digest('base64url') !== parts[1]) return false;
  const { iat, exp } = payloadOf(token);
  return now === undefined || (iat <= now + vector.clock_skew_seconds && now <= exp + vector.clock_skew_seconds);
};
const connection = { id: '66666666-7777-4888-8999-aaaaaaaaaaaa', installation_id: '11111111-2222-4333-8444-555555555555', approved_origin: 'https://shop.example', external_store_id: '3' };

describe('the authorization of the cart', () => {
  it.each(vector.valid)('is signed as the vector has it: $name', ({ payload, authorization }) => {
    expect(signCartAuthorization(payload, vector.secret)).toBe(authorization);
    expect(accepts(authorization)).toBe(true);
  });
  it('the vector’s clock and its refusals hold for the rule both plugins follow', () => {
    expect(vector.clock_skew_seconds).toBe(SHOP_LIMITS.cartClockSkewSeconds);
    for (const { now, accepted } of vector.clock) expect([now, accepts(vector.valid[0].authorization, now)]).toEqual([now, accepted]);
    for (const { name, authorization } of vector.invalid) expect([name, accepts(authorization)]).toEqual([name, false]);
  });
  it('is for two minutes, one product and one store, and never the same twice', () => {
    const now = 1_767_225_600_500;
    const [a, b] = [1, 2].map(() => cartAuthorizationFor({ ...connection, provider_type: 'opencart' }, '42', vector.secret, now));
    expect(accepts(a.authorization)).toBe(true);
    expect(payloadOf(a.authorization)).toEqual({
      v: 1, iid: connection.installation_id, cid: connection.id, st: '3', org: 'https://shop.example', pid: '42', iat: 1_767_225_600, exp: 1_767_225_720, n: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    expect(a.expires_at).toBe('2026-01-01T00:02:00.000Z');
    expect(a.authorization).not.toBe(b.authorization);
    expect(payloadOf(cartAuthorizationFor({ ...connection, provider_type: 'woocommerce' }, '42', vector.secret).authorization).st).toBe('');
  });
  it('nothing that is no product id is signed', () => {
    for (const id of ['0', '-1', '1e3', '42;', '']) expect(() => cartAuthorizationFor({ ...connection, provider_type: 'opencart' }, id, vector.secret)).toThrow();
  });
});

/**
 * The authorization a visitor's browser hands to the store's own plugin to
 * try the cart for ONE product (docs/visitor-widget/P4.md §5.2):
 *
 *   <b64url(payload)>.<b64url(HMAC-SHA256(secret, "shop-cart/1\n" + b64url(payload)))>
 *
 * signed with the installation's shared secret, which never leaves the server.
 * The prefix keeps it apart from a signed request (signing.ts), so neither can
 * stand for the other. It says which installation, store, origin and product,
 * and until when; never who the visitor is. What it allows is a try: price,
 * stock, session and CSRF are the store's to decide.
 *
 * The plugins read the same shape; the vector all three sides test against is
 * plugins/webyar-opencart/tests/fixtures/cart-authorization-vector.json.
 */
import { createHmac, randomBytes } from 'node:crypto';
import { SHOP_LIMITS, SHOP_PRODUCT_ID, type CartAuthorizationPayload } from '../../../shared/widgetShop.js';
import type { CommerceConnectionRow } from './gateway.js';

const PURPOSE = 'shop-cart/1\n';

/** The token of that payload. Pure: the vector is made of it. */
export function signCartAuthorization(payload: CartAuthorizationPayload, secret: string): string {
  const { v, iid, cid, st, org, pid, iat, exp, n } = payload;
  const body = Buffer.from(JSON.stringify({ v, iid, cid, st, org, pid, iat, exp, n }), 'utf8').toString('base64url');
  return `${body}.${createHmac('sha256', secret).update(PURPOSE + body).digest('base64url')}`;
}

/** An authorization for that product at that store, from now on. */
export function cartAuthorizationFor(
  connection: Pick<CommerceConnectionRow, 'id' | 'installation_id' | 'provider_type' | 'approved_origin' | 'external_store_id'>,
  productId: string,
  secret: string,
  now = Date.now(),
): { authorization: string; expires_at: string } {
  if (!SHOP_PRODUCT_ID.test(productId)) throw new Error('cart authorization: no product id');
  const iat = Math.floor(now / 1000);
  const exp = iat + SHOP_LIMITS.authorizationSeconds;
  const authorization = signCartAuthorization({
    v: 1,
    iid: connection.installation_id,
    cid: connection.id,
    st: connection.provider_type === 'opencart' ? String(connection.external_store_id ?? '0') : '',
    org: new URL(connection.approved_origin).origin,
    pid: productId,
    iat,
    exp,
    n: randomBytes(16).toString('hex'),
  }, secret);
  return { authorization, expires_at: new Date(exp * 1000).toISOString() };
}

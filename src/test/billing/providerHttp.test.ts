// @vitest-environment node
/**
 * The transport rules every payment gateway call keeps
 * (server/services/billing/providers/providerHttp.ts, documented in
 * docs/billing/GATEWAY_GO_LIVE.md "Timeouts"):
 *
 *   - the deadline covers the whole answer: a gateway that sends its headers
 *     and then stops fails as one that never answered does;
 *   - an answer read in time stays read: the deadline passing later changes nothing;
 *   - an answer that is not JSON names the gateway and the HTTP status, and
 *     so do Paddle, Stripe, PayPal and Lemon Squeezy where they show it.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { providerFetch, readProviderJson } from '../../../server/services/billing/providers/providerHttp.js';
import { paddleProvider } from '../../../server/services/billing/providers/paddle.js';
import { stripeProvider } from '../../../server/services/billing/providers/stripe.js';
import { paypalProvider } from '../../../server/services/billing/providers/paypal.js';
import { lemonSqueezyProvider } from '../../../server/services/billing/providers/lemonsqueezy.js';
import type { BillingProviderConfig, CheckoutRequest } from '../../../server/services/billing/types.js';

describe('providerFetch', () => {
  let server: http.Server;
  let base = '';
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      if (req.url === '/silent') return;
      res.writeHead(200, { 'content-type': 'application/json' });
      if (req.url === '/stalled') {
        res.write('{"half":');
        return;
      }
      res.end('{"ok":true}');
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    server.closeAllConnections();
    server.close();
  });

  it('gives up on a gateway that does not answer', async () => {
    await expect(providerFetch('Acme', `${base}/silent`, {}, 100)).rejects.toThrow('Acme gateway unreachable: no answer within 0 s');
  });

  it('gives up on one that sends its headers and then stops', async () => {
    const res = await providerFetch('Acme', `${base}/stalled`, {}, 1000);
    expect(res.status).toBe(200);
    await expect(readProviderJson('Acme', res, 'create payment')).rejects.toThrow('Acme gateway unreachable: no answer within 1 s');
  });

  it('an answer read in time is not touched when the deadline passes', async () => {
    const unhandled = vi.fn();
    process.on('unhandledRejection', unhandled);
    try {
      const res = await providerFetch('Acme', `${base}/ok`, {}, 1000);
      expect(await readProviderJson('Acme', res, 'create payment')).toEqual({ ok: true });
      // Its body is not needed: also left alone.
      expect((await providerFetch('Acme', `${base}/ok`, {}, 1000)).ok).toBe(true);
      await new Promise((resolve) => setTimeout(resolve, 1200));
      expect(unhandled).not.toHaveBeenCalled();
    } finally {
      process.off('unhandledRejection', unhandled);
    }
  });
});

describe('an HTML error page from a gateway', () => {
  const PAGE = '<html><head><title>502 Bad Gateway</title></head></html>';
  const paddle: BillingProviderConfig = { provider: 'paddle', api_key: 'pdl_live_apikey_x', client_token: 'live_x' };
  const stripe: BillingProviderConfig = { provider: 'stripe', secret_key: 'sk_live_x', webhook_secret: 'whsec_x' };
  const paypal: BillingProviderConfig = { provider: 'paypal', client_id: 'html-page', client_secret: 's', webhook_id: 'w' };
  const lemon: BillingProviderConfig = { provider: 'lemon_squeezy', api_key: 'k', store_id: '1', variant_id: '2', webhook_secret: 's' };
  const checkout: CheckoutRequest = {
    workspaceId: 'ws-1', planId: 'plan-1', interval: 'monthly', currency: 'USD', intentId: 'pay-1',
    callbackUrl: 'https://app.test.localhost/billing', metadata: { amount: '2900' },
  };
  function answer(status: number, body: string) {
    const fn = vi.fn(async (_url: string, _init?: RequestInit) => new Response(body, { status }));
    vi.stubGlobal('fetch', fn);
    return fn;
  }
  afterEach(() => vi.unstubAllGlobals());

  it.each([
    ['Paddle', () => paddleProvider.createCheckoutSession(paddle, checkout)],
    ['Stripe', () => stripeProvider.createCheckoutSession(stripe, checkout)],
    ['PayPal', () => paypalProvider.createCheckoutSession(paypal, checkout)],
    ['Lemon Squeezy', () => lemonSqueezyProvider.createCheckoutSession(lemon, checkout)],
  ])('%s: the checkout fails naming the gateway and the status, and the call had a deadline', async (gateway, create) => {
    const fn = answer(502, PAGE);
    await expect(create()).rejects.toThrow(new RegExp(`^${gateway} gateway unreachable: .* returned a non-JSON response \\(HTTP 502\\)`));
    expect(fn.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });

  it.each([
    ['Paddle', () => paddleProvider.testConnection(paddle)],
    ['PayPal', () => paypalProvider.testConnection(paypal)],
    ['Lemon Squeezy', () => lemonSqueezyProvider.testConnection(lemon)],
  ])('%s: the Test button says so too', async (gateway, test) => {
    answer(502, PAGE);
    expect(await test()).toMatchObject({ success: false, error: expect.stringMatching(new RegExp(`^${gateway} gateway unreachable: .*HTTP 502`)) });
  });

  it.each([
    ['Paddle', () => paddleProvider.testConnection(paddle)],
    ['Lemon Squeezy', () => lemonSqueezyProvider.testConnection(lemon)],
  ])('%s: an error status with no body is not a working connection', async (gateway, test) => {
    answer(503, '');
    expect(await test()).toMatchObject({ success: false, error: expect.stringMatching(new RegExp(`^${gateway} gateway unreachable: .*HTTP 503`)) });
  });

  it('Paddle: a customer who comes back while Paddle answers so may still be settled later', async () => {
    const fn = answer(502, PAGE);
    expect(await paddleProvider.verifyPayment!(paddle, { _ptxn: 'txn_1' })).toEqual({ verified: false, providerRef: 'txn_1', status: 'pending' });
    expect(fn.mock.calls[0][1]?.signal).toBeInstanceOf(AbortSignal);
  });
});

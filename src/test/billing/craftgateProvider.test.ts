import { describe, it, expect, vi, afterEach } from 'vitest';
import crypto from 'crypto';
import { craftgateProvider } from '../../../server/services/billing/providers/craftgate.js';
import type { BillingProviderConfig, CheckoutRequest } from '../../../server/services/billing/types.js';

const MOCK_API_KEY = 'mock-api-key-not-real';
const MOCK_SECRET = 'mock-secret-key-not-real';

const config: BillingProviderConfig = {
  provider: 'craftgate',
  sandbox: true,
  api_key: MOCK_API_KEY,
  secret_key: MOCK_SECRET,
};

const req: CheckoutRequest = {
  workspaceId: 'ws-1',
  planId: 'plan-pro',
  interval: 'monthly',
  currency: 'TRY',
  callbackUrl: 'https://app.test.localhost/callback',
  description: 'Brand: Plan renewal',
  customerEmail: 'buyer@test.localhost',
  customerName: 'Test Buyer',
  metadata: { amount: '14990' },
};

function mockFetch(status: number, body: unknown) {
  const fn = vi.fn(async () => ({
    status,
    ok: status >= 200 && status < 300,
    json: async () => body,
    text: async () => JSON.stringify(body),
  }));
  vi.stubGlobal('fetch', fn);
  return fn;
}

function lastRequest(fn: ReturnType<typeof mockFetch>) {
  const call = fn.mock.calls[0] as unknown as [string, { method?: string; headers: Record<string, string>; body?: string }];
  return { url: call[0], init: call[1] };
}

afterEach(() => vi.unstubAllGlobals());

describe('craftgate createCheckoutSession', () => {
  it('parses a valid success envelope and preserves the request payload', async () => {
    const fetchMock = mockFetch(200, { data: { pageUrl: 'https://sandbox-cpg.craftgate.io/p/abc', token: 'tok-abc' } });
    const result = await craftgateProvider.createCheckoutSession(config, req);

    expect(result.paymentUrl).toBe('https://sandbox-cpg.craftgate.io/p/abc');
    expect(result.sessionId).toBe('tok-abc');

    const { url, init } = lastRequest(fetchMock);
    expect(url).toBe('https://sandbox-api.craftgate.io/payment/v1/checkout-payments/init');
    expect(init.method).toBe('POST');
    expect(init.headers['x-api-key']).toBe(MOCK_API_KEY);
    // As craftgate-node-client signs: auth version '1', and
    // base64(SHA-256(fullUrl + apiKey + secretKey + randomKey + body)).
    expect(init.headers['x-auth-version']).toBe('1');
    const expected = crypto.createHash('sha256')
      .update(`${url}${MOCK_API_KEY}${MOCK_SECRET}${init.headers['x-rnd-key']}${init.body}`)
      .digest('base64');
    expect(init.headers['x-signature']).toBe(expected);

    const payload = JSON.parse(init.body as string);
    expect(payload.price).toBe(149.9);
    expect(payload.paidPrice).toBe(149.9);
    expect(payload.currency).toBe('TRY');
    // Craftgate's PaymentGroup is PRODUCT or LISTING_OR_SUBSCRIPTION.
    expect(payload.paymentGroup).toBe('LISTING_OR_SUBSCRIPTION');
    expect(payload.callbackUrl).toBe('https://app.test.localhost/callback');
    expect(payload.conversationId).toMatch(/^ws-1_\d+$/);
    expect(payload.items).toEqual([{ name: 'Brand: Plan renewal', price: 149.9 }]);
  });

  it.each([['USD'], ['EUR'], ['gbp']])('charges a %s price in that currency (it was always sent as TRY)', async (currency) => {
    const fetchMock = mockFetch(200, { data: { pageUrl: 'https://p', token: 't' } });
    await craftgateProvider.createCheckoutSession(config, { ...req, currency, metadata: { amount: '2900' } });
    const payload = JSON.parse(lastRequest(fetchMock).init.body as string);
    expect(payload.currency).toBe(currency.toUpperCase());
    expect(payload.price).toBe(29);
  });

  it('refuses a currency Craftgate cannot charge instead of relabelling it', async () => {
    const fetchMock = mockFetch(200, { data: { pageUrl: 'https://p', token: 't' } });
    await expect(craftgateProvider.createCheckoutSession(config, { ...req, currency: 'IRR' })).rejects.toThrow(
      /Craftgate cannot charge IRR/,
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('throws the provider error description on a valid error envelope', async () => {
    mockFetch(400, { errors: { errorCode: '1001', errorDescription: 'Invalid price', errorGroup: 'VALIDATION' } });
    await expect(craftgateProvider.createCheckoutSession(config, req)).rejects.toThrow('Invalid price');
  });

  it('falls back to the generic failure message when the error envelope has no description', async () => {
    mockFetch(400, { errors: { errorGroup: 'VALIDATION' } });
    await expect(craftgateProvider.createCheckoutSession(config, req)).rejects.toThrow('Craftgate checkout failed');
  });

  it.each([
    ['null body', null],
    ['missing data', {}],
    ['missing token', { data: { pageUrl: 'https://sandbox-cpg.craftgate.io/p/abc' } }],
    ['missing pageUrl', { data: { token: 'tok-abc' } }],
    ['wrong pageUrl type', { data: { pageUrl: 123, token: 'tok-abc' } }],
    ['empty token', { data: { pageUrl: 'https://x.test', token: '' } }],
  ])('rejects malformed success response: %s', async (_label, body) => {
    mockFetch(200, body);
    await expect(craftgateProvider.createCheckoutSession(config, req)).rejects.toThrow('Craftgate checkout failed');
  });

  it('does not leak credentials or the request body in the thrown error', async () => {
    mockFetch(200, { data: {} });
    await expect(craftgateProvider.createCheckoutSession(config, req)).rejects.toSatisfy((e: Error) => {
      return !e.message.includes(MOCK_API_KEY)
        && !e.message.includes(MOCK_SECRET)
        && !e.message.includes('buyer@test.localhost')
        && !e.message.includes('callbackUrl');
    });
  });
});

describe('craftgate refundPayment', () => {
  it('reports success and the refund id from a valid envelope', async () => {
    mockFetch(200, { data: { id: 987654 } });
    const result = await craftgateProvider.refundPayment?.(config, '123456', 5000);
    expect(result).toEqual({ success: true, refundId: '987654' });
  });

  it('reports failure when the body carries an error envelope', async () => {
    mockFetch(400, { errors: { errorCode: '2001', errorDescription: 'Refund not allowed' } });
    const result = await craftgateProvider.refundPayment?.(config, '123456');
    expect(result?.success).toBe(false);
  });

  it('does not invent a refund id for a malformed body', async () => {
    mockFetch(200, { data: { id: {} } });
    const result = await craftgateProvider.refundPayment?.(config, '123456');
    expect(result).toEqual({ success: true, refundId: undefined });
  });
});

describe('craftgate testConnection', () => {
  it('succeeds on a valid, signed installments lookup', async () => {
    const fetchMock = mockFetch(200, { data: { items: [] } });
    const result = await craftgateProvider.testConnection?.(config);
    expect(result?.success).toBe(true);
    const { url, init } = lastRequest(fetchMock);
    expect(url).toBe('https://sandbox-api.craftgate.io/installment/v1/installments?binNumber=487074&price=100');
    const expected = crypto.createHash('sha256').update(`${url}${MOCK_API_KEY}${MOCK_SECRET}${init.headers['x-rnd-key']}`).digest('base64');
    expect(init.headers['x-signature']).toBe(expected);
  });

  it('checks the settings first, without calling Craftgate', async () => {
    const fetchMock = mockFetch(200, {});
    expect((await craftgateProvider.testConnection({ provider: 'craftgate', api_key: 'k' }))?.error).toBe('Craftgate: Secret Key is empty.');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails on a NOT_AUTHENTICATED error group', async () => {
    mockFetch(401, { errors: { errorGroup: 'NOT_AUTHENTICATED', errorDescription: 'bad key' } });
    const result = await craftgateProvider.testConnection?.(config);
    expect(result?.success).toBe(false);
    expect(result?.error).toBe('Craftgate: bad key');
  });

  it('fails without leaking credentials when the request throws', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('network down'); }));
    const result = await craftgateProvider.testConnection?.(config);
    expect(result?.success).toBe(false);
    expect(result?.error).not.toContain(MOCK_SECRET);
  });
});

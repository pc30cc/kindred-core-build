import type { BillingProviderHandler, BillingProviderConfig, CheckoutRequest, CheckoutResult, WebhookEvent } from '../types.js';
import { majorToMinor, minorToMajorString, normalizeCurrencyCode, requireSupportedCurrency } from './minorAmount.js';
import { checkoutTitle, isSettingOn, missingSettings, providerFetch, readProviderJson, settingText } from './providerHttp.js';
import crypto from 'crypto';

// ── Local, iyzico-scoped JSON readers (Create + testConnection only) ──
/** Narrows the response envelope. Nullish bodies keep the previous TypeError behaviour. */
function asIyzicoRecord(value: unknown): Record<string, unknown> | null {
  if (value === null || value === undefined) {
    throw new TypeError(`Cannot read properties of ${String(value)} (reading 'status')`);
  }
  if (typeof value !== 'object' || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** `status` only when it is a string; no casing or trimming changes. */
function readIyzicoStatus(body: unknown): string | undefined {
  const status = asIyzicoRecord(body)?.status;
  return typeof status === 'string' ? status : undefined;
}

/** `errorMessage` only when it is a non-empty string. */
function readIyzicoErrorMessage(body: unknown): string | undefined {
  const message = asIyzicoRecord(body)?.errorMessage;
  return typeof message === 'string' && message.length > 0 ? message : undefined;
}

/** `paymentPageUrl` only when it is a non-empty string. */
function readIyzicoCheckoutUrl(body: unknown): string | undefined {
  const url = asIyzicoRecord(body)?.paymentPageUrl;
  return typeof url === 'string' && url.length > 0 ? url : undefined;
}

/** `token` only when it is a non-empty string. */
function readIyzicoToken(body: unknown): string | undefined {
  const token = asIyzicoRecord(body)?.token;
  return typeof token === 'string' && token.length > 0 ? token : undefined;
}

/** `errorCode` only when it is a string, matching the existing `'1000'` comparison. */
function readIyzicoErrorCode(body: unknown): string | undefined {
  const code = asIyzicoRecord(body)?.errorCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * Refund only: `paymentTransactionId` as the `refundId?: string` the interface declares.
 * Strings pass through unchanged (including empty, preserving prior runtime); a finite
 * number becomes the string of that same number; anything else is `undefined`.
 */
function readIyzicoRefundTransactionId(body: unknown): string | undefined {
  const id = asIyzicoRecord(body)?.paymentTransactionId;
  if (typeof id === 'string') return id;
  if (typeof id === 'number' && Number.isFinite(id)) return `${id}`;
  return undefined;
}

const baseUrl = (config: BillingProviderConfig) =>
  isSettingOn(config.sandbox) ? 'https://sandbox-api.iyzipay.com' : (settingText(config.base_url) || 'https://api.iyzipay.com');

/**
 * iyzico's IYZWSv2 authorization (as its official iyzipay-node client signs):
 * HMAC-SHA256(secret, randomKey + uriPath + body) in hex, then
 * base64("apiKey:<key>&randomKey:<rnd>&signature:<hex>"). The earlier
 * "IYZWS <key>:<base64 hmac>" header matched neither IYZWS v1 nor v2, so
 * every call was refused as unauthenticated.
 */
export function iyzicoAuth(config: BillingProviderConfig, uri: string, body: string, randomKey: string = `${Date.now()}${crypto.randomBytes(4).toString('hex')}`): Record<string, string> {
  const apiKey = settingText(config.api_key);
  const signature = crypto.createHmac('sha256', settingText(config.secret_key)).update(randomKey + uri + body).digest('hex');
  const auth = Buffer.from(`apiKey:${apiKey}&randomKey:${randomKey}&signature:${signature}`).toString('base64');
  return {
    'Authorization': `IYZWSv2 ${auth}`,
    'x-iyzi-rnd': randomKey,
    'Content-Type': 'application/json',
  };
}

/** What stops iyzico from taking a payment with these settings, or null. */
export function iyzicoSettingsProblem(config: BillingProviderConfig | null | undefined): string | null {
  return missingSettings('iyzico', config, [['api_key', 'API Anahtarı (API key)'], ['secret_key', 'Gizli Anahtar (secret key)']]);
}

/** Test Modu on (read strictly): sandbox-api.iyzipay.com. */
export function iyzicoTestMode(config: BillingProviderConfig | null | undefined): boolean {
  return isSettingOn(config?.sandbox);
}

/** Currencies iyzico's checkout form charges (its API also lists IRR/NOK/RUB/CHF, never priced here). */
export const IYZICO_CURRENCIES = ['TRY', 'USD', 'EUR', 'GBP'] as const;

export const iyzicoProvider: BillingProviderHandler = {
  name: 'iyzico',
  capabilities: {
    subscriptions: true, oneTimePayments: true, customerPortal: false,
    refunds: true, webhooks: true, multiCurrency: true, trialSupport: false,
  },
  supportedCurrencies: IYZICO_CURRENCIES,
  fallbackCurrency: 'TRY',

  async createCheckoutSession(config: BillingProviderConfig, req: CheckoutRequest): Promise<CheckoutResult> {
    // The amount is priced in `req.currency`; it is sent under that code only.
    const currency = requireSupportedCurrency('iyzico', req.currency, IYZICO_CURRENCIES);
    // `metadata.amount` is in minor units (kuruş / cents); this API takes a decimal amount.
    const amount = minorToMajorString(req.metadata?.amount);
    const body = JSON.stringify({
      locale: 'tr',
      conversationId: `${req.workspaceId}_${Date.now()}`,
      price: amount,
      paidPrice: amount,
      currency,
      basketId: `${req.workspaceId}_${req.planId}`,
      paymentGroup: 'SUBSCRIPTION',
      callbackUrl: req.callbackUrl,
      enabledInstallments: [1, 2, 3, 6, 9],
      buyer: {
        id: req.workspaceId,
        name: req.customerName || 'User',
        surname: 'User',
        email: req.customerEmail || 'user@example.com',
        identityNumber: '11111111111',
        registrationAddress: 'Istanbul, Turkey',
        city: 'Istanbul',
        country: 'Turkey',
        ip: '127.0.0.1',
      },
      shippingAddress: { contactName: 'User', city: 'Istanbul', country: 'Turkey', address: 'Istanbul' },
      billingAddress: { contactName: 'User', city: 'Istanbul', country: 'Turkey', address: 'Istanbul' },
      basketItems: [{
        id: req.planId,
        name: checkoutTitle(req),
        category1: 'Subscription',
        itemType: 'VIRTUAL',
        price: amount,
      }],
    });

    const res = await providerFetch('iyzico', `${baseUrl(config)}/payment/iyzipos/checkoutform/initialize/auth/ecom`, {
      method: 'POST',
      headers: iyzicoAuth(config, '/payment/iyzipos/checkoutform/initialize/auth/ecom', body),
      body,
    });
    const data = await readProviderJson('iyzico', res, 'create checkout');
    if (readIyzicoStatus(data) !== 'success') throw new Error(readIyzicoErrorMessage(data) || 'iyzico checkout failed');
    const paymentUrl = readIyzicoCheckoutUrl(data);
    const token = readIyzicoToken(data);
    if (!paymentUrl) throw new Error('iyzico checkout failed: missing paymentPageUrl');
    if (!token) throw new Error('iyzico checkout failed: missing token');
    return { paymentUrl, sessionId: token };
  },

  async verifyWebhook(_config: BillingProviderConfig, _headers: Record<string, string>, body: string): Promise<WebhookEvent | null> {
    const data = JSON.parse(body);
    if (data.status === 'SUCCESS' || data.paymentStatus === 'SUCCESS') {
      return {
        type: 'payment_succeeded',
        providerEventId: data.paymentId || data.token,
        providerPaymentId: data.paymentId,
        amount: majorToMinor(data.paidPrice) ?? 0,
        currency: normalizeCurrencyCode(data.currency) || 'TRY',
        raw: data,
      };
    }
    return null;
  },

  /** `currency` must be the payment's own; iyzico refuses a mismatch. Default TRY. */
  async refundPayment(config: BillingProviderConfig, paymentId: string, amount?: number, currency?: string) {
    const body = JSON.stringify({
      locale: 'tr',
      paymentTransactionId: paymentId,
      price: amount ? (amount / 100).toFixed(2) : '0',
      currency: normalizeCurrencyCode(currency) || 'TRY',
      ip: '127.0.0.1',
    });
    const res = await providerFetch('iyzico', `${baseUrl(config)}/payment/refund`, {
      method: 'POST',
      headers: iyzicoAuth(config, '/payment/refund', body),
      body,
    });
    const data = await readProviderJson('iyzico', res, 'refund payment');
    return { success: readIyzicoStatus(data) === 'success', refundId: readIyzicoRefundTransactionId(data) };
  },

  /** A signed BIN lookup: success only when iyzico accepts the signature (status "success"). */
  async testConnection(config: BillingProviderConfig) {
    const start = Date.now();
    const problem = iyzicoSettingsProblem(config);
    if (problem) return { success: false, latencyMs: 0, error: problem };
    try {
      const path = '/payment/bin/check';
      const body = JSON.stringify({ locale: 'en', conversationId: 'connection-test', binNumber: '554960' });
      const res = await providerFetch('iyzico', `${baseUrl(config)}${path}`, {
        method: 'POST',
        headers: iyzicoAuth(config, path, body),
        body,
      });
      const data = await readProviderJson('iyzico', res, 'test connection');
      if (readIyzicoStatus(data) === 'success') return { success: true, latencyMs: Date.now() - start };
      const code = readIyzicoErrorCode(data);
      return {
        success: false,
        latencyMs: Date.now() - start,
        error: `iyzico${code ? ` ${code}` : ''}: ${readIyzicoErrorMessage(data) || (code === '1000' ? 'invalid credentials' : 'request refused')}`,
      };
    } catch (e: unknown) {
      return { success: false, latencyMs: Date.now() - start, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

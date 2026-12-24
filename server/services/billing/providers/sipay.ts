import type { BillingProviderHandler, BillingProviderConfig, CheckoutRequest, CheckoutResult, WebhookEvent } from '../types.js';
import { majorToMinor, minorToMajorString, normalizeCurrencyCode, requireSupportedCurrency } from './minorAmount.js';
import { checkoutTitle, missingSettings, providerFetch, readProviderJson, settingText } from './providerHttp.js';
import crypto from 'crypto';

// ─── Local response parsers (checkout/create path only) ───────────
function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

/** Preserves the previous truthiness check on `data.success`. */
function readSipaySuccess(body: unknown): boolean {
  const record = asRecord(body);
  if (record === null) return false;
  return Boolean(record.success);
}

/** Error message from `data.message`, only when it is a string. */
function readSipayError(body: unknown): string | null {
  const record = asRecord(body);
  if (record === null) return null;
  return typeof record.message === 'string' && record.message.length > 0 ? record.message : null;
}

/** Payment URL, preserving the existing `paymentUrl || url_3d` precedence. */
function readSipayCheckoutUrl(body: unknown): string | null {
  const record = asRecord(body);
  if (record === null) return null;
  if (typeof record.paymentUrl === 'string' && record.paymentUrl.length > 0) return record.paymentUrl;
  if (typeof record.url_3d === 'string' && record.url_3d.length > 0) return record.url_3d;
  return null;
}

// ─── Local response parsers (refund path only) ────────────────────
/** Raw `data.status_code` for refunds; compared strictly against '100' as before. */
function readSipayRefundStatusCode(body: unknown): string | number | undefined {
  const record = asRecord(body);
  if (record === null) return undefined;
  const value = record.status_code;
  if (typeof value === 'string' || typeof value === 'number') return value;
  return undefined;
}

/** `data.refund_id`, narrowed to the declared `string | undefined` return shape. */
function readSipayRefundId(body: unknown): string | undefined {
  const record = asRecord(body);
  if (record === null) return undefined;
  const value = record.refund_id;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return `${value}`;
  return undefined;
}

/** Currencies Sipay charges (`currency_code`). */
export const SIPAY_CURRENCIES = ['TRY', 'USD', 'EUR'] as const;

/** What stops Sipay from taking a payment with these settings, or null. */
export function sipaySettingsProblem(config: BillingProviderConfig | null | undefined): string | null {
  return missingSettings('Sipay', config, [['merchant_key', 'Merchant Key'], ['app_key', 'App Key'], ['app_secret', 'App Secret']]);
}

export const sipayProvider: BillingProviderHandler = {
  name: 'sipay',
  capabilities: {
    subscriptions: false, oneTimePayments: true, customerPortal: false,
    refunds: true, webhooks: true, multiCurrency: true, trialSupport: false,
  },
  supportedCurrencies: SIPAY_CURRENCIES,
  fallbackCurrency: 'TRY',

  async createCheckoutSession(config: BillingProviderConfig, req: CheckoutRequest): Promise<CheckoutResult> {
    // The amount is priced in `req.currency`; it is sent under that code only.
    const currency = requireSupportedCurrency('Sipay', req.currency, SIPAY_CURRENCIES);
    // `metadata.amount` is in minor units (kuruş / cents); this API takes a decimal amount.
    const amount = minorToMajorString(req.metadata?.amount);
    const orderId = `${req.workspaceId}_${Date.now()}`;
    const hashKey = crypto.createHmac('sha256', config.app_secret as string)
      .update(`${config.merchant_key}${amount}${currency}${orderId}`)
      .digest('base64');

    const res = await providerFetch('Sipay', 'https://app.sipay.com.tr/ccpayment/api/paySmart3D', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchant_key: config.merchant_key,
        app_key: config.app_key,
        hash_key: hashKey,
        invoice_id: orderId,
        total: amount,
        // Sipay's field is `currency_code`; `currency` was never read by it.
        currency_code: currency,
        return_url: req.callbackUrl,
        cancel_url: req.callbackUrl,
        bill_email: req.customerEmail,
        bill_fname: req.customerName || 'User',
        bill_lname: 'User',
        items: JSON.stringify([{ name: checkoutTitle(req), price: amount, quantity: 1 }]),
      }),
    });
    const data = await readProviderJson('Sipay', res, 'create checkout');
    if (data === null || data === undefined) {
      throw new TypeError("Cannot read properties of null (reading 'success')");
    }
    if (!readSipaySuccess(data)) throw new Error(readSipayError(data) || 'Sipay checkout failed');
    const paymentUrl = readSipayCheckoutUrl(data);
    if (paymentUrl === null) throw new Error('Sipay checkout failed');
    return { paymentUrl, sessionId: orderId };
  },

  async verifyWebhook(_config: BillingProviderConfig, _headers: Record<string, string>, body: string): Promise<WebhookEvent | null> {
    const data = JSON.parse(body);
    if (data.status_code === '100' || data.status === 'success') {
      return {
        type: 'payment_succeeded',
        providerEventId: data.invoice_id || data.order_id,
        providerPaymentId: data.invoice_id,
        amount: majorToMinor(data.total) ?? 0,
        currency: normalizeCurrencyCode(data.currency_code) || 'TRY',
        raw: data,
      };
    }
    return null;
  },

  async refundPayment(config: BillingProviderConfig, paymentId: string, amount?: number) {
    const hashKey = crypto.createHmac('sha256', config.app_secret as string)
      .update(`${config.merchant_key}${paymentId}`)
      .digest('base64');
    const res = await providerFetch('Sipay', 'https://app.sipay.com.tr/ccpayment/api/refund', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        merchant_key: config.merchant_key,
        hash_key: hashKey,
        invoice_id: paymentId,
        refund_amount: amount ? (amount / 100).toFixed(2) : undefined,
      }),
    });
    const data = await readProviderJson('Sipay', res, 'refund payment');
    if (data === null || data === undefined) {
      throw new TypeError("Cannot read properties of null (reading 'status_code')");
    }
    return { success: readSipayRefundStatusCode(data) === '100', refundId: readSipayRefundId(data) };
  },

  /** Asks Sipay for an API token with the app key and secret: success only when Sipay issues one (status_code 100). */
  async testConnection(config: BillingProviderConfig) {
    const start = Date.now();
    const problem = sipaySettingsProblem(config);
    if (problem) return { success: false, latencyMs: 0, error: problem };
    try {
      const res = await providerFetch('Sipay', 'https://app.sipay.com.tr/ccpayment/api/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
        body: JSON.stringify({ app_id: settingText(config.app_key), app_secret: settingText(config.app_secret) }),
      });
      const data: unknown = await res.json().catch(() => null);
      const code = readSipayRefundStatusCode(data);
      if (String(code) === '100') return { success: true, latencyMs: Date.now() - start };
      return { success: false, latencyMs: Date.now() - start, error: `Sipay${code !== undefined ? ` ${code}` : ` HTTP ${res.status}`}: ${readSipayError(data) || 'token refused'}` };
    } catch (e: unknown) {
      return { success: false, latencyMs: Date.now() - start, error: e instanceof Error ? e.message : String(e) };
    }
  },
};

/**
 * Why a reply did not reach the customer: the codes the Channels Worker and
 * the providers' receipts leave on a message, as the kinds a screen words.
 */
import { describe, expect, it } from 'vitest';
import { deliveryFailureReason } from '../../../shared/channels/deliveryFailure';
import en from '../../i18n/locales/en';
import fa from '../../i18n/locales/fa';
import tr from '../../i18n/locales/tr';

const failed = (code?: string) => deliveryFailureReason({ channel_delivery: 'failed', ...(code ? { channel_delivery_error: code } : {}) });

describe('deliveryFailureReason', () => {
  it('names nothing for a reply that is on its way, or that went out', () => {
    expect(deliveryFailureReason(null)).toBeNull();
    expect(deliveryFailureReason({})).toBeNull();
    for (const state of ['sent', 'delivered', 'read']) expect(deliveryFailureReason({ channel_delivery: state })).toBeNull();
  });

  it.each([
    ['telegram_disconnected', 'disconnected'],
    ['whatsapp_401', 'disconnected'],
    ['telegram_403', 'blocked'],
    ['bale_403', 'blocked'],
    ['instagram_blocked', 'blocked'],
    ['131047', 'window'],
    ['instagram_window_closed', 'window'],
    ['131053', 'file'],
    ['telegram_file', 'file'],
    // A permission the app itself lacks is not the customer's doing.
    ['instagram_403', 'other'],
    ['telegram_retries_exhausted', 'other'],
    ['131026', 'other'],
  ])('%s is %s', (code, reason) => {
    expect(failed(code)).toBe(reason);
  });

  it('a failure without a code still says it was not delivered', () => {
    expect(failed()).toBe('other');
  });

  it('every kind has its words in the three languages', () => {
    for (const locale of [en, fa, tr]) {
      const words = (locale as unknown as { inbox: { notDelivered: Record<string, string> } }).inbox.notDelivered;
      expect(Object.keys(words).sort()).toEqual(['blocked', 'disconnected', 'file', 'other', 'window']);
    }
  });
});

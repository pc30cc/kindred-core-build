/** The words of shopping in the chat (src/i18n/widgetShop.ts), in the panel's language. */
import type { TranslationKey, useTranslation } from '@/i18n';
import { widgetShopEn } from '@/i18n/widgetShop';
import { toPersianDigits } from '@/lib/persian-digits';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { couponErrorCode } from './api';

export type Translate = ReturnType<typeof useTranslation>['t'];
export type ShopWords = (key: string, params?: Record<string, string | number>) => string;

/** Numbers in the panel's digits: attributes and select options are not converted by the Persian digits layer. */
export const shopWords = (t: Translate, locale: string): ShopWords => (key, params) =>
  t(`widgetShop.${key}` as TranslationKey, params && Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, typeof value === 'number' && locale === 'fa' ? toPersianDigits(String(value)) : value]),
  ));

const hasWords = (code: string) => code !== 'title' && code !== 'generic' && Object.prototype.hasOwnProperty.call(widgetShopEn.errors, code);

/** A refusal these words are about, not one any reply can get. */
export const isCouponError = (err: unknown): boolean => hasWords(couponErrorCode(err));

export function couponErrorWords(t: Translate, w: ShopWords, err: unknown): string {
  const code = couponErrorCode(err);
  return hasWords(code) ? w(`errors.${code}`) : settingsErrorMessage(err, t, w('errors.generic'));
}

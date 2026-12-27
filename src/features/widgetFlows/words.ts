/** The words of the guided flows' screens, in the panel's language. */
import type { TranslationKey, useTranslation } from '@/i18n';
import { widgetFlowsEn } from '@/i18n/widgetFlows';
import { toPersianDigits } from '@/lib/persian-digits';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { flowErrorCode, type FlowProblem } from '@/lib/widget-flows-api';

export type Translate = ReturnType<typeof useTranslation>['t'];
type Params = Record<string, string | number>;

/**
 * `widgetFlows.<key>`, its numbers in the panel's digits: attributes and
 * select options are not converted by the Persian digits layer.
 */
export const flowWord = (t: Translate, locale: string, key: string, params?: Params): string =>
  t(`widgetFlows.${key}` as TranslationKey, params && Object.fromEntries(
    Object.entries(params).map(([name, value]) => [name, typeof value === 'number' && locale === 'fa' ? toPersianDigits(String(value)) : value]),
  ));

export type FlowWords = (key: string, params?: Params) => string;

export const problemWords = (w: FlowWords, problem: FlowProblem): string => w(`problems.${problem}`);

export function flowErrorWords(t: Translate, w: FlowWords, err: unknown): string {
  const code = flowErrorCode(err);
  if (code !== 'title' && code !== 'generic' && Object.prototype.hasOwnProperty.call(widgetFlowsEn.errors, code)) return w(`errors.${code}`);
  return settingsErrorMessage(err, t, w('errors.generic'));
}

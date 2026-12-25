/**
 * Why a lookup or a speed audit ended without a result, in the panel's
 * language, by the run's `error_category` (the workers' codes:
 * server/services/seo/{backlinks,keywords,performance}/types.ts).
 * `error_message` holds the vendor's own words, about our account too: it is
 * for the logs and Super Admin, never for these pages.
 */
import type { TranslationKey } from '@/i18n';

/** By the code without the name of the lookup it came from. */
const REASONS: Record<string, string> = {
  provider_not_configured: 'unavailable',
  provider_disabled: 'unavailable',
  rate_limited: 'noAnswer',
  timeout: 'noAnswer',
  network_error: 'noAnswer',
  provider_error: 'noAnswer',
  invalid_target: 'addressRefused',
  invalid_input: 'inputRefused',
};

export function runFailureText(
  t: (key: TranslationKey) => string,
  run: { status?: string; error_category: string | null },
): string {
  if (run.status === 'cancelled') return t('seo.runFailure.cancelled');
  const code = (run.error_category ?? '').replace(/^(backlinks|keywords|performance)_/, '');
  return t(`seo.runFailure.${REASONS[code] ?? 'ours'}` as TranslationKey);
}

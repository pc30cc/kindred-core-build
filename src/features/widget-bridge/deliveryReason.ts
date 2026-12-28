import type { TranslationKey } from '@/i18n';
import type { BridgeBatchItem } from '../../../shared/widgetBridge';

// Only these public worker codes may supply a reason. Never render an exception
// or use an arbitrary API value as a translation key.
const reasonKeys = new Map<string, TranslationKey>([
  ['widget_provider_mismatch', 'widgetBridge.outcomes.mismatch'],
  ['widget_not_found', 'widgetBridge.outcomes.missing'],
  ['widget_load_timeout', 'widgetBridge.outcomes.timeout'],
  ['tidio_script_missing', 'widgetBridge.remoteErrors.tidio_script_missing'],
  ['tidio_script_failed', 'widgetBridge.remoteErrors.tidio_script_failed'],
  ['tidio_not_ready', 'widgetBridge.remoteErrors.tidio_not_ready'],
  ['tidio_no_panel', 'widgetBridge.remoteErrors.tidio_no_panel'],
  ['ambiguous_widget', 'widgetBridge.outcomes.ambiguous'],
  ['tawk_offline', 'widgetBridge.outcomes.tawkOffline'],
  ['widget_offline', 'widgetBridge.outcomes.offline'],
  ['prechat_incomplete', 'widgetBridge.outcomes.incomplete'],
  ['manual_action_required', 'widgetBridge.outcomes.manual'],
  ['identity_required', 'widgetBridge.outcomes.identity'],
  ['composer_unavailable', 'widgetBridge.outcomes.composer'],
  ['unsupported_widget', 'widgetBridge.outcomes.unsupported'],
  ['widget_connection_failed', 'widgetBridge.outcomes.connection'],
  ['verification_required', 'widgetBridge.outcomes.verification'],
  ['provider_site_blocked', 'widgetBridge.errors.provider_site_blocked'],
  ['provider_not_allowed', 'widgetBridge.outcomes.disallowed'],
  ['message_too_long', 'widgetBridge.outcomes.length'],
  ['widget_disabled', 'widgetBridge.outcomes.disabled'],
]);

export function deliveryReason({ delivery, error }: Pick<BridgeBatchItem, 'delivery' | 'error'>): TranslationKey | null {
  if (delivery === 'uncertain') return 'widgetBridge.outcomes.uncertain';
  if (delivery !== 'failed' && delivery !== 'skipped') return null;
  return error ? reasonKeys.get(error) ?? 'widgetBridge.outcomes.unknown' : null;
}

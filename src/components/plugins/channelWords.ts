/**
 * What the channel settings say instead of the server's codes. The codes come
 * from the connect and repair operations (worker/channels/providerOperations.ts)
 * and, for the last error, from the replies the channel did not take
 * (shared/channels/deliveryFailure.ts).
 */
import type { TranslationKey } from '@/i18n';
import type { BotProviderId } from '../../../shared/channels/botProviders';
import { deliveryFailureReason } from '../../../shared/channels/deliveryFailure';

/** Bots get their token from BotFather; the others from their own developer pages. */
const INVALID_TOKEN: Record<BotProviderId, TranslationKey> = {
  telegram: 'plugins.telegram.error.invalidToken',
  bale: 'plugins.telegram.error.invalidToken',
  whatsapp: 'plugins.whatsapp.invalidToken',
  instagram: 'plugins.instagram.invalidToken',
  x: 'plugins.x.invalidToken',
};

/** Null for a code without words of its own. */
function knownError(code: string | null | undefined, provider: BotProviderId): TranslationKey | null {
  switch (code) {
    case 'duplicate_bot':
      return provider === 'telegram' || provider === 'bale'
        ? 'plugins.telegram.error.duplicateBot'
        : 'plugins.telegram.error.duplicateAccount';
    case 'invalid_token':
    case 'get_me_failed':
      return INVALID_TOKEN[provider];
    case 'not_configured':
    case 'channels_not_configured':
      return 'plugins.telegram.error.notConfigured';
    case 'encryption_not_configured':
    case 'credential_store_failed':
      return 'plugins.telegram.error.encryptionNotConfigured';
    case 'webhook_rejected':
    case 'set_webhook_failed':
      return 'plugins.telegram.error.webhookRejected';
    case 'verification_failed':
    case 'get_webhook_info_failed':
    case 'webhook_url_mismatch':
    case 'webhook_verify_failed':
    case 'webhook_provider_error':
      return 'plugins.telegram.error.verificationFailed';
    case 'plan_locked':
    case 'disabled_by_platform':
    case 'maintenance_mode':
    case 'not_installable':
      return `plugins.error.${code}`;
    default:
      return null;
  }
}

/** Why a connect did not work. */
export function connectErrorKey(code: string | null | undefined, provider: BotProviderId): TranslationKey {
  return knownError(code, provider) ?? 'plugins.telegram.connectFailed';
}

/** The last thing that went wrong on a connected channel. */
export function lastErrorKey(code: string, provider: BotProviderId): TranslationKey {
  if (/_401$|_revoked$/.test(code)) return INVALID_TOKEN[provider];
  const reason = deliveryFailureReason({ channel_delivery: 'failed', channel_delivery_error: code }) ?? 'other';
  return knownError(code, provider) ?? `plugins.telegram.lastErrorText.${reason}`;
}

/** Why a check of the channel ended without an answer. */
export function checkErrorKey(code: string, provider: BotProviderId): TranslationKey {
  return /_401$/.test(code) ? INVALID_TOKEN[provider] : 'plugins.telegram.diag.failed';
}

const STATES = ['connected', 'pending', 'error', 'disconnected'];

/** A state the panel has no word for reads as an error, never as connected. */
export function channelStateKey(state: string): TranslationKey {
  return `plugins.telegram.state.${STATES.includes(state) ? state : 'error'}` as TranslationKey;
}

/**
 * The delivery states and error codes the invitation outbox stores
 * (wi_complete_invitation_job, server/services/invitations/worker.ts), as the
 * panel's texts.
 */
import type { TranslationKey } from '@/i18n';
import en from '@/i18n/locales/en';

/** The states in which a message will not be tried again. */
const FAILED = ['failed', 'permanently_failed', 'unconfigured', 'derivation_key_unavailable'];

/**
 * The messages that did not go out and will not: per channel its latest
 * delivery, when that one failed. An earlier failure a later send made good is
 * not listed. `deliveries` come newest first.
 */
export function failedDeliveries<T extends { channel: string; status: string }>(deliveries: readonly T[]): T[] {
  const seen = new Set<string>();
  return deliveries.filter((d) => {
    if (seen.has(d.channel)) return false;
    seen.add(d.channel);
    return FAILED.includes(d.status);
  });
}

export function deliveryStatusKey(status: string | null | undefined): TranslationKey {
  return `invitations.delivery.${status || 'none'}` as TranslationKey;
}

/** The SMS vendors' codes are many and theirs: an unlisted one reads as "could not be sent". */
export function deliveryErrorKey(channel: string, code: string | null | undefined): TranslationKey {
  const known = Boolean(code) && code! in en.invitations.deliveryError;
  return `invitations.deliveryError.${known ? code : channel === 'sms' ? 'SMS_SEND_FAILED' : 'UNKNOWN'}` as TranslationKey;
}

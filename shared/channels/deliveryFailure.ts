/**
 * Why a reply did not reach the customer on their channel, in the few kinds an
 * operator can act on.
 *
 * The Channels Worker (`outboundFailureCode`) and the providers' own delivery
 * receipts leave a code on the message, `metadata.channel_delivery_error`,
 * beside `metadata.channel_delivery = 'failed'`. Every screen words the kind,
 * never the code. The two native apps keep the same table.
 */
export type DeliveryFailureReason = 'disconnected' | 'blocked' | 'window' | 'file' | 'other';

const REASONS: ReadonlyArray<[RegExp, DeliveryFailureReason]> = [
  // The channel was disconnected, or its credential is refused.
  [/_disconnected$|_401$/, 'disconnected'],
  // Telegram and Bale answer 403 when the person blocked the bot.
  [/_blocked$|^(telegram|bale)_403$/, 'blocked'],
  // More than 24 hours since the customer wrote (131047 is WhatsApp's own code).
  [/_window_closed$|^131047$/, 'window'],
  // WhatsApp could not take the file: 131051 its type, 131052 and 131053 its bytes.
  [/_file$|^13105[123]$/, 'file'],
];

/** Null for a reply that is not marked as failed (one on its way included). */
export function deliveryFailureReason(metadata: Record<string, unknown> | null | undefined): DeliveryFailureReason | null {
  if (metadata?.channel_delivery !== 'failed') return null;
  const code = String(metadata.channel_delivery_error ?? '');
  return REASONS.find(([pattern]) => pattern.test(code))?.[1] ?? 'other';
}

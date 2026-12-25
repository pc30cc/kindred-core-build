/**
 * Why a reply did not reach the customer on their channel, in the few kinds an
 * operator can act on.
 *
 * The Channels Worker (`deliveryFailureCode`) and the providers' own delivery
 * receipts leave a code on the message, `metadata.channel_delivery_error`,
 * beside `metadata.channel_delivery = 'failed'`. Every screen words the kind,
 * never the code. The two native apps keep the same table.
 */
export type DeliveryFailureReason = 'disconnected' | 'blocked' | 'window' | 'file' | 'other';

const REASONS: ReadonlyArray<[RegExp, DeliveryFailureReason]> = [
  // The channel was disconnected, or its credential is refused (190 is Meta's code for that).
  [/_disconnected$|^not_connected$|_401$|^(whatsapp|instagram)_190$|^x_access_withdrawn$/, 'disconnected'],
  // Telegram and Bale answer 403 when the person blocked the bot; 551 and 1545041 are Instagram's own.
  [/_blocked$|^(telegram|bale)_403$|^instagram_(551|1545041)$|^x_recipient_refused$/, 'blocked'],
  // More than 24 hours since the customer wrote (131047 is WhatsApp's own code, the longer ones Instagram's).
  [/_window_closed$|^(whatsapp_)?131047$|^instagram_(2534022|2018278|2018065)$/, 'window'],
  // The file was not taken: 131051 its type, 131052 and 131053 its bytes.
  [/_file$|^(whatsapp_)?13105[123]$|file_not_accepted$/, 'file'],
];

/** Null for a reply that is not marked as failed (one on its way included). */
export function deliveryFailureReason(metadata: Record<string, unknown> | null | undefined): DeliveryFailureReason | null {
  if (metadata?.channel_delivery !== 'failed') return null;
  const code = String(metadata.channel_delivery_error ?? '');
  return REASONS.find(([pattern]) => pattern.test(code))?.[1] ?? 'other';
}

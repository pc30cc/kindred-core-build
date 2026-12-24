/** Whether a message of the team never reached the customer: what the messenger said is kept on the message (ReplyNotDelivered.tsx). */
export function isReplyUndelivered(metadata: unknown): boolean {
  return (metadata as { channel_delivery?: unknown } | null | undefined)?.channel_delivery === 'failed';
}

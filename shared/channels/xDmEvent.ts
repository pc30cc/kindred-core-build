/**
 * One X (Twitter) direct message as the poll reads it, already resolved from
 * X's answer, and the order its ids carry.
 *
 * PURE module (no I/O): `channels/providers/x/client.ts` (Worker side,
 * produces the event) and `server/services/channels/x/toBotUpdate.ts`
 * (translates it into a Bot-API update) both import it from here instead of
 * one importing from the other. Core must never import anything under
 * `channels/providers/**`, not even a type, or the provider-isolation guard
 * (`src/test/channels/providerIsolationGuard.test.ts`) fails the build.
 */

export type XDmEvent = {
  id: string;
  text: string | null;
  eventType: string;
  createdAt: string | null;
  dmConversationId: string;
  senderId: string;
  senderName: string | null;
  senderUsername: string | null;
  mediaUrls: Array<{ kind: 'photo' | 'video' | 'audio'; url: string }>;
};

/** X counts the time inside its ids from here (4 November 2010). */
const X_EPOCH_MS = 1_288_834_974_657;

/**
 * The id an event made at `ms` would have: X's ids hold their millisecond
 * above 22 lower bits. "Newer than this id" is therefore "made after `ms`",
 * which is what reading from a moment on needs, since X takes no such filter.
 */
export function xEventIdAt(ms: number): string {
  return (BigInt(Math.max(0, Math.floor(ms) - X_EPOCH_MS)) << BigInt(22)).toString();
}

/** Whether `id` was made after `since`. The ids are longer than a JavaScript number holds. */
export function isNewerXEvent(id: string, since: string): boolean {
  return BigInt(id) > BigInt(since);
}

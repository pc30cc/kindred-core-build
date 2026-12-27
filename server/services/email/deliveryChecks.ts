/**
 * One more look before a queued mail is sent, for the mails whose reason can
 * pass while they wait: "you have a reply" is wrong once the reply was read.
 * A mail's own service registers the look for its template; the outbox
 * (outbox.ts) asks it once before each attempt and cancels the mail when it
 * names a reason.
 *
 * A module of its own, so that a service needs nothing of the outbox to
 * register one. The process that sends the queue has to load that service:
 * server/index.ts does, and worker/index.ts for WORKER_KIND=email-outbox.
 */
import type { ServerConfig } from '../../config.js';
import type { EmailRequest } from './index.js';

/** A short reason why nobody wants this mail any longer (a word of our own, kept on the row), or null: send it. */
export type DeliveryCheck = (
  config: ServerConfig,
  request: EmailRequest,
  queued: { dedupeKey: string | null },
) => Promise<string | null>;

const checks = new Map<string, DeliveryCheck>();

/** One look per template; a later registration takes an earlier one's place. */
export function registerDeliveryCheck(slug: string, check: DeliveryCheck): void {
  checks.set(slug, check);
}

/** The registered look's answer. A look that fails says nothing: the mail is sent, as one without a look is. */
export async function withdrawnReason(config: ServerConfig, request: EmailRequest, queued: { dedupeKey: string | null }): Promise<string | null> {
  const check = request.templateSlug ? checks.get(request.templateSlug) : undefined;
  if (!check) return null;
  try {
    return await check(config, request, queued);
  } catch (err) {
    console.warn(`[email-outbox] ${request.templateSlug} not looked at again:`, err instanceof Error ? err.message : String(err));
    return null;
  }
}

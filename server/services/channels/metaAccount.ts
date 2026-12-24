/**
 * Whose webhook a Meta body is.
 *
 * A Meta app has one callback URL per product, so every WhatsApp number (or
 * Instagram account) subscribed to the app posts to the URL of the one that is
 * connected here. The signature proves the app, not the number. A message to
 * another number is not this channel's: its reply would leave from a number
 * the customer never wrote to, which WhatsApp refuses.
 */
import type { BotApiDialect } from '../../../shared/channels/botProviders.js';
import { isSameProviderAccount } from './integrations.js';

type MetaChange = { value?: { metadata?: { phone_number_id?: unknown } | null } | null } | null;
type MetaEntry = { id?: unknown; changes?: unknown } | null;

/**
 * The id Instagram's webhooks name an account by. The connect form also takes
 * ids of other kinds that send and receive for the same account (a Page's, an
 * app's own); those cannot be compared with it.
 */
const IG_PROFESSIONAL_ID = /^1784\d{13}$/;

/**
 * The body without what is addressed to another account, and how much was
 * left out. A body that names no account, or a channel whose account is not
 * known, is taken whole.
 */
export function ownMetaWebhook(
  dialect: BotApiDialect,
  body: Record<string, unknown>,
  accountId: string | null,
): { body: Record<string, unknown>; skipped: number } {
  if (!accountId || !Array.isArray(body.entry)) return { body, skipped: 0 };
  let skipped = 0;
  const own = (named: unknown): boolean => {
    const id = String(named ?? '').trim();
    if (!id || isSameProviderAccount(accountId, id)) return true;
    skipped += 1;
    return false;
  };

  let entries = body.entry as MetaEntry[];
  if (dialect === 'whatsapp-cloud') {
    entries = entries.map((entry) => (Array.isArray(entry?.changes)
      ? { ...entry, changes: (entry.changes as MetaChange[]).filter((change) => own(change?.value?.metadata?.phone_number_id)) }
      : entry));
  } else if (dialect === 'instagram-graph' && IG_PROFESSIONAL_ID.test(accountId)) {
    entries = entries.filter((entry) => !IG_PROFESSIONAL_ID.test(String(entry?.id ?? '')) || own(entry?.id));
  }
  return skipped ? { body: { ...body, entry: entries }, skipped } : { body, skipped };
}

const warnedSkipped = new Set<string>();

/** Logs (once per integration per process) that another account's messages arrive here. */
export function warnSkippedMetaAccount(integrationId: string, provider: string): void {
  if (warnedSkipped.has(integrationId)) return;
  warnedSkipped.add(integrationId);
  console.warn(
    `[internal-channels] ${provider} webhook for integration ${integrationId} carries messages of another account of ` +
      'the same Meta app; they are left out. To receive them, give that account its own callback URL.',
  );
}

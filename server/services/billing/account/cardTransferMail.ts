/**
 * Card to card (Iranian edition): the platform admins are told that requests
 * wait for their review (`card_transfer_waiting`, migration 440, fa/en/tr,
 * Super Admin → Branding → Email templates).
 *
 * Asked when a request arrives and every five minutes by the billing job
 * (job.ts). A mail goes out when a request came in since the last one, at
 * most once an hour whichever process asks: the hour is taken with one
 * conditional UPDATE of `billing_settings.card_transfer_told_at`. A request
 * that arrives inside the hour is told with the next mail, and an hour with
 * nothing new sends none. When nobody could be told, the hour is given back
 * and the next look tries again.
 *
 * The mail carries how many wait and the link to Finance → Card to card:
 * never the customer, the receipt or an account number.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { resolveAppBaseUrl } from '../../auth-email.js';
import { resolveEmailScope, sendPlatformEmail } from '../../email/index.js';
import { localNumbers } from '../../email/layout.js';
import { operatorLocale } from '../../operatorLocale.js';
import { platformAdmins } from '../../platformAdmins.js';
import { getPlatformEditionOrNull } from '../../platformRegion.js';

const TELL_INTERVAL_MS = 60 * 60 * 1000;

/** How many requests wait, or (with `since`) came in after that moment and wait. */
async function waiting(config: ServerConfig, since: string | null = null): Promise<number> {
  let query = getServiceClient(config)
    .from('billing_card_transfers')
    .select('id', { count: 'exact', head: true })
    .eq('status', 'pending');
  if (since) query = query.gt('created_at', since);
  const { count, error } = await query;
  if (error) throw new Error(error.message);
  return count ?? 0;
}

/** Takes the hour for this process: true for one caller, whichever process it runs in. */
async function takeHour(config: ServerConfig, at: string, cutoff: string): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('billing_settings')
    .update({ card_transfer_told_at: at })
    .eq('edition', 'iran')
    .or(`card_transfer_told_at.is.null,card_transfer_told_at.lt."${cutoff}"`)
    .select('edition');
  if (error) throw new Error(error.message);
  return (data ?? []).length > 0;
}

/** Mails the platform admins when it is time to. Never throws; returns how many were told. */
export async function tellAdminsOfCardTransfers(config: ServerConfig): Promise<number> {
  try {
    if ((await getPlatformEditionOrNull(config)) !== 'iran') return 0;
    const sb = getServiceClient(config);
    const { data, error } = await sb.from('billing_settings').select('card_transfer_told_at').eq('edition', 'iran').maybeSingle();
    if (error) throw new Error(error.message);
    const last = (data as { card_transfer_told_at?: string | null } | null)?.card_transfer_told_at ?? null;
    if ((await waiting(config, last)) === 0) return 0;

    const now = Date.now();
    const at = new Date(now).toISOString();
    if (!(await takeHour(config, at, new Date(now - TELL_INTERVAL_MS).toISOString()))) return 0;

    let told = 0;
    try {
      // Counted once the hour is taken, so the mail says what waits now.
      const count = await waiting(config);
      const link = `${await resolveAppBaseUrl(config)}/admin/finance?tab=cardTransfers`;
      const admins = count > 0 ? await platformAdmins(config) : [];
      for (const admin of admins) {
        const preferred = await operatorLocale(config, admin.id).catch(() => 'en');
        const scope = await resolveEmailScope(config, preferred).catch(() => null);
        const result = await sendPlatformEmail(config, {
          to: admin.email,
          // The template's: this mail has no text of its own.
          subject: '',
          templateSlug: 'card_transfer_waiting',
          templateData: { action_url: link },
          // The core picks the row's language at send time: every language's digits.
          localizedData: localNumbers({ count }),
          locale: scope?.locales[0] ?? preferred,
          category: 'transactional',
        });
        if (result.success) told += 1;
        else console.warn('[card-transfer] admin mail not sent:', result.error ?? 'unknown');
      }
    } finally {
      if (told === 0) {
        await sb.from('billing_settings').update({ card_transfer_told_at: last })
          .eq('edition', 'iran').eq('card_transfer_told_at', at);
      }
    }
    return told;
  } catch (e) {
    console.warn('[card-transfer] admins not told:', e instanceof Error ? e.message : e);
    return 0;
  }
}

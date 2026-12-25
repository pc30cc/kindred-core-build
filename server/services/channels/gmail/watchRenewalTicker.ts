/**
 * Gmail watch renewal ticker — in-process scheduler, same pattern as
 * server/services/seo/rankTrackingTicker.ts (no pg_cron dependency,
 * cluster-wide lease so N API replicas never double-renew the same watch).
 *
 * Google's `users.watch()` subscription expires after 7 days
 * (https://developers.google.com/gmail/api/guides/push — documented, not
 * independently verified in this sandbox). Every connected Gmail integration
 * needs it re-called before then or its mailbox silently stops delivering
 * Pub/Sub push notifications with no error surfaced anywhere. This ticker
 * reads every connected Gmail integration, and re-subscribes those whose
 * stored `gmail_watch_expiration` is within the renewal window, the watch that
 * ends first first.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { emitLog } from '../../observability/metrics.js';
import { acquireTickerLease, releaseTickerLease } from '../../observability/tickerLease.js';
import { keyPage, readRowsByKey } from '../../../lib/pagedRows.js';
import { updateIntegration, type ChannelIntegration } from '../../channels/integrations.js';
import { createGmailAdapter } from '../../../../channels/mail/gmail/client.js';
import { getGmailOAuthConfig } from './oauthConfig.js';
import { getGmailPubSubTopic, getGmailAccessToken } from './oauth.js';
import { isGmailGrantRevoked } from './types.js';

const LEASE_NAME = 'gmail_watch_renewal';
const TICK_MS = 6 * 60 * 60 * 1000; // every 6 hours
const RENEWAL_WINDOW_MS = 24 * 60 * 60 * 1000; // renew watches expiring within 24h
/** One run ends before its lease does (120 s, tickerLease.ts); what is left is first in the next. */
const RUN_BUDGET_MS = 90_000;

let timer: ReturnType<typeof setInterval> | null = null;

const errorMessage = (err: unknown): string => (err instanceof Error && err.message) || 'unknown';

export function startGmailWatchRenewalTicker(config: ServerConfig): void {
  if (timer) return;
  setTimeout(() => runOnce(config), 90_000);
  timer = setInterval(() => runOnce(config), TICK_MS);
  if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref: () => void }).unref();
}

export function __stopGmailWatchRenewalTickerForTests(): void {
  if (timer) clearInterval(timer);
  timer = null;
}

type WatchedMailbox = Pick<ChannelIntegration, 'id' | 'installation_id' | 'metadata'>;

/** When the mailbox's watch ends (ms); 0 when it was never watched, or lost its metadata. */
function watchEndsAt(row: WatchedMailbox): number {
  const expiration = row.metadata?.gmail_watch_expiration;
  const at = typeof expiration === 'string' ? Number(expiration) : NaN;
  return Number.isFinite(at) ? at : 0;
}

async function runOnce(config: ServerConfig): Promise<void> {
  const gmailCfg = getGmailOAuthConfig();
  const topicName = getGmailPubSubTopic();
  if (!gmailCfg || !topicName) return; // Gmail not configured on this platform — nothing to do

  let leased = false;
  try {
    leased = await acquireTickerLease(config, LEASE_NAME);
  } catch (err: unknown) {
    emitLog(config, 'warn', 'gmail_watch_ticker_lease_unavailable', { error: errorMessage(err) });
    return;
  }
  if (!leased) return;

  try {
    const sb = getServiceClient(config);
    const { data: rows, error } = await readRowsByKey<WatchedMailbox>('id', (after, size) => keyPage(sb
      .from('channel_integrations')
      .select('id, installation_id, metadata')
      .eq('provider', 'gmail')
      .eq('status', 'connected'), 'id', after, size));
    if (error) {
      emitLog(config, 'warn', 'gmail_watch_ticker_query_failed', { error: error.message });
      return;
    }

    const startedAt = Date.now();
    const cutoff = startedAt + RENEWAL_WINDOW_MS;
    const due = rows.filter((row) => watchEndsAt(row) <= cutoff).sort((a, b) => watchEndsAt(a) - watchEndsAt(b));
    if (due.length === 0) return;

    let renewed = 0;
    let failed = 0;
    const ga = createGmailAdapter(gmailCfg);
    for (const integration of due) {
      if (Date.now() - startedAt > RUN_BUDGET_MS) break;
      try {
        const accessToken = await getGmailAccessToken(config, integration.installation_id);
        const watch = await ga.watchMailbox(accessToken, topicName);
        await updateIntegration(config, integration.id, {
          metadata: {
            ...integration.metadata,
            gmail_history_id: watch.historyId,
            gmail_watch_expiration: watch.expiration,
          },
          last_error_code: null,
          last_error_at: null,
        });
        renewed++;
      } catch (err: unknown) {
        failed++;
        // A grant Google no longer honours never renews on a retry: mark the
        // mailbox errored (as the live inbox does), so the panel asks for a
        // reconnect and this ticker stops picking it up. It used to stay
        // 'connected' with only gmail_watch_renewal_failed, deaf for weeks.
        const revoked = isGmailGrantRevoked(err);
        emitLog(config, 'warn', 'gmail_watch_renewal_failed', {
          integrationId: integration.id,
          error: errorMessage(err),
          grantRevoked: revoked,
        });
        const at = new Date().toISOString();
        await updateIntegration(
          config,
          integration.id,
          revoked
            ? { status: 'error', last_error_code: 'gmail_token_revoked', last_error_at: at }
            : { last_error_code: 'gmail_watch_renewal_failed', last_error_at: at },
        ).catch(() => {});
      }
    }
    if (renewed > 0 || failed > 0) {
      emitLog(config, 'info', 'gmail_watch_ticker_cycle', { renewed, failed, due: due.length });
    }
  } catch (err: unknown) {
    emitLog(config, 'warn', 'gmail_watch_ticker_cycle_threw', { error: errorMessage(err) });
  } finally {
    await releaseTickerLease(config, LEASE_NAME);
  }
}

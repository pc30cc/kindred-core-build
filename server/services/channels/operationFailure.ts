/**
 * WHAT A FAILED OPERATION LEAVES TO DO, per kind: a connect is rolled back
 * (or finished, when its account was connected after all), a disconnect still
 * destroys the credential, a file that never came is said in the chat.
 *
 * The Worker reports a failure itself. When its last run died, or Core never
 * took the report, nobody says anything: the timer here settles those, so a
 * claimed account, a staged credential or a missing file does not wait for
 * the next person who presses a button.
 */
import type { ServerConfig } from '../../config.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import { completeOperation, getOperation, listAbandonedOperations, type ProviderOperation } from './operations.js';
import { recordOutboundRefusal } from './integrations.js';
import { postponeProfileFetch } from './telegram/avatarSync.js';
import { recordMediaFetchFailure, type TelegramMediaOutcome } from './telegram/mediaIngest.js';
import { applyConnectFailure, applyDisconnectResult, applyWebhookRepairResult } from './telegram/setup.js';

export async function applyOperationFailure(
  config: ServerConfig,
  operation: ProviderOperation,
  failure: { errorCode: string; errorMessage?: string },
  /** How the files ended that an attempt before the last one was done with. */
  settledFiles: TelegramMediaOutcome[] = [],
): Promise<void> {
  switch (operation.operation) {
    case 'connect':
      return applyConnectFailure(config, operation, failure);
    case 'disconnect':
      // The credential must not outlive a disconnect even if the provider
      // webhook could not be removed: that is reported instead.
      return applyDisconnectResult(config, operation, { webhookRemoved: false, ...failure });
    case 'webhook_repair':
      return applyWebhookRepairResult(config, operation, { repaired: false, ...failure });
    case 'diagnostics':
      // "Check connection" that finds the token refused: the plugin's page says it too.
      if (operation.integration_id) await recordOutboundRefusal(config, operation.integration_id, failure.errorCode);
      break;
    case 'media_fetch':
      await recordMediaFetchFailure(config, operation, failure.errorCode, settledFiles);
      break;
    case 'avatar_fetch': {
      const contactId = String(operation.request.contact_id ?? '');
      if (contactId) await postponeProfileFetch(config, { provider: operation.provider, workspaceId: operation.workspace_id, contactId });
      break;
    }
    default:
      break;
  }
  await completeOperation(config, operation.id, { status: 'failed', ...failure });
}

const LEASE_NAME = 'channel_operations';
const TICK_MS = 5 * 60_000;
const FIRST_RUN_MS = 60_000;
/** Longer than any operation takes, its retries included. */
const ABANDONED_AFTER_MS = 10 * 60_000;
const BATCH = 50;

/** One pass. Never throws. Returns how many operations it settled. */
export async function settleAbandonedOperations(config: ServerConfig): Promise<number> {
  let settled = 0;
  try {
    if (!(await acquireTickerLease(config, LEASE_NAME))) return 0;
  } catch {
    return 0; // a database blip: the next pass does it
  }
  try {
    for (const { id, operation: kind } of await listAbandonedOperations(config, { minAgeMs: ABANDONED_AFTER_MS, limit: BATCH })) {
      try {
        // Its page may have ended it since it was listed, and the next attempt begun.
        const operation = await getOperation(config, id);
        if (operation?.status !== 'pending' && operation?.status !== 'running') continue;
        await applyOperationFailure(config, operation, { errorCode: 'operation_abandoned' });
        settled += 1;
      } catch (err) {
        console.error(`[channels] could not settle the abandoned ${kind} ${id}:`, err instanceof Error ? err.message : err);
      }
    }
  } catch (err) {
    console.error('[channels] abandoned operations were not settled:', err instanceof Error ? err.message : err);
  } finally {
    await releaseTickerLease(config, LEASE_NAME);
  }
  return settled;
}

let timer: ReturnType<typeof setInterval> | null = null;

export function startAbandonedOperationsTicker(config: ServerConfig): void {
  if (timer) return;
  setTimeout(() => void settleAbandonedOperations(config), FIRST_RUN_MS).unref();
  timer = setInterval(() => void settleAbandonedOperations(config), TICK_MS);
  timer.unref();
}

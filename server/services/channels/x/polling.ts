/**
 * READING AN X ACCOUNT, Core's side of it.
 *
 * X does not call us: the Channels Worker looks for new messages about once a
 * minute (job `x_poll_dm_events`) and Core queues each next look, keeps how
 * far the reading got, and keeps what went wrong where the panel sees it.
 *
 * How far it got is the id of the newest event that was taken over. It
 * travels with the job and is kept on the integration, so that a reading that
 * was broken (credits used up, access withdrawn) goes on from there once it
 * is put right. A new connection, and a plugin switched on again, begin with
 * the present moment instead: what was written before is not ours to import.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { isNewerXEvent, xEventIdAt } from '../../../../shared/channels/xDmEvent.js';
import { sameAccountId } from '../../../../shared/channels/accountId.js';
import { channelStopReason } from '../../plugins/pause.js';
import {
  getIntegrationById,
  updateIntegration,
  updateIntegrationIfStill,
  type ChannelIntegration,
  type ChannelIntegrationPatch,
} from '../integrations.js';
import { enqueueNextPoll, seedPollLoop } from '../jobs.js';

const JOB_TYPE = 'x_poll_dm_events';
/** While the plan does not have X, messages are dropped, and X bills the owner for each it hands out. */
const PLAN_STOPPED_DELAY_MS = 15 * 60_000;
/** A limit or an outage passes by itself; only one that lasts is the owner's to know. */
const PASSING = ['x_poll_429', 'x_poll_failed'];
const LASTING_FAILURES = 3;

function readUntilOf(integration: ChannelIntegration): string | null {
  const kept = integration.metadata?.x_read_until;
  return typeof kept === 'string' ? kept : null;
}

/** Starts the reading afresh: from where it stopped (`goOn`), else from the time `from`, which is now. */
export async function startXPolling(
  config: ServerConfig,
  integrationId: string,
  options: { goOn: boolean; from?: number },
): Promise<void> {
  const integration = await getIntegrationById(config, integrationId);
  if (!integration?.external_account_id) return;
  const since = (options.goOn && readUntilOf(integration)) || xEventIdAt(options.from ?? Date.now());
  // The next look says whether the old keys are still in use.
  await updateIntegration(config, integration.id, {
    metadata: { ...integration.metadata, x_read_until: since, x_old_keys: false },
  });
  await seedPollLoop(getServiceClient(config), {
    provider: integration.provider,
    jobType: JOB_TYPE,
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    payload: { self_user_id: integration.external_account_id, since },
  });
}

/** What the Worker says after a look. */
export interface XPollReport {
  integrationId: string;
  workspaceId: string;
  selfUserId: string;
  delayMs: number;
  /** The newest event taken over; null while none was. */
  since: string | null;
  /** Something arrived. */
  received: boolean;
  /** Why the look failed (shared/plugins/errorCodes.ts), and how many in a row did. */
  errorCode: string | null;
  failures: number;
  /** Read with the four keys X stops taking on 31 March 2027. */
  oldKeys: boolean;
}

/**
 * What a look changes on the integration. Most change nothing, and nothing is
 * written then. A good one ends every trouble before it but one: that X let us
 * read does not show that it lets us write.
 */
function changesOf(integration: ChannelIntegration, report: XPollReport): ChannelIntegrationPatch {
  const patch: ChannelIntegrationPatch = {};
  const now = new Date().toISOString();
  if (report.received) patch.last_inbound_at = now;

  const { metadata } = integration;
  const kept = readUntilOf(integration);
  // Of two looks at once, the one that saw less may be over last.
  const readUntil = report.since && (!kept || isNewerXEvent(report.since, kept)) ? report.since : kept;
  if (readUntil !== kept || report.oldKeys !== (metadata?.x_old_keys === true)) {
    patch.metadata = { ...metadata, x_read_until: readUntil, x_old_keys: report.oldKeys };
  }

  const { last_error_code: known } = integration;
  if (!report.errorCode) {
    if (known && known !== 'x_dm_permission_missing') {
      Object.assign(patch, { status: 'connected', last_error_code: null, last_error_at: null });
    }
  } else if (known !== report.errorCode && (!PASSING.includes(report.errorCode) || report.failures >= LASTING_FAILURES)) {
    Object.assign(patch, { last_error_code: report.errorCode, last_error_at: now });
  }
  return patch;
}

/**
 * Keeps what a look found and queues the next. There is none once the account
 * is disconnected or X is switched off in Plugins: switching it on, or
 * connecting again, starts a new loop. At most one look waits per account, so
 * a forked loop merges back.
 */
export async function continueXPolling(config: ServerConfig, report: XPollReport): Promise<'scheduled' | 'already_scheduled' | 'ended'> {
  const integration = await getIntegrationById(config, report.integrationId);
  if (!integration || integration.workspace_id !== report.workspaceId || integration.status === 'disconnected') return 'ended';
  // Another account since this look began: its own loop is under way.
  if (!sameAccountId(report.selfUserId, integration.external_account_id ?? '')) return 'ended';
  const stopped = await channelStopReason(config, report.workspaceId, integration.provider);
  if (stopped === 'plugin_paused') return 'ended';

  // A Worker of before `since` names none: the next look goes on from the kept one.
  const since = report.since ?? readUntilOf(integration);
  const patch = changesOf(integration, report);
  if (Object.keys(patch).length) await updateIntegrationIfStill(config, integration, patch);

  const delayMs = stopped ? Math.max(report.delayMs, PLAN_STOPPED_DELAY_MS) : report.delayMs;
  const { enqueued } = await enqueueNextPoll(getServiceClient(config), {
    provider: integration.provider,
    jobType: JOB_TYPE,
    workspaceId: report.workspaceId,
    integrationId: integration.id,
    payload: {
      self_user_id: report.selfUserId,
      ...(since ? { since } : {}),
      ...(report.failures ? { failures: report.failures } : {}),
    },
    availableAt: new Date(Date.now() + delayMs),
  });
  return enqueued ? 'scheduled' : 'already_scheduled';
}
